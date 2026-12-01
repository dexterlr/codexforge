"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

// Load the same server modules as Next. This process only opens disposable fixture databases.
require("./codexforge-brain-runtime.cjs");

const codexHistory = require("@/lib/codexforge/brain/learning/codex-history.server.ts");
const { readCodexHistory } = codexHistory;
const { readRollout } = require("./codexforge-brain-rollout.cjs");
const { extractCodexChatMemory } = require("@/lib/codexforge/brain/learning/project-learning.ts");

function createTables(state, history) {
  state.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE threads (
      id TEXT PRIMARY KEY, cwd TEXT NOT NULL, history_mode TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0
    );
  `);
  history.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE thread_turns (
      thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, rollout_ordinal INTEGER NOT NULL,
      final_agent_item_id TEXT, status TEXT NOT NULL, PRIMARY KEY(thread_id, turn_id)
    );
    CREATE TABLE thread_items (
      thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, item_id TEXT NOT NULL,
      rollout_ordinal INTEGER NOT NULL, created_at_ms INTEGER NOT NULL, item_type TEXT NOT NULL,
      item_json TEXT NOT NULL, updated_at_ordinal INTEGER, PRIMARY KEY(thread_id, item_id)
    );
  `);
}

function test(codexHome, state, history) {
  createTables(state, history);
  const workspace = path.join(codexHome, "workspace");
  fs.mkdirSync(workspace);
  const thread = randomUUID();
  const other = randomUUID();
  const saveThread = state.prepare("INSERT INTO threads (id, cwd, history_mode) VALUES (?, ?, 'paginated')");
  saveThread.run(thread, workspace);
  saveThread.run(other, workspace);
  const insertTurn = history.prepare("INSERT INTO thread_turns VALUES (?, ?, ?, NULL, 'inProgress')");
  const insertItem = history.prepare("INSERT INTO thread_items VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  const completed = history.prepare("UPDATE thread_turns SET final_agent_item_id=?, status='completed' WHERE thread_id=? AND turn_id=?");
  const epoch = Date.UTC(2026, 10, 26, 10);
  function start(threadId, ordinal) {
    const turnId = randomUUID();
    insertTurn.run(threadId, turnId, ordinal);
    return { threadId, turnId };
  }
  function add(turn, ordinal, record) {
    const id = randomUUID();
    insertItem.run(turn.threadId, turn.turnId, id, ordinal, epoch + ordinal * 1000,
      record.type, JSON.stringify({ ...record, id }), ordinal);
    return id;
  }
  function user(turn, ordinal, text) {
    return add(turn, ordinal, { type: "userMessage", clientId: randomUUID(), content: [{ type: "text", text, text_elements: [] }] });
  }
  function final(turn, ordinal, text) {
    const id = add(turn, ordinal, { type: "agentMessage", phase: "final_answer", text });
    completed.run(id, turn.threadId, turn.turnId);
    return id;
  }
  const getMessages = () => readCodexHistory(codexHome, thread, workspace);
  const memories = () => extractCodexChatMemory(thread, getMessages() ?? []);
  const decision = "We decided to use SQLite.";
  const report = "The SQLite integration tests passed.";
  const failure = "The SQLite migration failed.";

  const one = start(thread, 1);
  const unrelated = start(other, 1);
  user(unrelated, 2, "We decided to use a different database.");
  // Insert the final response first to check that database insertion order never governs recall.
  final(one, 8, report);
  user(one, 2, decision);
  add(one, 3, { type: "agentMessage", phase: "commentary", text: "The unrelated test passed." });
  add(one, 4, { type: "commandExecution", aggregatedOutput: "Decision: Use command output." });
  add(one, 5, { type: "contextCompaction", text: "Decision: Use a generated summary." });
  add(one, 6, { type: "agentMessage", phase: "final_answer", text: "The superseded test passed." });
  user(one, 7, "<environment_context>\nWe decided to copy the environment.\n</environment_context>");
  assert.deepEqual(getMessages().map(message => message.text), [decision, report]);
  const initial = memories();
  const choice = initial.find(entry => entry.kind === "decision");
  assert(choice);
  assert.deepEqual(initial.map(entry => entry.kind), ["decision", "worked"]);
  assert.equal(initial[1].relatedDecisionId, choice.id);
  assert(initial.every(entry => entry.sourceType === "codex-chat" && entry.sourceId === thread));
  const duplicateMessages = getMessages().flatMap(message => [message, message]);
  assert.deepEqual(extractCodexChatMemory(thread, duplicateMessages), initial);
  console.log("PASS existing decision, final report, provenance, canonical ordering and isolation from sibling histories and tool events");

  const two = start(thread, 10);
  user(two, 11, failure);
  const updated = memories();
  assert.deepEqual(updated.slice(0, 2), initial);
  assert.equal(updated.length, 3);
  assert.equal(updated[2].kind, "did-not-work");
  assert.equal(updated[2].relatedDecisionId, choice.id);
  assert.deepEqual(memories(), updated);
  assert.equal(new Set(updated.map(entry => entry.id)).size, updated.length);
  final(two, 12, "I recommend using PostgreSQL. Maybe the SQLite tests passed.");
  const three = start(thread, 13);
  user(three, 14, "> We decided to keep the example.\n\n```\nThe sample test passed.\n```");
  final(three, 15, "For example, the deployment failed.");
  const four = start(thread, 16);
  const fakeCredential = "sk-" + "X".repeat(32);
  user(four, 17, "We decided to use " + fakeCredential + ".");
  assert.deepEqual(memories(), updated);
  assert.equal(fs.existsSync(path.join(workspace, "docs", "development", "project-memory.md")), false);
  console.log("PASS appended user outcome links to the decision, repeated reads are stable, and suggested, quoted or secret-bearing text stays out");

  assert.throws(() => readCodexHistory(codexHome, thread, path.dirname(workspace)));
  // The live source projection follows rollbacks. Retention is tested separately.
  history.prepare("DELETE FROM thread_turns WHERE thread_id=? AND turn_id=?").run(thread, two.turnId);
  assert.deepEqual(memories(), initial, "Orphaned items from a reverted turn were remembered");
  history.prepare("DELETE FROM thread_items WHERE thread_id=? AND turn_id=?").run(thread, two.turnId);
  assert.deepEqual(memories(), initial);
  const five = start(thread, 20);
  user(five, 21, "Can you build offline recall?");
  final(five, 22, "TypeScript, storage integration tests, and browser checks passed. Two older checks still flag the graph loader.");
  const later = memories().slice(initial.length);
  assert.deepEqual(later.map(entry => entry.kind), ["decision", "worked", "did-not-work"]);
  assert(later.slice(1).every(entry => entry.relatedDecisionId === later[0].id));
  const proposal = start(thread, 25);
  final(proposal, 26, "I recommend using SQLite for the local cache.");
  const beforeAccepting = memories();
  const accepted = start(thread, 27);
  user(accepted, 28, "Yes, go with that.");
  final(accepted, 29, "Switching to SQLite fixed the timeout.");
  const acceptedEntries = memories().slice(beforeAccepting.length);
  assert.deepEqual(acceptedEntries.map(entry => entry.kind), ["decision", "worked"]);
  assert.match(acceptedEntries[0].text, /using SQLite for the local cache/);
  assert.equal(acceptedEntries[1].relatedDecisionId, acceptedEntries[0].id);

  const beforeRecall = memories().length;
  const recall = start(thread, 30);
  user(recall, 31, "i reloaded the hooks and clicked trust on UserPromptSubmit can you check its active now " +
    "and test that a new chat reminds us what worked and what failed while keeping this chat open");
  const planning = start(thread, 32);
  user(planning, 33, "Draft a two-sentence plan to validate how the Brain software automatically learns from decisions on the existing page. " +
    "Keep this planning-only. Keep the review read-only. Please use only your opening context, give the concrete results in two sentences.");
  const question = start(thread, 34);
  user(question, 35, "What failed? Please remind me what failed last time. Keep this planning-only.");
  final(question, 36, `${report} ${failure}`);
  assert.deepEqual(memories().slice(beforeRecall), [], "Requests for recall and instructions about this reply became project memories");

  const durable = "Keep the nightly Brain export in SQLite.";
  const success = "What worked: The nightly export tests passed.";
  const actualFailure = "What failed: Two older checks had flagged the Brain graph-loading effect and a Decision Log styling expectation.";
  const mixed = start(thread, 37);
  user(mixed, 38, `What failed? ${durable} Keep this planning-only.`);
  final(mixed, 39, `${success}\n${actualFailure}`);
  const captured = memories().slice(beforeRecall);
  assert.deepEqual(captured.map(({ kind, text }) => [kind, text]), [
    ["decision", durable], ["worked", success], ["did-not-work", actualFailure],
  ]);
  assert(captured.slice(1).every(outcome => outcome.relatedDecisionId === captured[0].id));
  const feature = "Can you make the Brain remind us what worked and what failed last time?";
  user(start(thread, 40), 41, feature);
  const mode = "Keep the Brain review panel in planning-only mode.";
  const failureReport = "The Brain review panel failed to load.";
  user(start(thread, 42), 43, mode);
  user(start(thread, 44), 45, `${failureReport} What failed last time?`);
  const rerun = start(thread, 46);
  user(rerun, 47, "Rerun the SQLite migration. Also remind me what failed last time.");
  final(rerun, 48, failure);
  const databaseMode = "Keep the database read-only.";
  user(start(thread, 49), 50, databaseMode);
  const subsequent = memories().slice(beforeRecall + captured.length);
  assert.deepEqual(subsequent.map(({ kind, text }) => [kind, text]), [
    ["decision", feature], ["decision", mode], ["did-not-work", failureReport], ["did-not-work", failure], ["decision", databaseMode],
  ]);
  assert.equal(subsequent[2].relatedDecisionId, subsequent[1].id);
  console.log("PASS recall questions and planning-only instructions stay out while feature decisions and actual reports are retained");

  state.prepare("UPDATE threads SET history_mode='legacy' WHERE id=?").run(thread);
  assert.throws(getMessages);
  state.prepare("DELETE FROM threads WHERE id=?").run(thread);
  assert.deepEqual(memories(), []);
  assert.equal(getMessages(), null);
  assert.equal(readCodexHistory(codexHome, randomUUID(), workspace), null);
  const emptyHome = path.join(codexHome, "empty-home");
  fs.mkdirSync(emptyHome);
  assert.throws(() => readCodexHistory(emptyHome, thread, workspace));
  assert.deepEqual(fs.readdirSync(emptyHome), []);
  console.log("PASS workspace binding, removed turns, deleted chat, and absent chat");

  // Older catalogues have no thread_source. Once present, only the first delivery
  // inside a user-owned project chat can act as the plan's delegated provenance.
  state.exec("ALTER TABLE threads ADD COLUMN source TEXT; ALTER TABLE threads ADD COLUMN thread_source TEXT; ALTER TABLE threads ADD COLUMN agent_path TEXT");
  const delegated = randomUUID();
  saveThread.run(delegated, workspace);
  const starter = start(delegated, 1);
  const prompt = "Draft a plan to test import labels. Keep this planning-only.";
  const delivery = { type: "functionCallOutput", namespace: "codex_app", name: "create_thread",
    output: `<codex_delegation>\n  <source_thread_id>${randomUUID()}</source_thread_id>\n  <input>${prompt}</input>\n</codex_delegation>` };
  const deliveryId = add(starter, 2, delivery);
  const comparison = delivery.output.replace(prompt, "Check the import label when x < 10.");
  assert.equal(codexHistory.delegatedTask(comparison, delegated).prompt, "Check the import label when x < 10.");
  assert.equal(codexHistory.delegatedTaskInput(comparison, delegated), null);
  assert.equal(codexHistory.delegatedTask(delivery.output.replace(prompt, "</input><input>second"), delegated), null);
  const normal = start(delegated, 3);
  add(normal, 4, delivery);
  const ordinary = () => readCodexHistory(codexHome, delegated, workspace);
  assert.deepEqual(ordinary(), []);
  state.prepare("UPDATE threads SET source='vscode',thread_source='agent_created_thread' WHERE id=?").run(delegated);
  const expected = [{ id: deliveryId, turnId: starter.turnId, role: "user", origin: "delegated-task", text: prompt,
    at: new Date(epoch + 2000).toISOString() }];
  assert.deepEqual(ordinary(), expected);
  state.prepare("UPDATE threads SET agent_path='/root/worker' WHERE id=?").run(delegated);
  assert.deepEqual(ordinary(), []);
  state.prepare("UPDATE threads SET agent_path=NULL WHERE id=?").run(delegated);
  const updateDelivery = (patch) => history.prepare("UPDATE thread_items SET item_json=? WHERE thread_id=? AND item_id=?")
    .run(JSON.stringify({ ...delivery, id: deliveryId, ...patch }), delegated, deliveryId);
  for (const patch of [{ namespace: "other" }, { name: "other" }, { output: "Keep this planning-only." },
    { output: delivery.output.replace(prompt, prompt + "</input><input>Another prompt") }]) {
    updateDelivery(patch);
    assert.deepEqual(ordinary(), []);
  }

  const header = { type: "session_meta", payload: { id: delegated, cwd: workspace, source: "vscode", thread_source: "agent_created_thread" } };
  const startEvent = { type: "event_msg", payload: { type: "task_started", turn_id: starter.turnId } };
  const typed = { type: "event_msg", payload: { type: "item_completed", thread_id: delegated, turn_id: starter.turnId,
    started_at_ms: epoch + 2000, item: { ...delivery, id: deliveryId, type: "FunctionCallOutput" } } };
  const transcript = path.join(codexHome, "delegated.jsonl");
  function rollout(messages) {
    fs.writeFileSync(transcript, messages.map(record => JSON.stringify(record)).join("\n"));
    const fd = fs.openSync(transcript, "r");
    try { return readRollout(fd, delegated, workspace, codexHistory); } finally { fs.closeSync(fd); }
  }
  assert.deepEqual(rollout([header, startEvent, typed]), expected);
  assert.deepEqual(rollout([{ ...header, payload: { ...header.payload, thread_source: "user" } }, startEvent, typed]), []);
  const otherOutput = { ...typed, payload: { ...typed.payload, item: { ...typed.payload.item, namespace: "other" } } };
  assert.deepEqual(rollout([header, startEvent, otherOutput, typed]), []);
  console.log("PASS typed opening delivery, original desktop provenance, rollout parity and unrelated tool exclusions");

  updateDelivery({});
  user(normal, 5, "Run that test now.");
  const pass = "Import validation passed for the embedded comma";
  const miss = "the loader did not capture the second label.";
  const pair = pass + ", but " + miss;
  final(normal, 6, [
    "I found no first-turn receipt for a topic reminder.",
    "Earlier parsing passed for the old fixture, but the loader did not save the label.",
    "If parsing passed for the fixture, but the loader did not save the label, we would have to retry.",
    "> " + pair, pair,
  ].join("\n"));
  const runEntries = extractCodexChatMemory(delegated, ordinary());
  const [original, run] = runEntries;
  assert.equal(original.sourceLabel, "Delegated task");
  assert.equal(run.changeContextId, original.id);
  assert.deepEqual(runEntries.slice(2).map(e => [e.kind, e.text, e.relatedDecisionId]), [
    ["worked", pass, run.id], ["did-not-work", miss, run.id],
  ]);
  const laterQuestion = start(delegated, 7);
  user(laterQuestion, 8, "What is a label?");
  final(laterQuestion, 9, pair);
  assert.deepEqual(extractCodexChatMemory(delegated, ordinary()), runEntries,
    "A later, unrelated reply was attached to a previously authorized test");
  console.log("PASS same-turn test results, mixed outcomes and historical, hypothetical, quoted and unrelated report exclusions");

  const attempt = start(delegated, 80);
  const records = [header, { type: "event_msg", payload: { type: "task_started", turn_id: attempt.turnId } }];
  function itemEvent(ordinal, item) {
    records.push({ type: "event_msg", payload: { type: "item_completed", thread_id: delegated, turn_id: attempt.turnId,
      started_at_ms: epoch + ordinal * 1000, item } });
  }
  const ask = "Recall the old parser result, then rerun the Juniper CSV and ledger XML suites.";
  itemEvent(81, { type: "UserMessage", id: user(attempt, 81, ask), content: [{ type: "text", text: ask }] });
  function command(ordinal, line, exitCode) {
    const status = exitCode === 0 ? "completed" : "failed";
    const id = add(attempt, ordinal, { type: "commandExecution", command: '"pwsh" -Command ' + JSON.stringify(line),
      exitCode, status, cwd: workspace, aggregatedOutput: "Sensitive command output must stay out of memory." });
    itemEvent(ordinal, { id, type: "CommandExecution", command: ["pwsh", "-Command", line],
      exit_code: exitCode, status, cwd: workspace });
    return id;
  }
  const executed = command(82, "python -B scripts/test_juniper_csv.py", 0);
  const failed = command(83, "node scripts/test-ledger-xml.cjs", 1);
  command(84, "Write-Output 'node scripts/test-browser-session.cjs'", 1);
  command(85, "node scripts/test-offline-queue.cjs", -1);
  const passedCsv = "The Juniper CSV suite passed.";
  const failedXml = "The ledger XML suite failed.";
  command(86, "python --version scripts/test_browser_session.py", 0);
  command(87, "python -c 'node scripts/test-browser-session.cjs'", 0);
  command(88, "node --version scripts/test-browser-session.cjs", 0);
  command(89, "node -p 1 scripts/test-browser-session.cjs", 0);
  const summary = ["From another chat, the ZIP parser tests passed.", passedCsv, failedXml,
    "The browser session tests failed.", "The offline queue tests failed.", "The suite exited with code 1.",
    "The command exited with code 0.", "The suite exited with code 2."].join(" ");
  const reportId = final(attempt, 90, summary);
  itemEvent(90, { id: reportId, type: "AgentMessage", phase: "final_answer", content: [{ type: "Text", text: summary }] });
  records.push({ type: "event_msg", payload: { type: "task_complete", turn_id: attempt.turnId, last_agent_message: summary } });
  const persisted = ordinary().filter(m => m.turnId === attempt.turnId);
  assert.deepEqual(rollout(records), persisted);
  assert.deepEqual(persisted[1].checkRuns.map(run => run.id), [executed, failed]);
  const observed = extractCodexChatMemory(delegated, persisted);
  assert.deepEqual(observed.map(entry => [entry.text, entry.outcomeRunId]), [
    [passedCsv, executed], [failedXml, failed], ["The browser session tests failed.", undefined],
    ["The offline queue tests failed.", undefined],
    ["The suite exited with code 1.", failed], ["The command exited with code 0.", executed],
  ]);
  assert(!JSON.stringify(observed).includes("Sensitive command output"));
  const recap = "Using only the project memory, tell me about the previous tests. This is a read-only recall check.";
  assert.deepEqual(extractCodexChatMemory(delegated, [{ ...persisted[0], text: recap }, persisted[1]]), []);
  const { workspaceCheck } = codexHistory;
  assert.deepEqual(workspaceCheck(workspace, workspace, executed, "python scripts/test_juniper_csv.py", "completed", 0),
    persisted[1].checkRuns[0]);
  const ambiguous = { ...persisted[1], text: "The suite exited with code 1.",
    checkRuns: [...persisted[1].checkRuns, { ...persisted[1].checkRuns[1], id: randomUUID() }] };
  assert.deepEqual(extractCodexChatMemory(delegated, [persisted[0], ambiguous]), []);
  console.log("PASS SQLite and rollout agree on executed passes and failures, shell-launch errors, lookalike commands and mixed historical reports");
}

module.exports = { createTables };

function testCountedWorker(home, state, history) {
  const owner = randomUUID(), worker = randomUUID(), parentTurn = randomUUID(), turn = randomUUID();
  const workspace = path.join(home, "workspace");
  const directory = path.join(home, "sessions", "2026", "11", "26");
  fs.mkdirSync(directory, { recursive: true });
  const file = id => path.join(directory, "rollout-2026-11-26T10-00-00-" + id + ".jsonl");
  const source = { subagent: { thread_spawn: { parent_thread_id: owner, agent_path: "/root/test" } } };
  state.exec("ALTER TABLE threads ADD COLUMN rollout_path TEXT; CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT);");
  const thread = state.prepare("INSERT INTO threads (id,cwd,history_mode,rollout_path,source,thread_source,agent_path) VALUES (?,?,'paginated',?,?,?,?)");
  thread.run(owner, workspace, file(owner), "vscode", "user", null);
  thread.run(worker, workspace, file(worker), JSON.stringify(source), "subagent", "/root/test");
  state.prepare("INSERT INTO thread_spawn_edges VALUES (?,?)").run(owner, worker);
  history.exec("ALTER TABLE thread_turns ADD COLUMN root_turn_id TEXT; ALTER TABLE thread_turns ADD COLUMN rollout_byte_offset INTEGER;");
  const addTurn = history.prepare("INSERT INTO thread_turns VALUES (?,?,1,?,'completed',?,?)");
  const addItem = history.prepare("INSERT INTO thread_items VALUES (?,?,?,?,?,?,?,?)");
  const report = randomUUID(), exec = "exec-" + randomUUID();
  const at = Date.UTC(2026, 10, 26, 17, 7);
  const dir = path.join(workspace, "backend");
  fs.mkdirSync(dir);
  const header = { type: "session_meta", payload: { id: worker, session_id: owner, cwd: workspace, source } };
  const start = { type: "event_msg", payload: { type: "task_started", turn_id: turn, root_turn_id: parentTurn } };
  const item = { type: "CommandExecution", id: exec, cwd: require("node:url").pathToFileURL(dir).href,
    command: ["node", "scripts/test-sitemap.cjs"], status: "completed", exit_code: 0, aggregated_output: "All 31 assertions passed." };
  const done = { type: "event_msg", payload: { type: "item_completed", thread_id: worker, turn_id: turn, completed_at_ms: at, item } };
  const write = () => fs.writeFileSync(file(worker), [header, start, done].map(row => JSON.stringify(row)).join("\n"));
  write();
  addTurn.run(owner, parentTurn, report, parentTurn, 0);
  addTurn.run(worker, turn, null, parentTurn, Buffer.byteLength(JSON.stringify(header)) + 1);
  addItem.run(owner, parentTurn, report, 5, at + 1000, "agentMessage",
    JSON.stringify({ id: report, type: "agentMessage", phase: "final_answer", text: "The sitemap test passed all 31 assertions." }), 5);
  addItem.run(worker, turn, exec, 2, at, "commandExecution",
    JSON.stringify({ id: exec, type: "commandExecution", status: "completed", exitCode: 0, aggregatedOutput: item.aggregated_output }), 2);
  const capture = () => readCodexHistory(home, owner, workspace)[0];
  const result = capture(), counted = result.countedRuns;
  assert.equal(result.turnId, parentTurn);
  assert.deepEqual(counted, [{ executionId: exec, threadId: worker, turnId: turn, check: "backend/scripts/test-sitemap.cjs",
    passedAssertions: 31, at: new Date(at).toISOString() }]);
  // Indexed and raw turns, child identity, and command cwd must all agree before the parent can claim the count.
  start.payload.root_turn_id = randomUUID(); write();
  assert.equal(capture().countedRuns, undefined);
  start.payload.root_turn_id = parentTurn;
  done.payload.thread_id = owner; write();
  assert.equal(capture().countedRuns, undefined);
  done.payload.thread_id = worker; item.cwd = home; write();
  assert.equal(capture().countedRuns, undefined);
  item.cwd = dir; write();
  state.prepare("DELETE FROM thread_spawn_edges WHERE child_thread_id=?").run(worker);
  assert.equal(capture().countedRuns, undefined);
  const { mergeSessionMessages } = require("./codexforge-brain-session-end.cjs");
  assert.equal(mergeSessionMessages([result], [result]), null);
  assert.deepEqual(mergeSessionMessages([{ ...result, countedRuns: undefined }], [result]), [result]);
  assert.equal(mergeSessionMessages([{ ...result, text: "A different report.", countedRuns: undefined }], [result]), null);
  console.log("PASS counted commands join only the owning turn across a verified spawn, with subdirectory identity and SessionEnd fallback");
}

module.exports = { createTables };

if (require.main === module) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "codexforge-chat-memory-"));
  let state;
  let history;
  try {
    state = new DatabaseSync(path.join(temp, "state_5.sqlite"));
    history = new DatabaseSync(path.join(temp, "thread_history_1.sqlite"));
    test(temp, state, history);
    testCountedWorker(temp, state, history);
  } finally {
    history?.close();
    state?.close();
    assert.equal(path.dirname(temp), path.resolve(os.tmpdir()));
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
