/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
require("./codexforge-brain-runtime.cjs").usePromptCompiler();

test("workspace cards match Files without reading any file contents", async t => {
  const original = process.cwd();
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, "jarvis-summary-"));
  try {
    process.chdir(root);
    const { buildCodexForgeWorkspaceSummary, collectCodexForgeProjectFiles } = require("@/lib/codexforge/files/server/project-files");
    const { buildCodexForgeFilesContext } = require("@/lib/codexforge/files/file-context");
    for (const dir of ["mixed/node_modules", "empty", "oversized", "scripts"]) {
      await fs.mkdir(path.join(root, dir), { recursive: true });
    }
    const large = Buffer.alloc(512 * 1024 + 1);
    await fs.writeFile(path.join(root, "mixed", "a.md"), large);
    await fs.writeFile(path.join(root, "mixed", "b.md"), "Selected\n");
    await fs.writeFile(path.join(root, "mixed", "c.txt"), "More\n");
    await fs.writeFile(path.join(root, "mixed", "node_modules", "hidden.md"), "Ignored");
    await fs.writeFile(path.join(root, "oversized", "large.md"), large);
    const scriptContent = "# Sample script\n" + "x".repeat(7000);
    await fs.writeFile(path.join(root, "scripts", "smoke-example.ps1"), scriptContent);

    for (const [dir, count, selectedFile] of [
      ["mixed", 3, "mixed/b.md"],
      ["empty", 0, null],
      ["oversized", 0, null],
    ]) {
      const detail = await buildCodexForgeFilesContext({ path: dir, limit: 1 });
      const read = t.mock.method(fs, "readFile");
      const card = await buildCodexForgeWorkspaceSummary(dir);
      assert.equal(read.mock.callCount(), 0);
      read.mock.restore();
      assert.deepEqual(card, { root: dir, fileCount: count, selectedFile });
      assert.equal(card.root, detail.summary.root);
      assert.equal(card.fileCount, detail.summary.totalFiles);
      assert.equal(card.selectedFile, detail.selectedFile?.path ?? null);
    }
    await t.test("filtering the inventory reads only the selected file body", async t => {
      const read = t.mock.method(fs, "readFile");
      const result = await collectCodexForgeProjectFiles({ path: "mixed", q: "c.txt", limit: 1 });
      assert.deepEqual(result.files.map(file => file.path), ["mixed/c.txt"]);
      assert.equal(result.scannedFiles, 3);
      assert.equal(result.truncated, true);
      assert.deepEqual(read.mock.calls.map(call => call.arguments[0]), [path.join(root, "mixed", "c.txt")]);
    });
    await t.test("an asset selected in the refreshed reader reopens with the same metadata", async t => {
      const { readProjectSnapshot } = require("@/lib/codexforge/local-project-reader/server/snapshot");
      await fs.writeFile(path.join(root, "mixed", "drawing.svg"), "<svg/>\n");
      const listing = await readProjectSnapshot(root, 800);
      const entry = listing.entries.find(file => file.path === "mixed/drawing.svg");
      assert.equal(entry.binary, false);
      const read = t.mock.method(fs, "readFile");
      const reopened = await readProjectSnapshot(root, 800, entry.path);
      assert.deepEqual(reopened.entries, [entry]);
      assert.deepEqual(read.mock.calls.map(call => call.arguments[0]), [path.join(root, "mixed", "drawing.svg")]);
      const limited = await readProjectSnapshot(root, 1, entry.path);
      assert.deepEqual(limited.entries, []);
      assert.equal(limited.capped, true);
    });
    await t.test("reopening a scanned script preserves its identity without inventing a run", async () => {
      const beforeScan = Date.now();
      const selected = await buildCodexForgeFilesContext({ path: "scripts/smoke-example.ps1" });
      const indexedAt = Date.parse(selected.generatedAt);
      assert.ok(beforeScan <= indexedAt && indexedAt <= Date.now());
      assert.equal(selected.timeline.find(item => item.label === "Live read-only index").timestamp, selected.generatedAt);
      assert.equal(selected.selectedFile?.path, "scripts/smoke-example.ps1");
      assert.ok(selected.previews[selected.selectedFile.path].preview.startsWith("# Sample script"));
      assert.deepEqual(selected.executionHistory, []);
      assert.ok(!selected.selectedFile.tags.includes("tested"));
      for (const file of ["mixed/node_modules/hidden.md", "oversized/large.md"]) {
        const excluded = await buildCodexForgeFilesContext({ path: file });
        assert.equal(excluded.selectedFile, null);
      }
    });
    await t.test("reader, search and snapshot routes use their full defaults when no limit is supplied", async () => {
      const { GET: read } = require("@/app/api/codexforge/project/read/route");
      const { GET: search } = require("@/app/api/codexforge/project/search/route");
      const { GET: snapshot } = require("@/app/api/codexforge/project/snapshot/route");
      const fileUrl = "http://localhost/api/codexforge/project/read?path=scripts/smoke-example.ps1";
      for (const [suffix, length] of [["", 6000], ["&maxChars=250", 250], ["&maxChars=9000", 6000]]) {
        const detail = await (await read(new Request(fileUrl + suffix))).json();
        assert.equal(detail.content.length, length);
        assert.equal(detail.truncated, true);
      }
      const list = await (await snapshot(new Request("http://localhost/api/codexforge/project/snapshot"))).json();
      assert.equal(list.maxResults, 800);
      assert.ok(list.entries.length > 1);
      const matches = await (await search(new Request("http://localhost/api/codexforge/project/search?q=smoke"))).json();
      assert.equal(matches.maxResults, 80);
      assert.ok(matches.results.some(result => result.path === "scripts/smoke-example.ps1"));
    });
  } finally {
    process.chdir(original);
    const owned = await fs.realpath(root);
    assert.equal(path.dirname(owned), temp);
    assert.ok(path.basename(owned).startsWith("jarvis-summary-"));
    await fs.rm(owned, { recursive: true, force: true });
  }
});
