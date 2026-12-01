"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "codexforge-submitted-reminder-"));
const workspace = path.join(temp, "workspace");
const home = path.join(temp, "home");
const scripts = path.join(workspace, "scripts");
const session = randomUUID(), turn = randomUUID(), earlier = randomUUID();
const question = "Resume the cedar parcel manifest.";
const outcome = "The cedar parcel manifest passed the overnight check.";
const file = path.join(home, "sessions/2026/11/28", "rollout-2026-11-28T08-00-00-" + session + ".jsonl");
const record = (type, payload) => JSON.stringify({ type, payload }) + "\n";
const event = (type, id, extra) => record("event_msg", { type, turn_id: id, thread_id: session, ...extra });

function run() {
  const binary = "build/Release/codexforge_creator_filesystem.node";
  for (const dir of [scripts, path.dirname(file), path.join(workspace, "docs/development"), path.dirname(path.join(workspace, binary))]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.copyFileSync(path.join(__dirname, "..", binary), path.join(workspace, binary));
  for (const name of ["codexforge-brain-prompt.cjs", "codexforge-brain-rollout.cjs", "codexforge-brain-project-chats.cjs"]) {
    fs.copyFileSync(path.join(__dirname, name), path.join(scripts, name));
  }
  fs.writeFileSync(path.join(scripts, "codexforge-brain-runtime.cjs"),
    "module.exports = require(" + JSON.stringify(path.join(__dirname, "codexforge-brain-runtime.cjs")) + ");");
  fs.writeFileSync(path.join(workspace, "docs/development/project-memory.md"), [
    "## 2026-11-27 — Parcel manifest", "Decision: Use overnight checks for the cedar parcel manifest.", "Worked: " + outcome,
  ].join("\n"));
  const catalog = new DatabaseSync(path.join(home, "state_5.sqlite"));
  const projection = new DatabaseSync(path.join(home, "thread_history_1.sqlite"));
  try {
    catalog.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT, history_mode TEXT, source TEXT, thread_source TEXT, " +
      "agent_path TEXT, rollout_path TEXT, archived INTEGER, created_at_ms INTEGER, created_at INTEGER)");
    catalog.prepare("INSERT INTO threads VALUES (?,?,'paginated','vscode',NULL,NULL,?,0,?,NULL)").run(session, workspace, file, Date.now());
    projection.exec("CREATE TABLE thread_turns(thread_id TEXT, turn_id TEXT, status TEXT, final_agent_item_id TEXT, rollout_ordinal INTEGER);" +
      "CREATE TABLE thread_items(thread_id TEXT, turn_id TEXT, item_type TEXT, item_id TEXT, item_json TEXT, rollout_ordinal INTEGER)");
    const message = { type: "userMessage", id: randomUUID(), content: [{ type: "text", text: question }] };
    projection.prepare("INSERT INTO thread_turns VALUES (?,?,'inProgress',NULL,12)").run(session, turn);
    projection.prepare("INSERT INTO thread_items VALUES (?,?,'userMessage',?,?,15)").run(session, turn, message.id, JSON.stringify(message));
    const start = record("session_meta", { id: session, cwd: workspace, source: "vscode", history_mode: "paginated", timestamp: new Date().toISOString() });
    const opening = start + event("task_started", earlier) + event("item_completed", earlier, { item: { ...message, type: "UserMessage", content: [{ type: "text", text: "Earlier unrelated question." }] } }) +
      event("task_complete", earlier) + event("task_started", turn) + record("response_item", { type: "message", role: "user",
        content: [{ type: "input_text", text: "# AGENTS.md instructions for a different topic" }] });
    const active = opening + event("item_completed", turn, { item: { ...message, type: "UserMessage" } });
    fs.writeFileSync(file, active);
    const env = { ...process.env, CODEX_THREAD_ID: session, CODEX_HOME: home, NODE_ENV: "production" };
    for (const key of Object.keys(env)) if (/^CODEXFORGE_(?:CREATOR|JARVIS_CHAT)_DETERMINISTIC_TEST_/u.test(key)) delete env[key];
    function submit(nodeArgs = []) {
      const result = spawnSync(process.execPath, [...nodeArgs, path.join(scripts, "codexforge-brain-prompt.cjs"), "--submitted"],
        { cwd: workspace, env, encoding: "utf8", windowsHide: true, timeout: 60_000 });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    }
    // The new turn has only startup instructions and a tool result. Its earlier
    // genuine user question cannot stand in for a missing submission.
    fs.writeFileSync(file, opening + record("response_item", { type: "function_call_output", output: question }));
    projection.prepare("UPDATE thread_items SET turn_id=?").run(earlier);
    assert.deepEqual(submit(), {}, "Startup instructions, tool output or a previous turn supplied the question");
    projection.prepare("UPDATE thread_items SET turn_id=?").run(turn);
    fs.writeFileSync(file, active);
    projection.prepare("UPDATE thread_turns SET turn_id=?").run(earlier);
    assert.deepEqual(submit(), {}, "Disagreeing turn IDs were accepted");
    projection.prepare("UPDATE thread_turns SET turn_id=?, status='completed'").run(turn);
    assert.deepEqual(submit(), {}, "The closed projection was ignored");
    projection.exec("UPDATE thread_turns SET status='inProgress'");
    catalog.prepare("UPDATE threads SET cwd=?").run(temp);
    assert.deepEqual(submit(), {}, "Another workspace was accepted");
    catalog.prepare("UPDATE threads SET cwd=?,agent_path='/root/review'").run(workspace);
    assert.deepEqual(submit(), {}, "A subagent was mistaken for a user chat");
    catalog.exec("UPDATE threads SET agent_path=NULL");
    const preload = path.join(scripts, "close-turn.cjs");
    fs.writeFileSync(preload, [
      'const r = require("./codexforge-brain-rollout.cjs"), read = r.submittedTurn;',
      'let count = 0;',
      'r.submittedTurn = (...args) => {',
      '  if (++count === 2) require("node:fs").appendFileSync(' + JSON.stringify(file) + ', ' + JSON.stringify(event("task_complete", turn)) + ');',
      '  return read(...args);',
      '};',
    ].join("\n"));
    assert.deepEqual(submit(["--require", preload]), {}, "An ended turn received a late delivery");
    assert(!fs.existsSync(path.join(workspace, ".codexforge/brain/reminders", session)));
    fs.writeFileSync(file, active);
    const result = submit();
    assert.equal(result.source, "Submitted chat Brain lookup");
    assert(result.reminder.includes(outcome));
    assert.deepEqual(submit(), result, "Retry changed the same turn's reminder");
    console.log("PASS submitted user prompt lookup, turn agreement, active-turn recheck, late receipt prevention and project isolation");
  } finally { projection.close(); catalog.close(); }
}

try { run(); }
finally {
  assert.equal(path.dirname(temp), path.resolve(os.tmpdir()));
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}
