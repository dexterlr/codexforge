"use strict";
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { createResultHistoryFixture, question } = require("./smoke-codexforge-brain-result-history.cjs");
const storage = path.join(__dirname, "codexforge-brain-storage.cjs");
const binary = "build/Release/codexforge_creator_filesystem.node";
const offlineReport = "The poplar ledger checksum check passed.";

async function fixtureStep(action, id) {
  const { readProjectMemoryFeed } = require("@/lib/codexforge/brain/learning/project-learning.server");
  const { mergeRetainedChatMemory, BrainCaptureQueued } = require("@/lib/codexforge/brain/learning/retained-chat-memory.server");
  const { listReportCopies, readReportCopy } = require("@/lib/codexforge/brain/learning/report-copies.server");
  const { writeDecisionSupersession } = require("@/lib/codexforge/brain/learning/decision-supersession.server");
  const { searchResultHistory } = require("@/lib/codexforge/brain/learning/similar-work");
  const root = "codex-chat:" + id + ":user:storage";
  const decision = { id: root + ":0", sourceType: "codex-chat", sourceId: id, sourceLabel: "User message",
    at: "2026-01-01T01:00:00.000Z", text: "Use CSV for the spruce ledger.", kind: "decision", relatedDecisionId: null };
  if (action === "seed") {
    mergeRetainedChatMemory(id, [decision]);
    writeDecisionSupersession(decision, "Use TSV for the spruce ledger.");
  } else if (action === "offline" || action === "online") {
    const observations = [decision, { ...decision, id: root + ":1", kind: "worked", text: "The spruce ledger check passed.", relatedDecisionId: decision.id }];
    if (action === "offline") {
      assert.throws(() => mergeRetainedChatMemory(id, observations), BrainCaptureQueued);
      assert.throws(() => mergeRetainedChatMemory(id, observations), BrainCaptureQueued);
      assert.throws(() => listReportCopies(), /unavailable/);
    } else mergeRetainedChatMemory(id, observations);
  } else {
    const feed = await readProjectMemoryFeed();
    const result = searchResultHistory(feed.result, question, feed.repeats);
    assert.equal(result.length, 3);
    assert.equal(result[1].label, "Repeated report · 0 new results");
    assert.equal(result[2].label, "Executed rerun · 1 new result");
    assert(feed.result.some(entry => entry.text === "Use TSV for the spruce ledger."));
    const copies = listReportCopies();
    assert.equal(copies.length, 1);
    const copy = readReportCopy(copies[0].reportId);
    assert.equal(copy.reportId, copies[0].reportId);
    assert.equal(copy.message, "Second sample.\n\nThe Sorrel CSV check passed.");
    return { run: result[2].entry.outcomeRunId, reportId: copies[0].reportId,
      closedChatReports: feed.result.filter(entry => entry.text === offlineReport).length,
      captured: feed.result.filter(entry => entry.text === "The spruce ledger check passed.").length };
  }
}

