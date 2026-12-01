"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

async function checkHistory() {
  require("./codexforge-brain-runtime.cjs");
  const { extractCodexChatMemory } = require("@/lib/codexforge/brain/learning/project-learning");
  const { mergeRetainedChatMemory } = require("@/lib/codexforge/brain/learning/retained-chat-memory.server");
  const { readSavedProjectMemory, readProjectMemoryFeed, readCodexProjectMemoryFeed } =
    require("@/lib/codexforge/brain/learning/project-learning.server");
  const thread = randomUUID();
  const turn = (id, role, text) => ({
    id: String(id), turnId: "repair", role, text, at: new Date(Date.UTC(2026, 9, 1, 10, id)).toISOString(),
  });
  const messages = [
    turn(1, "user", "Please fix and rerun the spool checksum and receipt layout checks."),
    turn(2, "assistant", [
      "- **Spool checksum.** The spool checksum test failed. Reading the final block fixed the spool checksum test. The spool checksum test passed on rerun.",
      "- **Receipt layout.** The receipt layout check failed. Measuring the footer fixed the receipt layout check. The receipt layout check passed on rerun.",
    ].join("\n")),
    turn(3, "user", "The calendar retry check failed."),
    turn(4, "user", "The roster import test passed."),
  ];
  const capture = extractCodexChatMemory(thread, messages);
  mergeRetainedChatMemory(thread, capture);
  mergeRetainedChatMemory(thread, capture);

  for (const records of [
    await readSavedProjectMemory(),
    (await readProjectMemoryFeed()).result,
    (await readCodexProjectMemoryFeed()).result,
  ]) {
    const byId = new Map(records.map(entry => [entry.id, entry]));
    assert(records.every(entry => entry.sourceType === "codex-chat" && entry.sourceId === thread));
    for (const [name, fix] of [["spool checksum", "final block"], ["receipt layout", "footer"]]) {
      const matching = records.filter(entry => entry.kind === "did-not-work" && entry.text.toLowerCase().includes(name));
      assert.equal(matching.length, 1, `Replay should yield one failure for ${name}`);
      const repair = matching[0].repair;
      assert(repair, `Missing repair history for ${name}`);
      assert(byId.get(repair.fixId)?.text.toLowerCase().includes(fix), `Wrong fix for ${name}`);
      const rerun = byId.get(repair.rerunId);
      assert(rerun?.text.toLowerCase().includes(name) && /passed/i.test(rerun.text), `Wrong rerun for ${name}`);
    }
    const unresolved = records.find(entry => entry.kind === "did-not-work" && /calendar/i.test(entry.text));
    assert(unresolved && !unresolved.repair, "An unrelated pass must leave the calendar failure open");
  }
  console.log("PASS chat capture, archive replay, Brain page feed, and saved chat lookup preserve two separate repairs without a project note");
}

if (process.argv[2] === "--child") {
  checkHistory().catch(error => { console.error(error); process.exitCode = 1; });
} else {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "codexforge-chat-repairs-"));
  try {
    const native = path.join("build", "Release", "codexforge_creator_filesystem.node");
    fs.mkdirSync(path.join(workspace, path.dirname(native)), { recursive: true });
    fs.copyFileSync(path.join(__dirname, "..", native), path.join(workspace, native));
    const env = { ...process.env, CODEX_HOME: path.join(workspace, "home"), NODE_ENV: "production" };
    for (const key of Object.keys(env)) {
      if (/^CODEXFORGE_(CREATOR|JARVIS_CHAT)_DETERMINISTIC_TEST_/u.test(key)) delete env[key];
    }
    execFileSync(process.execPath, [__filename, "--child"], { cwd: workspace, env, stdio: "inherit", windowsHide: true });
  } finally {
    assert.equal(path.dirname(workspace), path.resolve(os.tmpdir()));
    fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
}
