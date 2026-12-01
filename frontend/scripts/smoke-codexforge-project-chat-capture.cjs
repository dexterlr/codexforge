"use strict";

const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { setTimeout: sleep } = require("node:timers/promises");
const { createTables } = require("./smoke-codexforge-codex-chat-memory.cjs");

async function run(temp) {
  const workspace = path.join(temp, "workspace"), home = path.join(temp, "home");
  const brain = path.join(workspace, ".codexforge", "brain");
  const sessions = path.join(home, "sessions", "2026", "11", "26");
  const subdir = path.join(workspace, "src"), nested = path.join(workspace, "child");
  const binary = "build/Release/codexforge_creator_filesystem.node";
  for (const dir of [brain, sessions, subdir, path.join(nested, ".git"), path.dirname(path.join(workspace, binary))]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.copyFileSync(path.join(__dirname, "..", binary), path.join(workspace, binary));
  const env = { ...process.env, NODE_ENV: "production", CODEX_HOME: home, CODEXFORGE_BRAIN_PROJECT_CAPTURE: "1" };
  delete env.NEXT_PHASE;
  delete env.CODEXFORGE_BRAIN_SUPERVISOR_PID;
  for (const key of Object.keys(env)) if (/^CODEXFORGE_(CREATOR|JARVIS_CHAT)_DETERMINISTIC_TEST_/u.test(key)) delete env[key];
  const catalog = new DatabaseSync(path.join(home, "state_5.sqlite"));
  const history = new DatabaseSync(path.join(home, "thread_history_1.sqlite"));
  createTables(catalog, history);
  catalog.exec("ALTER TABLE threads ADD COLUMN created_at_ms INTEGER; ALTER TABLE threads ADD COLUMN created_at INTEGER;" +
    " ALTER TABLE threads ADD COLUMN source TEXT; ALTER TABLE threads ADD COLUMN thread_source TEXT;" +
    " ALTER TABLE threads ADD COLUMN agent_path TEXT; ALTER TABLE threads ADD COLUMN rollout_path TEXT");
  const worker = spawn(process.execPath, [path.join(__dirname, "codexforge-brain-worker.cjs")],
    { cwd: workspace, env, stdio: ["ignore", "ignore", "inherit"], windowsHide: true });
  const finished = once(worker, "close");
  async function until(test, label) {
    const deadline = Date.now() + 20_000;
    while (!test()) { assert.equal(worker.exitCode, null); assert(Date.now() < deadline, label); await sleep(25); }
  }
  function make(cwd, source, at, indexed = true) {
    const id = randomUUID(), turn = randomUUID(), filename = path.join(sessions, "rollout-2026-11-26T08-00-00-" + id + ".jsonl");
    const item = { id, cwd, source, thread_source: "user", history_mode: "paginated", timestamp: new Date(at).toISOString() };
    const header = { type: "session_meta", payload: item };
    fs.writeFileSync(filename, [header, { type: "event_msg", payload: { type: "task_started", turn_id: turn } }].map(JSON.stringify).join("\n") + "\n");
    if (indexed) {
      catalog.prepare("INSERT INTO threads(id,cwd,history_mode,created_at,created_at_ms,source,thread_source,rollout_path) VALUES(?,?,'paginated',?,?,?,'user',?)")
        .run(id, cwd, Math.floor(at / 1000), at, source, filename);
      history.prepare("INSERT INTO thread_turns VALUES(?,?,1,NULL,'inProgress')").run(id, turn);
    }
    let sequence = 2;
    function say(text, writeDatabase = indexed) {
      const itemId = randomUUID(), ts = at + sequence;
      const message = { id: itemId, type: "userMessage", content: [{ type: "text", text }] };
      fs.appendFileSync(filename, JSON.stringify({ type: "event_msg", payload: { type: "item_completed", thread_id: id, turn_id: turn,
        started_at_ms: ts, item: { ...message, type: "UserMessage" } } }) + "\n");
      if (writeDatabase) history.prepare("INSERT INTO thread_items VALUES(?,?,?,?,?,'userMessage',?,?)")
        .run(id, turn, itemId, sequence, ts, JSON.stringify(message), sequence);
      sequence++;
    }
    const records = () => {
      const dir = path.join(brain, "retained-chats", id, "pages-0");
      return fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => /^\d+\.json$/u.test(f))
        .flatMap(f => JSON.parse(fs.readFileSync(path.join(dir, f))).entries) : [];
    };
    return { id, turn, filename, say, records };
  }
  try {
    const policy = path.join(brain, "project-capture.json");
    await until(() => fs.existsSync(policy), "No project capture activation");
    const since = JSON.parse(fs.readFileSync(policy)).since;
    const first = make(workspace, "vscode", since + 1), second = make(subdir, "cli", since + 2);
    const excluded = [make(workspace, "vscode", since - 1000), make(temp, "vscode", since + 1),
      make(nested, "cli", since + 1), make(workspace, '{"subagent":"review"}', since + 1)];
    const decision = "We decided to use SQLite for exports.";
    const success = "The SQLite export tests passed.";
    const failure = "The SQLite export migration failed.";
    for (const record of [first, second, ...excluded]) record.say(decision);
    await until(() => first.records().length === 1 && second.records().length === 1, "New root and child chats were not saved");
    await until(() => JSON.parse(fs.readFileSync(path.join(brain,"worker-status.json"))).deletionGuard, "Both source handles were not armed");
    first.say(success);
    second.say(failure, false);
    catalog.prepare("DELETE FROM threads WHERE id=?").run(second.id);
    fs.unlinkSync(second.filename);
    await until(() => first.records().length === 2 && second.records().length === 2, "Deleted chat lost its last outcome");
    for (const [chat, text] of [[first, success], [second, failure]]) {
      assert.equal(chat.records().find(row => row.text === text).relatedDecisionId, chat.records().find(row => row.text === decision).id);
    }
    assert(excluded.every(chat => !chat.records().length));
    const unindexed = make(subdir, "vscode", Date.now(), false);
    unindexed.say(decision); unindexed.say(success); unindexed.say(failure);
    function close(chat, cwd) {
      const event = { hook_event_name: "SessionEnd", cwd, session_id: chat.id, transcript_path: chat.filename };
      const result = spawnSync(process.execPath, ["-e", "require(process.argv[1]).main(process.cwd()).catch(() => {process.exitCode=1})",
        path.join(__dirname, "codexforge-brain-session-end.cjs")], { cwd: workspace, env, input: JSON.stringify(event), windowsHide: true, timeout: 3000 });
      assert.ifError(result.error); assert.equal(result.status, 0);
    }
    close(unindexed, subdir); close(unindexed, subdir);
    assert.deepEqual(new Set(unindexed.records().map(e => e.text)), new Set([decision, success, failure]));
    assert.equal(unindexed.records().length, 3);
    close(excluded[0], workspace); close(excluded[1], temp); close(excluded[3], workspace);
    assert(excluded.every(chat => !chat.records().length));
    assert(!fs.existsSync(path.join(brain, "development-chat.json")));
    console.log("PASS independent new desktop/CLI chats, real subdirectory, immediate deletion, unindexed SessionEnd, activation cutoff, foreign/internal exclusions and idempotency with no binding or server");
  } finally {
    if (worker.exitCode === null) worker.kill();
    await finished;
    history.close(); catalog.close();
  }
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "codexforge-project-chat-test-"));
run(temp).catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  assert.equal(path.dirname(temp), path.resolve(os.tmpdir()));
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
});
