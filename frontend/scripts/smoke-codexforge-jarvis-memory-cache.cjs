"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const checkout = path.resolve(__dirname, "..");
const child = process.argv[2] === "--check";
const workspace = child ? process.cwd() : fs.mkdtempSync(path.join(os.tmpdir(), "codexforge-jarvis-recall-"));
const conversation = "a1".repeat(12);
const source = path.join(workspace, ".codexforge/private-alpha/jarvis-chat");
const head = path.join(source, "conversations", conversation, "head.json");
const revision = path.join(path.dirname(head), "revisions", "00000001.json");
const slot = path.join(source, "slots", "00.json");

async function check() {
  const binary = "build/Release/codexforge_creator_filesystem.node";
  fs.mkdirSync(path.dirname(path.join(workspace, binary)), { recursive: true });
  fs.copyFileSync(path.join(checkout, binary), path.join(workspace, binary));
  fs.mkdirSync(path.dirname(revision), { recursive: true });
  fs.mkdirSync(path.dirname(slot), { recursive: true });
  for (const filename of [slot, head, revision]) fs.writeFileSync(filename, "1");
  require("./codexforge-brain-runtime.cjs");
  const { readCachedJarvisMemory } = require("@/lib/codexforge/brain/learning/jarvis-memory-cache.server");

  let reads = 0;
  let entry = { id: "jarvis:" + conversation + ":" + "bc".repeat(12) + ":0", kind: "decision",
    text: "Use CSV for the fruit fixture.", at: "2026-11-28T09:00:00.000Z", sourceLabel: "Jarvis chat",
    sourceType: "jarvis", sourceId: conversation, relatedDecisionId: null };
  async function validated() { reads++; return [entry]; }
  assert.deepEqual(await readCachedJarvisMemory(validated), [entry]);
  assert.deepEqual(await readCachedJarvisMemory(validated), [entry]);
  assert.equal(reads, 1, "A hit replayed the conversation history");
  const cache = path.join(workspace, ".codexforge/brain/jarvis-memory-cache.json");
  const otherSnapshot = fs.readFileSync(cache);
  entry = { ...entry, text: "Use TSV for the fruit fixture." };
  for (const filename of [slot, head, revision]) {
    const before = reads;
    fs.writeFileSync(filename, "2");
    assert.deepEqual(await readCachedJarvisMemory(validated), [entry]);
    assert.equal(reads, before + 1, "A source change reused stale evidence: " + path.basename(filename));
    assert.deepEqual(await readCachedJarvisMemory(validated), [entry]);
    assert.equal(reads, before + 1, "Changed evidence did not become cacheable");
  }
  // A worker can replace the shared file with another valid fingerprint while this
  // server still has a verified copy for the current extractor and source tree.
  fs.writeFileSync(cache, otherSnapshot);
  const beforeReplacement = reads;
  const result = await readCachedJarvisMemory(validated);
  assert.deepEqual(result, [entry]);
  result[0].text = "Changed by caller";
  assert.deepEqual(await readCachedJarvisMemory(validated), [entry]);
  assert.equal(reads, beforeReplacement, "Another valid shared cache evicted this server's matching view");
  fs.writeFileSync(cache, "damaged cache");
  const beforeCorruption = reads;
  assert.deepEqual(await readCachedJarvisMemory(validated), [entry]);
  assert.equal(reads, beforeCorruption + 1, "Cache corruption hid the authoritative source");
  fs.unlinkSync(slot);
  assert.deepEqual(await readCachedJarvisMemory(async () => []), [], "Removal of a slot resurrected cached evidence");

  // If a source changes during the full validation, the next reader must see
  // that change even when no further writes occur.
  fs.writeFileSync(slot, "3");
  await readCachedJarvisMemory(async () => { fs.writeFileSync(head, "4"); return [entry]; });
  const replacement = { ...entry, text: "Use JSONL for the fruit fixture." };
  assert.deepEqual(await readCachedJarvisMemory(async () => [replacement]), [replacement]);
  console.log("PASS Jarvis recall cache hits, source edits, slot removal, corruption and concurrent change");
}

if (child) {
  assert.equal(path.dirname(workspace), path.resolve(os.tmpdir()));
  assert(path.basename(workspace).startsWith("codexforge-jarvis-recall-"));
  check().catch(error => { console.error(error); process.exitCode = 1; });
} else {
  try {
    const run = spawnSync(process.execPath, [__filename, "--check"], { cwd: workspace, stdio: "inherit", windowsHide: true });
    assert.ifError(run.error);
    process.exitCode = run.status ?? 1;
  } finally {
    assert.equal(path.dirname(workspace), path.resolve(os.tmpdir()));
    fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}
