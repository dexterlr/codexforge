"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
require("./codexforge-brain-runtime.cjs");

const suffix = "brain-feed-" + randomUUID().slice(0, 12);
process.env.NODE_ENV = "test";
for (const owner of ["JARVIS_CHAT", "CREATOR"]) {
  process.env[`CODEXFORGE_${owner}_DETERMINISTIC_TEST_MODE`] = "1";
  process.env[`CODEXFORGE_${owner}_DETERMINISTIC_TEST_SUFFIX`] = suffix;
}

const testDir = path.resolve(".codexforge", "brain-tests", suffix);
const { extractCodexChatMemory } = require("@/lib/codexforge/brain/learning/project-learning");
const development = require("@/lib/codexforge/brain/learning/development-chat.server");
const { readProjectMemoryFeed } = require("@/lib/codexforge/brain/learning/project-learning.server");

function capture(statements) {
  return extractCodexChatMemory(randomUUID(), statements.map((text, index) => ({
    id: String(index), turnId: String(index), role: "user", text,
    at: new Date(Date.UTC(2026, 10, 28, 12, index)).toISOString(),
  })));
}

async function test() {
  const [independent] = capture(["We decided to use SQLite for invoicing."]);
  const [original, revision, outcome] = capture(["We decided to use JSONL for the parcel manifest.",
    "Use CSV instead of JSONL for the parcel manifest.", "The manifest CSV parser passed."]);
  const records = [independent, original, revision, outcome];
  let status = "retained";
  development.readDevelopmentChatMemory = async () => ({ result: records, developmentChatStatus: status });
  fs.mkdirSync(testDir);
  const writer = new DatabaseSync(path.join(testDir, "startup-writer.sqlite"));
  try {
    writer.exec("BEGIN IMMEDIATE");
    const busy = await readProjectMemoryFeed();
    assert.deepEqual(busy.result.map(entry => entry.id), [independent.id]);
    // Once the writer is available, an incomplete source still cannot authorize a new link.
    writer.exec("ROLLBACK");
    status = "storage-error";
    const incomplete = await readProjectMemoryFeed();
    assert.equal(incomplete.developmentChatStatus, status);
    assert.equal(incomplete.result.find(entry => entry.id === revision.id).supersedesDecisionId, undefined);
    status = "retained";
    const saved = await readProjectMemoryFeed();
    assert.equal(saved.result.find(entry => entry.id === revision.id).supersedesDecisionId, original.id);
    assert.equal(saved.result.find(entry => entry.id === outcome.id).relatedDecisionId, revision.id);
    writer.exec("BEGIN IMMEDIATE");
    const replayed = await readProjectMemoryFeed();
    assert.deepEqual(replayed.result, saved.result);
    console.log("PASS busy Brain feed returns independent decisions, retries pending links and reads committed links under contention");
  } finally {
    writer.close();
    fs.rmSync(testDir, { recursive: true });
  }
}

fs.mkdirSync(path.dirname(testDir), { recursive: true });
test().catch(error => { console.error(error); process.exitCode = 1; });