function rehearse() {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "brain-storage-fixture-"));
  const workspace = path.join(fixture, "workspace");
  fs.mkdirSync(path.join(workspace, path.dirname(binary)), { recursive: true });
  fs.copyFileSync(path.resolve(__dirname, "..", binary), path.join(workspace, binary));
  const source = createResultHistoryFixture(workspace);
  const destinationParent = process.argv[2] ? path.resolve(process.argv[2]) : fixture;
  const target = path.join(destinationParent, "brain-storage-rehearsal-" + randomUUID());
  const rollbackRehearsal = path.join(fixture, "unchanged-rollback");
  const id = randomUUID();
  const env = { ...process.env, CODEX_HOME: source.home };
  for (const key of Object.keys(env)) if (/^CODEXFORGE_(?:JARVIS_CHAT|CREATOR)_DETERMINISTIC_TEST_/u.test(key)) delete env[key];
  function run(args, ok = true, extraEnv = {}, input) {
    const child = spawnSync(process.execPath, args, { cwd: workspace, windowsHide: true, env: { ...env, ...extraEnv }, encoding: "utf8", input });
    assert.ifError(child.error);
    assert.equal(child.status === 0, ok, child.stderr || child.stdout);
    return child.stdout.trim();
  }
  const step = (action, extraEnv) => run([__filename, "--fixture", action, id], true, extraEnv);
  const move = to => JSON.parse(run([storage, "move", to]));
  try {
    run([path.join(__dirname, "smoke-codexforge-brain-result-history.cjs"), "--save-copy"]);
    step("seed");
    const initial = JSON.parse(step("inspect"));
    const baseline = JSON.parse(run([storage, "status"]));
    const busy = new DatabaseSync(path.join(workspace, ".codexforge/brain/startup-writer.sqlite"));
    try {
      busy.exec("BEGIN IMMEDIATE");
      run([storage, "move", target], false);
      assert(!fs.existsSync(target));
    } finally { busy.close(); }
    const moved = move(rollbackRehearsal);
    assert.deepEqual(moved.verified, baseline.verified);
    assert.deepEqual(JSON.parse(step("inspect")), initial);
    assert.deepEqual(JSON.parse(run([storage, "restore-original"])).verified, baseline.verified);
    const second = move(target);
    assert.deepEqual(second.verified, baseline.verified);
    const missing = target + "-offline";
    fs.renameSync(target, missing);
    try {
      step("offline");
      // The final report only exists while the volume is offline. Close the simulated source before replay.
      const history = new DatabaseSync(path.join(source.home, "thread_history_1.sqlite"));
      try {
        const turn = randomUUID(), report = randomUUID();
        const item = { type: "agentMessage", phase: "final_answer", id: report, text: offlineReport };
        history.prepare("INSERT INTO thread_turns VALUES (?,?,?,?,'completed')").run(source.thread, turn, 100, report);
        history.prepare("INSERT INTO thread_items VALUES (?,?,?,?,?,?,?,?)")
          .run(source.thread, turn, report, 101, Date.now(), item.type, JSON.stringify(item), 101);
      } finally { history.close(); }
      const hook = path.join(__dirname, "codexforge-brain-session-end.cjs");
      const event = JSON.stringify({ hook_event_name: "SessionEnd", session_id: source.thread, cwd: workspace });
      for (let attempt = 0; attempt < 2; attempt++) {
        run(["-e", "require(process.argv[1]).main(process.cwd()).catch(e=>{console.error(e);process.exitCode=1})", hook], true, {}, event);
      }
      const db = new DatabaseSync(path.join(workspace, ".codexforge/brain/pending-capture.sqlite"), { readOnly: true });
      try { assert.equal(db.prepare("SELECT COUNT(*) n FROM captures").get().n, 2); } finally { db.close(); }
      fs.renameSync(source.home, path.join(fixture, "closed-source-home"));
      assert(!fs.existsSync(target), "Missing destination must not be recreated");
    } finally { fs.renameSync(missing, target); }
    run([storage, "replay"]);
    step("online");
    const recovered = { ...initial, captured: 1, closedChatReports: 1 };
    assert.deepEqual(JSON.parse(step("inspect")), recovered);
    const otherHome = path.join(fixture, "other-home");
    fs.mkdirSync(otherHome);
    assert.deepEqual(JSON.parse(step("inspect", { CODEX_HOME: otherHome })), recovered);
    run([storage, "restore-original"], false);
    const reverse = move(path.join(fixture, "rollback-with-new-records"));
    assert.notEqual(reverse.verified.sha256, baseline.verified.sha256);
    assert.deepEqual(JSON.parse(step("inspect")), recovered);
    console.log("PASS matched bytes and permissions, exclusive writer contention, unchanged rollback, same-wording rerun and opted-in report, unavailable drive queue replay, separate source homes, and recovery with newer records.");
  } finally {
    if (path.dirname(target) === destinationParent && /^brain-storage-rehearsal-[a-f0-9-]{36}$/u.test(path.basename(target))) {
      fs.rmSync(target, { recursive: true, force: true });
    }
    assert.equal(path.dirname(fixture), path.resolve(os.tmpdir()));
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}
if (process.argv[2] === "--fixture") fixtureStep(process.argv[3], process.argv[4]).then(result => {
  if (result) console.log(JSON.stringify(result));
}).catch(error => { console.error(error); process.exitCode = 1; });
else rehearse();
