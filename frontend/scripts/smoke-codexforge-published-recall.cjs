"use strict";

const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

async function check() {
  require("./codexforge-brain-runtime.cjs").usePromptCompiler();
  const { publishRecall, readPublishedRecall, recallSourceGenerations } =
    require("@/lib/codexforge/brain/learning/published-recall.server");
  function save(relative, contents) {
    fs.mkdirSync(path.dirname(relative), { recursive: true });
    fs.writeFileSync(relative, contents);
  }
  const thread = randomUUID(), unrelated = randomUUID();
  const archive = ".codexforge/brain/retained-chats/";
  const jarvis = ".codexforge/private-alpha/jarvis-chat/";
  const note = "docs/development/project-memory.md";
  const revision = jarvis + "conversations/1330ceb1b7432280cd1dc851/revisions/00000001.json";
  const link = ".codexforge/brain/decision-supersessions/ab/version.json";
  save(note, "workspace note");
  save(archive + thread + "/pages-0/1.json", "retained page");
  save(jarvis + "slots/00.json", "live slot");
  save(revision, "live revision");
  save(link, "original link");
  const entries = [["jarvis", "1330ceb1b7432280cd1dc851"], ["codex-chat", thread], ["project-note", note]].map(([sourceType, sourceId]) =>
    ({ id: sourceType, sourceType, sourceId, sourceLabel: "User message", kind: "decision", text: "Save the verified result.",
      relatedDecisionId: null, at: "2026-11-28T18:00:00.000Z" }));
  const original = { ...entries[1], id: "original", kind: "worked", text: "The archive check passed." };
  const repeat = { ...entries[2], id: "repeat", kind: "worked", text: original.text };
  const pairs = [{ original, repeat }];
  const publish = async () => publishRecall(entries, pairs, await recallSourceGenerations());
  const ids = async () => (await readPublishedRecall(true)).entries.map(e => e.id);
  await publish();
  assert.deepEqual((await readPublishedRecall()).repeats, pairs);
  save(archive + unrelated + "/pages-0/1.json", "new unrelated chat");
  assert.equal(await readPublishedRecall(), null);
  assert.deepEqual(await ids(), entries.map(e => e.id));
  assert.equal((await readPublishedRecall(true)).partial, true);

  // Both a corrected retained page and an in-place Jarvis revision edit invalidate their source.
  save(archive + thread + "/pages-0/1.json", "corrected, discarded evidence");
  assert.deepEqual(await ids(), ["jarvis", "project-note"]);
  assert.deepEqual((await readPublishedRecall(true)).repeats, []);
  save(revision, "deleting revision");
  assert.deepEqual(await ids(), ["project-note"]);
  fs.unlinkSync(note);
  assert.deepEqual(await ids(), []);
  save(link, "replacement link");
  assert.equal(await readPublishedRecall(true), null, "Superseded evidence survived a decision-link change");

  await publish();
  const oversized = Array.from({ length: 4300 }, (_, i) => ({ ...entries[0], id: "r" + i, text: randomBytes(300).toString("base64") }));
  await publishRecall(oversized, [], await recallSourceGenerations());
  assert.equal(await readPublishedRecall(true), null, "Oversize publication left its predecessor readable");
  console.log("PASS committed recall retains unrelated topics, invalidates changed and deleted evidence, and retires an oversized publication");
}

if (process.argv[2] === "--fixture") {
  assert.equal(path.dirname(process.cwd()), path.resolve(os.tmpdir()));
  assert(path.basename(process.cwd()).startsWith("codexforge-published-recall-"));
  check().catch(error => { console.error(error); process.exitCode = 1; });
} else {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "codexforge-published-recall-"));
  try {
    const binary = "build/Release/codexforge_creator_filesystem.node";
    fs.mkdirSync(path.dirname(path.join(workspace, binary)), { recursive: true });
    fs.copyFileSync(path.resolve(__dirname, "..", binary), path.join(workspace, binary));
    const result = spawnSync(process.execPath, [__filename, "--fixture"], { cwd: workspace, stdio: "inherit", windowsHide: true });
    assert.ifError(result.error);
    assert.equal(result.status, 0);
  } finally {
    assert.equal(path.dirname(workspace), path.resolve(os.tmpdir()));
    fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}
