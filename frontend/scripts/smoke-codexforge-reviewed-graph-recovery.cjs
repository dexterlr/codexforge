/* eslint-disable @typescript-eslint/no-require-imports */
// Run with playwright-core and Edge installed. Optional arguments are the local origin and download directory.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { chromium } = require("playwright-core");

test("Reviewed graph file round-trip across isolated browser profiles", async t => {
  const origin = new URL(process.argv[2] || "http://127.0.0.1:3178").origin;
  assert.equal(new URL(origin).hostname, "127.0.0.1");
  const parent = path.resolve(process.argv[3] || os.tmpdir());
  const folder = await fs.mkdtemp(path.join(parent, "reviewed-graph-smoke-"));
  t.after(async () => {
    assert.equal(path.dirname(folder), parent);
    assert(path.basename(folder).startsWith("reviewed-graph-smoke-"));
    await fs.rm(folder, { recursive: true, force: true });
  });
  const backup = path.join(folder, "private-copy.json");
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  t.after(() => browser.close());
  const current = "codexforge_brain_graph_v2", legacy = "codexforge_brain_graph_v1";
  const graph = {
    version: 2, meta: { createdAt: 10, updatedAt: 30, projectId: "synthetic" },
    nodes: ["α", "β"].map(id => ({ id, kind: "note", data: { label: "Note " + id, text: "Private " + id },
      meta: { createdAt: 10, updatedAt: 20, sourceRefs: [{ type: "manual", id: "ref-" + id }] } })),
    edges: [{ id: "edge-1", kind: "references", from: "α", to: "β", weight: 0.5, meta: { createdAt: 15, updatedAt: 19 } }],
  };
  const old = { version: 1, nodes: [{ id: "old-7", kind: "note", data: { label: "Legacy note", text: "Unchanged" } }], edges: [] };
  const traffic = [];
  async function openReviewed(page) {
    // The source picker is in the server-rendered shell. Wait for the default graph's client view to mount.
    await page.locator("[data-codexforge-brain-panel-data-integration]").waitFor();
    await page.getByRole("button", { name: "Reviewed graph", exact: true }).click();
    await page.getByRole("region", { name: "Reviewed graph backup" }).waitFor();
  }
  async function profile() {
    const context = await browser.newContext({ acceptDownloads: true, serviceWorkers: "block" });
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname.startsWith("/api/")) {
        traffic.push({ method: request.method(), url: request.url(), body: request.postData() });
        return route.fulfill({ json: { ok: true, result: [], copies: [] } });
      }
      return route.continue();
    });
    const page = await context.newPage();
    await page.goto(origin + "/brain", { waitUntil: "domcontentloaded" });
    await openReviewed(page);
    return page;
  }
  const src = await profile(), dest = await profile();
  const read = (p, k) => p.evaluate(key => localStorage.getItem(key), k);
  const write = (p, k, v) => p.evaluate(([key, value]) => {
    if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value);
  }, [k, v]);
  const choose = async (p, file) => {
    await p.bringToFront();
    await p.getByLabel("Preview a copy", { exact: true }).setInputFiles(file);
    await p.getByRole("button", { name: "Close preview" }).waitFor();
  };
  const approve = dest.getByRole("button", { name: "Approve recovery" });
  const raw = JSON.stringify(graph), oldRaw = JSON.stringify(old);
  await write(src, current, raw);
  await write(src, legacy, oldRaw);
  await write(src, "unrelated-profile-data", "excluded-private-sentinel");
  await src.bringToFront();
  await src.reload();
  await openReviewed(src);
  await src.evaluate(() => Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: undefined }));
  const [download] = await Promise.all([src.waitForEvent("download"),
    src.getByRole("button", { name: "Save graph copy" }).press("Enter")]);
  await download.saveAs(backup);
  const saved = JSON.parse(await fs.readFile(backup, "utf8"));
  assert.deepEqual(saved.graphs, [{ key: current, json: raw }, { key: legacy, json: oldRaw }]);
  assert(!JSON.stringify(saved).includes("excluded-private-sentinel"));
  assert.equal(await read(src, legacy), oldRaw);

  await choose(dest, backup);
  await dest.getByText("2 nodes · 1 relationship", { exact: true }).waitFor();
  await dest.getByText("Inspect nodes and relationships").click();
  await dest.getByText("edge-1", { exact: true }).first().waitFor();
  assert.equal(await read(dest, current), null);
  await approve.click();
  await dest.getByText("Graph recovered in this browser profile.").waitFor();
  assert.equal(await read(dest, current), raw);
  await dest.reload();
  await openReviewed(dest);
  await choose(dest, backup);
  assert(await approve.isDisabled());
  assert.equal(await read(dest, current), raw);
  await dest.getByRole("button", { name: "Close preview" }).click();

  // A graph appears in another tab after selection. The approval handler must recheck the destination.
  await write(dest, current, null);
  await choose(dest, backup);
  const other = dest.getByRole("combobox", { name: "Graph in this file" });
  await other.selectOption("1");
  await dest.getByText("1 node · 0 relationships", { exact: true }).waitFor();
  const conflict = JSON.stringify({ ...graph, nodes: [{ ...graph.nodes[0], data: { label: "Different local note" } }], edges: [] });
  await write(dest, legacy, conflict);
  await approve.click();
  await dest.getByText(/already has a reviewed graph/).first().waitFor();
  assert.equal(await read(dest, legacy), conflict);
  assert.equal(await read(dest, current), null);
  await dest.getByRole("button", { name: "Close preview" }).click();

  await write(dest, legacy, null);
  await choose(dest, { name: "old-key.json", mimeType: "application/json", buffer: Buffer.from(oldRaw) });
  await approve.click();
  await dest.getByText("Graph recovered in this browser profile.").waitFor();
  assert.deepEqual(JSON.parse(await read(dest, current)), { ...old, version: 2 });
  await choose(dest, { name: "broken.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ ...graph, edges: [{ ...graph.edges[0], to: "absent" }] })) });
  await dest.getByRole("alert").filter({ hasText: "Graph validation failed" }).waitFor();
  assert.equal(await approve.count(), 0);
  assert.deepEqual(JSON.parse(await read(dest, current)), { ...old, version: 2 });
  assert.equal(await read(src, current), raw);

  // Supply a real browser file handle in place of the OS save dialog. Test the picker and stream path on legacy-only storage.
  await write(src, current, null);
  await src.evaluate(() => {
    Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: async () =>
      (await navigator.storage.getDirectory()).getFileHandle("copy.json", { create: true }) });
  });
  await src.getByRole("button", { name: "Save graph copy" }).click();
  await src.getByText("Graph copy saved.", { exact: true }).waitFor();
  const legacyFile = await src.evaluate(async () => {
    const handle = await (await navigator.storage.getDirectory()).getFileHandle("copy.json");
    return (await handle.getFile()).text();
  });
  assert.deepEqual(JSON.parse(legacyFile).graphs, [{ key: legacy, json: oldRaw }]);
  assert.equal(await read(src, legacy), oldRaw);
  assert.equal(await read(src, current), null);

  // A failed storage write must preserve even an existing empty slot, and must not report success.
  const empty = JSON.stringify({ version: 2, nodes: [], edges: [], meta: { createdAt: 2, updatedAt: 4 } });
  await write(dest, current, empty);
  await choose(dest, { name: "legacy-copy.json", mimeType: "application/json", buffer: Buffer.from(legacyFile) });
  await dest.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException("Quota exceeded", "QuotaExceededError"); }; });
  await approve.click();
  await dest.getByText("Quota exceeded", { exact: true }).waitFor();
  assert.equal(await read(dest, current), empty);
  assert(!traffic.some(request => request.method !== "GET" || /excluded-private-sentinel|Private α|old-7/.test(decodeURI(JSON.stringify(request)))));
});
