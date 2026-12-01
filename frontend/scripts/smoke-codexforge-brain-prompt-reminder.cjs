"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "codexforge-prompt-reminder-"));
const workspace = path.join(temp, "workspace");
const home = path.join(temp, "home");
const scripts = path.join(workspace, "scripts");
const sessions = path.join(home, "sessions", "2026", "11", "28");
const binary = "build/Release/codexforge_creator_filesystem.node";
const topic = "Resume building the nightly invoice export pipeline.";
const worked = "The nightly invoice export passed with atomic renames.";
const failed = "The nightly invoice export failed on partial ledger writes.";

function event(cwd, source = "vscode") {
  const id = randomUUID();
  const file = path.join(sessions, "rollout-2026-11-28T08-00-00-" + id + ".jsonl");
  const payload = { id, timestamp: new Date().toISOString(), cwd, source, history_mode: "paginated" };
  fs.writeFileSync(file, JSON.stringify({ type: "session_meta", payload }) + "\n");
  return { hook_event_name: "UserPromptSubmit", prompt: topic, session_id: id,
    cwd, turn_id: randomUUID(), transcript_path: file };
}

function fixtureEnvironment() {
  const env = { ...process.env, CODEX_HOME: home, NODE_ENV: "production" };
  for (const key of Object.keys(env)) if (/^CODEXFORGE_(?:CREATOR|JARVIS_CHAT)_DETERMINISTIC_TEST_/u.test(key)) delete env[key];
  return env;
}

function submit(input, delegatedId, nodeArgs = []) {
  const env = fixtureEnvironment();
  const args = [...nodeArgs, path.join(scripts, "codexforge-brain-prompt.cjs")];
  if (delegatedId) {
    args.push("--delegated");
    env.CODEX_THREAD_ID = delegatedId;
  }
  const run = spawnSync(process.execPath, args,
    { cwd: workspace, env, windowsHide: true, encoding: "utf8", input, timeout: delegatedId ? 15_000 : 5_000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

function createThreadCatalog(db) {
  db.exec("CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, cwd TEXT, history_mode TEXT, source TEXT, thread_source TEXT, " +
    "agent_path TEXT, rollout_path TEXT, archived INTEGER, created_at_ms INTEGER, created_at INTEGER)");
}

function startChat(db, task, threadSource = "agent_created_thread", sourceThreadId = randomUUID()) {
  const chat = event(workspace);
  db.prepare("INSERT INTO threads VALUES (?, ?, 'paginated', 'vscode', ?, NULL, ?, 0, ?, NULL)")
    .run(chat.session_id, workspace, threadSource, chat.transcript_path, Date.now());
  const records = [
    { type: "event_msg", payload: { type: "task_started", turn_id: chat.turn_id } },
    { type: "response_item", payload: { type: "message", role: "user",
      content: [{ type: "input_text", text: "# AGENTS.md instructions for " + task }] } },
  ];
  fs.appendFileSync(chat.transcript_path, records.map(record => JSON.stringify(record) + "\n").join(""));
  const output = "<codex_delegation>\n  <source_thread_id>" + sourceThreadId + "</source_thread_id>\n  <input>" +
    task + "</input>\n</codex_delegation>";
  const item = { type: "function_call_output", namespace: "codex_app", name: "create_thread",
    internal_chat_message_metadata_passthrough: { turn_id: chat.turn_id }, output };
  return { ...chat, output, rolloutOpening: JSON.stringify({ type: "response_item", payload: item }) + "\n" };
}

function publishProjectedOpening(history, chat) {
  const item = { id: randomUUID(), type: "functionCallOutput", namespace: "codex_app", name: "create_thread", output: chat.output };
  history.prepare("INSERT INTO thread_turns VALUES (?, ?, 1, 'inProgress', NULL)").run(chat.session_id, chat.turn_id);
  history.prepare("INSERT INTO thread_items VALUES (?, ?, ?, 2, ?, ?, ?, 2)")
    .run(chat.session_id, chat.turn_id, item.id, Date.now(), item.type, JSON.stringify(item));
}

function checkDelegatedNativeContention() {
  const decision = "Use a checksum for the Cedar archive.";
  fs.appendFileSync(path.join(workspace, "docs/development/project-memory.md"), [
    "", "## 2026-11-28 — Cedar archive", "Decision: " + decision,
    "Worked: The Cedar archive checksum detected a truncated record.", "",
  ].join("\n"));
  const db = new DatabaseSync(path.join(home, "state_5.sqlite"));
  try {
    createThreadCatalog(db);
    const chat = startChat(db, "What worked for the Cedar archive checksum?");
    fs.appendFileSync(chat.transcript_path, chat.rolloutOpening);
    const probe = path.join(scripts, "one-busy-native-read.cjs");
    const injected = path.join(scripts, "native-busy-observed");
    fs.writeFileSync(probe, [
      'require("./codexforge-brain-runtime.cjs");',
      'const fs = require("node:fs");',
      'const native = require("@/lib/codexforge/creator/creator-native-filesystem.server");',
      'const open = native.openCreatorNativeRoot;',
      'native.openCreatorNativeRoot = (segments, mode) => {',
      '  if (segments.join("/") === ".codexforge/brain/retained-chats") {',
      '    native.openCreatorNativeRoot = open;',
      '    fs.writeFileSync(' + JSON.stringify(injected) + ', "busy");',
      // Simulate the slow source scan exceeding the initial publication deadline.
      '    const now = Date.now;',
      '    Date.now = () => now() + 16_000;',
      '    throw Object.assign(new Error("Native archive is briefly busy."), { code: "busy" });',
      '  }',
      '  return open(segments, mode);',
      '};',
    ].join("\n"));
    const reply = submit("", chat.session_id, ["--require", probe]);
    assert.equal(fs.readFileSync(injected, "utf8"), "busy");
    assert.equal(reply.source, "Delegated chat Brain lookup", "One busy native read lost the opening reminder");
    assert.ok(reply.reminder.includes(decision));
    const receipts = path.join(workspace, ".codexforge", "brain", "reminders", chat.session_id);
    const [receipt] = fs.readdirSync(receipts);
    assert.equal(fs.readFileSync(path.join(receipts, receipt), "utf8"), chat.turn_id);
  } finally { db.close(); }
  console.log("PASS first delegated message recovers from a transient native archive read failure");
}

function checkDelegation(task, expected) {
  const result = { source: "Delegated chat Brain lookup", reminder: expected };
  const db = new DatabaseSync(path.join(home, "state_5.sqlite"));
  const history = new DatabaseSync(path.join(home, "thread_history_1.sqlite"));
  try {
    createThreadCatalog(db);
    history.exec("CREATE TABLE thread_turns (thread_id TEXT, turn_id TEXT, rollout_ordinal INTEGER, status TEXT, final_agent_item_id TEXT);" +
      "CREATE TABLE thread_items (thread_id TEXT, turn_id TEXT, item_id TEXT, rollout_ordinal INTEGER, " +
      "created_at_ms INTEGER, item_type TEXT, item_json TEXT, updated_at_ordinal INTEGER)");

    const projected = startChat(db, task);
    publishProjectedOpening(history, projected);
    assert.deepEqual(submit("", projected.session_id), result, "The first lookup missed the projected opening before rollout publication");

    const startupOnly = startChat(db, task);
    fs.appendFileSync(startupOnly.transcript_path, JSON.stringify({ type: "event_msg",
      payload: { type: "task_complete", turn_id: startupOnly.turn_id } }) + "\n");
    assert.deepEqual(submit("", startupOnly.session_id), {}, "Startup notes alone generated a delegated reminder");
    const ordinary = startChat(db, task, "user");
    publishProjectedOpening(history, ordinary);
    fs.appendFileSync(ordinary.transcript_path, ordinary.rolloutOpening);
    assert.deepEqual(submit("", ordinary.session_id), {}, "An ordinary chat was mistaken for a delegation");

    // Observe the actual argument passed to ranking without substituting its result.
    const parent = startChat(db, task, "user");
    const child = startChat(db, task, "agent_created_thread", parent.session_id);
    fs.appendFileSync(child.transcript_path, child.rolloutOpening);
    function verifyParent(expectedParent) {
      const probe = path.join(scripts, "check-parent.cjs");
      const observed = path.join(scripts, "observed-parent-" + randomUUID());
      fs.writeFileSync(probe, [
        'require("./codexforge-brain-runtime.cjs");',
        'const matcher = require("@/lib/codexforge/brain/learning/similar-work");',
        'const rank = matcher.findSimilarWork;',
        'matcher.findSimilarWork = (...args) => {',
        '  require("node:fs").writeFileSync(' + JSON.stringify(observed) + ', String(args[3]));',
        '  return rank(...args);',
        '};',
      ].join("\n"));
      const delivered = submit("", child.session_id, ["--require", probe]);
      assert.equal(fs.readFileSync(observed, "utf8"), String(expectedParent));
      assert.deepEqual(delivered, result);
    }
    verifyParent(parent.session_id);
    db.prepare("UPDATE threads SET cwd=? WHERE id=?").run(temp, parent.session_id);
    verifyParent(undefined);

    function assertNoDelivery(chat) {
      assert.deepEqual(submit("", chat.session_id), {});
      assert(!fs.existsSync(path.join(workspace, ".codexforge", "brain", "reminders", chat.session_id)));
    }
    const foreign = startChat(db, "In the chat that opened this one, what worked in the nightly invoice export?",
      "agent_created_thread", parent.session_id);
    fs.appendFileSync(foreign.transcript_path, foreign.rolloutOpening);
    assertNoDelivery(foreign);
    const conflict = startChat(db, task);
    fs.appendFileSync(conflict.transcript_path, conflict.rolloutOpening);
    publishProjectedOpening(history, { ...conflict, output: conflict.output.replace(/<source_thread_id>[^<]+/u, "<source_thread_id>" + randomUUID()) });
    assertNoDelivery(conflict);
    const closed = startChat(db, task);
    publishProjectedOpening(history, closed);
    fs.appendFileSync(closed.transcript_path, closed.rolloutOpening + JSON.stringify({ type: "event_msg",
      payload: { type: "task_complete", turn_id: closed.turn_id } }) + "\n");
    assertNoDelivery(closed);
    const indexedClosed = startChat(db, task);
    fs.appendFileSync(indexedClosed.transcript_path, indexedClosed.rolloutOpening);
    publishProjectedOpening(history, indexedClosed);
    history.prepare("UPDATE thread_turns SET status='completed' WHERE thread_id=?").run(indexedClosed.session_id);
    assertNoDelivery(indexedClosed);
    const later = startChat(db, task);
    fs.appendFileSync(later.transcript_path, later.rolloutOpening + JSON.stringify({ type: "event_msg",
      payload: { type: "task_started", turn_id: randomUUID() } }) + "\n");
    assertNoDelivery(later);

    // Let the first read reach the end of the rollout before Desktop publishes the task.
    const delayed = startChat(db, task);
    const pending = path.join(scripts, "publish-opening.cjs");
    fs.writeFileSync(pending, [
      'const rollout = require("./codexforge-brain-rollout.cjs");',
      'const read = rollout.openingDelegation;',
      'let published = false;',
      'rollout.openingDelegation = (...args) => {',
      '  const opening = read(...args);',
      '  if (!published && !opening) {',
      '    published = true;',
      '    require("node:fs").appendFileSync(' + JSON.stringify(delayed.transcript_path) + ', ' + JSON.stringify(delayed.rolloutOpening) + ');',
      '  }',
      '  return opening;',
      '};',
    ].join("\n"));
    assert.deepEqual(submit("", delayed.session_id, ["--require", pending]), result, "The first lookup missed a delayed rollout opening");
    // A delegated lookup can wait for a refresh that outlasts the prompt hook's lock budget.
    const refreshing = startChat(db, task);
    fs.appendFileSync(refreshing.transcript_path, refreshing.rolloutOpening);
    const refresh = path.join(scripts, "delegated-refresh.cjs");
    fs.writeFileSync(refresh, [
      'require("./codexforge-brain-runtime.cjs");',
      'require("@/lib/codexforge/brain/learning/project-learning.server");',
      'const writer = new (require("node:sqlite").DatabaseSync)(".codexforge/brain/startup-writer.sqlite");',
      'writer.exec("BEGIN IMMEDIATE");',
      'setTimeout(() => writer.close(), 2_500);',
    ].join("\n"));
    assert.deepEqual(submit("", refreshing.session_id, ["--require", refresh]), result);
    assert.deepEqual(submit(JSON.stringify({ ...refreshing, prompt: task, turn_id: randomUUID() })), {}, "A later hook repeated the delegated lookup");
  } finally {
    history.close();
    db.close();
  }
  console.log("PASS first-call projected and delayed rollout reminders, source attribution, shared delivery receipts and chat isolation");
}

function prepareWorkspace() {
  for (const folder of [scripts, sessions, path.join(workspace, "src"), path.join(workspace, "nested/.git"),
    path.join(workspace, "docs/development"), path.dirname(path.join(workspace, binary))]) {
    fs.mkdirSync(folder, { recursive: true });
  }
  fs.copyFileSync(path.join(__dirname, "..", binary), path.join(workspace, binary));
  for (const name of ["codexforge-brain-prompt.cjs", "codexforge-brain-project-chats.cjs", "codexforge-brain-rollout.cjs"]) {
    fs.copyFileSync(path.join(__dirname, name), path.join(scripts, name));
  }
  fs.writeFileSync(path.join(scripts, "codexforge-brain-runtime.cjs"),
    "module.exports = require(" + JSON.stringify(path.join(__dirname, "codexforge-brain-runtime.cjs")) + ");");
}

function check() {
  fs.writeFileSync(path.join(workspace, "docs/development/project-memory.md"), [
    "## 2026-11-27 — Invoice export", "", "Decision: Use atomic renames for the nightly invoice export.",
    "Worked: " + worked, "Did not work: " + failed,
  ].join("\n"));
  assert.deepEqual(submit("bad JSON"), {});
  const first = event(path.join(workspace, "src"));
  const run = e => submit(JSON.stringify(e));
  assert.deepEqual(run({ ...first, prompt: "Hello" }), {});
  assert.deepEqual(run({ ...first, prompt: "Draw a landscape of a mountain." }), {});
  const output = run(first);
  assert.equal(output.hookSpecificOutput?.hookEventName, "UserPromptSubmit", "No first-turn project reminder");
  const body = output.hookSpecificOutput.additionalContext;
  assert(body.includes(worked) && body.includes(failed));
  assert(output.systemMessage.includes(worked) && output.systemMessage.includes(failed));
  assert.deepEqual(run(first), output, "A retry of the same turn lost its context");
  assert.deepEqual(run({ ...first, turn_id: randomUUID() }), {}, "The same chat repeated the reminder");
  assert.equal(run(event(workspace)).hookSpecificOutput.additionalContext, body, "A new chat lost the reminder");
  const mixed = checkMixedTopics();
  checkWriterContention(mixed);
  assert.deepEqual(run(event(path.join(workspace, "nested"))), {});
  assert.deepEqual(run(event(workspace, '{"subagent":"review"}')), {});
  assert.deepEqual(run({ ...first, session_id: randomUUID() }), {});
  const receipts = path.join(workspace, ".codexforge", "brain", "reminders", first.session_id);
  const files = fs.readdirSync(receipts);
  assert.equal(files.length, 1);
  assert.match(files[0], /^[a-f0-9]{64}$/u);
  assert.equal(fs.readFileSync(path.join(receipts, files[0]), "utf8"), first.turn_id);
  checkDelegation(mixed.question, mixed.output.systemMessage);
  checkDelegatedNativeContention();
  const histories = checkRepeatedReportRecall();
  checkFixtureAndPageRepairs(histories);
  console.log("PASS offline first prompt, unrelated prompts, busy-storage recovery, same-turn retry, per-chat deduplication and workspace isolation");
}

function checkWriterContention(mixed) {
  const run = e => submit(JSON.stringify(e));
  const retry = { ...event(workspace), prompt: "Resume work on the parcel sorting labels." };
  const sourceId = randomUUID();
  const archive = path.join(workspace, ".codexforge", "brain", "retained-chats", sourceId, "pages-0");
  const old = { id: "codex-chat:" + sourceId + ":user:choice:0", sourceId, sourceType: "codex-chat",
    sourceLabel: "User message", kind: "decision", text: "Use willow labels for parcel sorting.",
    at: "2026-11-27T10:00:00.000Z", relatedDecisionId: null };
  const next = { ...old, id: "codex-chat:" + sourceId + ":user:revision:0", changeContextId: old.id,
    at: "2026-11-27T11:00:00.000Z", text: "Use maple labels instead of willow labels for parcel sorting." };
  const pass = { ...old, id: "codex-chat:" + sourceId + ":assistant:result:0", sourceLabel: "Assistant report",
    at: "2026-11-27T12:00:00.000Z", kind: "worked", relatedDecisionId: next.id, text: "The maple labels passed the parcel sorting test." };
  const writer = new DatabaseSync(path.join(workspace, ".codexforge", "brain", "startup-writer.sqlite"));
  try {
    writer.exec("BEGIN IMMEDIATE");
    assert.deepEqual(run({ ...event(workspace), prompt: mixed.question }), mixed.output, "A writer blocked committed reminder evidence");
    fs.mkdirSync(archive, { recursive: true });
    fs.writeFileSync(path.join(archive, "1.json"), JSON.stringify({ version: 1, threadId: sourceId, page: 1, entries: [old, next, pass] }));
    // Keep the writer locked while both opening paths read an unrelated, committed decision.
    const firstBusy = { ...event(workspace), prompt: mixed.question };
    const receipts = path.join(workspace, ".codexforge", "brain", "reminders", firstBusy.session_id);
    assert(!fs.existsSync(receipts));
    assert.deepEqual(run(firstBusy), mixed.output, "An unrelated pending revision hid Juniper or Brain on the first normal prompt");
    assert.deepEqual(run(firstBusy), mixed.output, "Retrying that first turn lost its reminders under contention");
    const delivered = fs.readdirSync(receipts);
    assert.equal(delivered.length, 2);
    for (const file of delivered) assert.equal(fs.readFileSync(path.join(receipts, file), "utf8"), firstBusy.turn_id);
    const catalog = new DatabaseSync(path.join(home, "state_5.sqlite"));
    try {
      createThreadCatalog(catalog);
      const delegated = startChat(catalog, mixed.question);
      fs.appendFileSync(delegated.transcript_path, delegated.rolloutOpening);
      assert.deepEqual(submit("", delegated.session_id),
        { source: "Delegated chat Brain lookup", reminder: mixed.output.systemMessage },
        "An unrelated pending revision hid committed evidence from the delegated opening");
    } finally { catalog.close(); }
    assert.deepEqual(run(retry), {}, "A pending decision change was used before its link could be committed");
  } finally { writer.close(); }
  console.log("PASS first normal prompt and same-turn retry receive both Juniper and Brain while an unrelated revision waits for the writer");
  const revised = run(retry).hookSpecificOutput?.additionalContext;
  assert(revised?.includes("Use maple labels for parcel sorting.") && revised.includes(pass.text), "Retry lost the new decision or its result");
  const occupied = new DatabaseSync(path.join(workspace, ".codexforge", "brain", "startup-writer.sqlite"));
  try {
    occupied.exec("BEGIN IMMEDIATE");
    assert.equal(run({ ...event(workspace), prompt: retry.prompt }).hookSpecificOutput?.additionalContext, revised,
      "A committed supersession still required the project writer");
  } finally { occupied.close(); }
  checkPublishedFirstPrompt(mixed);
}

function checkPublishedFirstPrompt({ question, output }) {
  const config = path.join(workspace, ".codex", "config.toml");
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, 'project_doc_fallback_filenames = [".codexforge-brain-context.md"]\n');
  const publish = spawnSync(process.execPath, ["-e", [
    'require("./scripts/codexforge-brain-runtime.cjs").usePromptCompiler();',
    'require("@/lib/codexforge/brain/learning/startup-context.server").publishProjectStartupContext()',
    '  .catch(error => { console.error(error); process.exitCode = 1; });',
  ].join("\n")], { cwd: workspace, env: fixtureEnvironment(), windowsHide: true, encoding: "utf8", timeout: 30_000 });
  assert.ifError(publish.error);
  assert.equal(publish.status, 0, publish.stderr);
  const snapshot = path.join(workspace, ".codexforge", "brain", "recall", "published.json.gz");
  assert(fs.statSync(snapshot).size > 0, "Startup publication did not produce a recall snapshot");

  // Prove that a populated snapshot can serve the real CLI without scanning live sources.
  const guard = path.join(scripts, "reject-live-scan.cjs");
  fs.writeFileSync(guard, [
    'const Module = require("node:module");',
    'const load = Module._load;',
    'Module._load = function(request, ...args) {',
    '  if (request.endsWith("/project-learning.server")) throw new Error("Unexpected live memory scan");',
    '  return load.call(this, request, ...args);',
    '};',
  ].join("\n"));
  const writer = new DatabaseSync(path.join(workspace, ".codexforge", "brain", "startup-writer.sqlite"));
  try {
    writer.exec("BEGIN IMMEDIATE");
    const first = { ...event(workspace), prompt: question };
    const delivered = submit(JSON.stringify(first), undefined, ["--require", guard]);
    assert.equal(delivered.hookSpecificOutput?.hookEventName, "UserPromptSubmit");
    assert.equal(delivered.systemMessage, output.systemMessage);
    assert.match(delivered.hookSpecificOutput.additionalContext, /completed publication at \d{4}-\d\d-\d\dT/u);
    assert.ok(delivered.hookSpecificOutput.additionalContext.includes(output.systemMessage));
    const notes = path.join(workspace, "docs", "development", "project-memory.md");
    const previous = fs.readFileSync(notes, "utf8");
    const record = "The quoted fruit label stayed intact and a trailing comma gave an empty last field.";
    const updated = "The Juniper CSV parser preserved the quoted fruit label and the empty last field on the new row.";
    assert(previous.includes(record));
    fs.writeFileSync(notes, previous.replace(record, updated));
    const changed = submit(JSON.stringify({ ...event(workspace), prompt: question }));
    assert.ok(changed.systemMessage?.includes(updated), "The partial snapshot masked the newly committed CSV result");
    assert.ok(changed.systemMessage.includes("All five relevant regression suites passed."));
    assert(!changed.systemMessage.includes(record), "The hook cited the replaced CSV result");
    // The parcel decision is still available from a separate, unchanged retained chat.
    const twoSources = "For the Juniper recall fixture and the parcel sorting labels, what are both current decisions and what worked or failed for each?";
    const bothSources = submit(JSON.stringify({ ...event(workspace), prompt: twoSources }));
    assert.ok(bothSources.systemMessage?.includes(updated), "A surviving topic displaced a newly committed result");
    assert.ok(bothSources.systemMessage.includes("The maple labels passed the parcel sorting test."));
    // Simulate a synchronous source scan that cannot return within the normal hook deadline.
    const slowReader = path.join(scripts, "slow-partial-scan.cjs");
    const started = path.join(scripts, "partial-scan-started");
    fs.writeFileSync(slowReader, [
      'if (!require("node:worker_threads").isMainThread) {',
      '  require("node:fs").writeFileSync(' + JSON.stringify(started) + ', "started");',
      '  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8_000);',
      '}',
    ].join("\n"));
    const delayed = submit(JSON.stringify({ ...event(workspace), prompt: twoSources }), undefined, ["--require", slowReader]);
    assert(fs.existsSync(started), "The partial refresh did not start");
    assert.ok(delayed.systemMessage?.includes("The maple labels passed the parcel sorting test."));
    assert(!delayed.systemMessage.includes(record) && !delayed.systemMessage.includes(updated));
    assert.match(delayed.hookSpecificOutput.additionalContext, /completed publication at/u);
    fs.writeFileSync(notes, previous);
    fs.writeFileSync(snapshot, Buffer.from([0x1f, 0x8b]));
    const fromLive = submit(JSON.stringify({ ...event(workspace), prompt: question }));
    assert.deepEqual(fromLive, output, "A truncated publication blocked the committed-source fallback");
    fs.unlinkSync(snapshot);
    assert.deepEqual(submit(JSON.stringify({ ...event(workspace), prompt: question })), output,
      "A missing publication blocked the committed-source fallback");
  } finally {
    writer.close();
    fs.unlinkSync(config);
  }
  console.log("PASS normal first-message hook returns both published topic reminders without loading the live source reader");
}

function seedReportHistory() {
  const originalChat = randomUUID();
  const reportingChat = randomUUID();
  const runId = "exec-" + randomUUID();
  const text = "The Juniper CSV test passed.";
  function saveReport(sourceId, page, minute, report, outcomeRunId) {
    const directory = path.join(workspace, ".codexforge", "brain", "retained-chats", sourceId, "pages-0");
    fs.mkdirSync(directory, { recursive: true });
    const entry = {
      id: "codex-chat:" + sourceId + ":assistant:" + randomUUID() + ":0", kind: "worked", text: report,
      at: "2026-11-28T17:" + minute + ":00.000Z", sourceId, sourceType: "codex-chat", sourceLabel: "Assistant report",
      relatedDecisionId: null, ...(outcomeRunId ? { outcomeRunId } : {}),
    };
    fs.writeFileSync(path.join(directory, page + ".json"), JSON.stringify({ version: 1, threadId: sourceId, page, entries: [entry] }));
  }
  const otherRun = "exec-" + randomUUID();
  const otherReport = "The Birch XML test passed.";
  saveReport(originalChat, 1, "05", text);
  saveReport(reportingChat, 1, "20", text);
  saveReport(originalChat, 2, "06", otherReport);
  saveReport(reportingChat, 2, "21", otherReport, otherRun);
  return { text, runId, otherRun, addRerun: () => saveReport(reportingChat, 3, "22", text, runId) };
}

function checkRepeatedReportRecall() {
  const { text, runId, otherRun, addRerun } = seedReportHistory();
  const question = "What does the Brain remember about the repeated Juniper CSV test report and the separately executed rerun? " +
    "Using the project's normal opening recall, tell me how many new results each turn contributed and what evidence identifies the execution. " +
    "If the opening reminder alone is insufficient, say so and check the Brain's saved project memory and source references. " +
    "Give the observed counts and distinguish what you recalled from what you verified by lookup. Please keep this read-only and do not rerun tests or create another chat.";
  const recapOnly = submit(JSON.stringify({ ...event(workspace), prompt: question })).systemMessage ?? "";
  assert.doesNotMatch(recapOnly, /Executed rerun added 1 new result/iu, "A recap was counted as an execution");
  assert(!recapOnly.includes(otherRun), "An unrelated execution was presented as Juniper evidence");

  addRerun();
  const shortOpening = submit(JSON.stringify({ ...event(workspace), prompt: "What does the Brain remember about Juniper?" }));
  const openingContext = shortOpening.hookSpecificOutput?.additionalContext ?? "";
  assert.match(openingContext, /Repeated report added 0 new results/iu);
  assert.match(openingContext, /Executed rerun added 1 new result/iu);
  assert(openingContext.includes(runId) && !openingContext.includes(otherRun), "The opening hook lost the topic's execution evidence");
  // A no-tools opening only sees the published startup file. Exercise its saved-history read too.
  fs.mkdirSync(path.join(workspace, ".codex"), { recursive: true });
  fs.writeFileSync(path.join(workspace, ".codex", "config.toml"), 'project_doc_fallback_filenames = [".codexforge-brain-context.md"]\n');
  const publish = spawnSync(process.execPath, ["--require", path.join(scripts, "codexforge-brain-runtime.cjs"), "-e",
    'require("@/lib/codexforge/brain/learning/startup-context.server").publishProjectStartupContext()'],
    { cwd: workspace, env: { ...process.env, CODEX_HOME: home, NODE_ENV: "production" }, windowsHide: true, encoding: "utf8" });
  assert.ifError(publish.error);
  assert.equal(publish.status, 0, publish.stderr);
  const startup = fs.readFileSync(path.join(workspace, ".codexforge-brain-context.md"), "utf8");
  assert.match(startup, /Repeated report added 0 new results/iu);
  assert.match(startup, /Executed rerun added 1 new result/iu);
  assert(startup.includes(runId), "The published startup file lost the execution ID");
  const withoutRecap = submit(JSON.stringify({ ...event(workspace), prompt: question.replace("Juniper CSV", "Birch XML") })).systemMessage ?? "";
  assert.doesNotMatch(withoutRecap, /Repeated report added 0 new results/iu, "Invented a repeated report from an original and rerun alone");
  const db = new DatabaseSync(path.join(home, "state_5.sqlite"));
  try {
    const fresh = startChat(db, question);
    fs.appendFileSync(fresh.transcript_path, fresh.rolloutOpening);
    const result = submit("", fresh.session_id);
    assert.equal(result.source, "Delegated chat Brain lookup");
    assert.match(result.reminder, /Repeated report added 0 new results/iu);
    assert.match(result.reminder, /Executed rerun added 1 new result/iu);
    assert(result.reminder.includes(runId), "Lost the separately executed rerun’s source ID");
    assert(!result.reminder.includes(otherRun), "Mixed two tests’ execution evidence");
    assert(result.reminder.includes(text), "Lost the source report");
  } finally { db.close(); }
  console.log("PASS first delegated reminder counts the repeated report and identifies the separately executed rerun");
  return { juniperRunId: runId, birchRunId: otherRun };
}

function checkMixedTopics() {
  const csv = "Use CSV for the Juniper recall fixture.";
  const csvPass = "The quoted fruit label stayed intact and a trailing comma gave an empty last field.";
  const csvFail = "The Brain link check for the CSV results failed.";
  const validation = "Validate how the Brain learns from decisions on the existing page in the original chat, then open a new chat to verify recall.";
  const validationPass = "All five relevant regression suites passed.";
  const validationFail = "The Brain graph-loading and Decision Log styling checks flagged problems.";
  // This standalone fixture observation used to consume the second reminder slot.
  fs.appendFileSync(path.join(workspace, "docs/development/project-memory.md"), [
    "", "## 2026-11-27 — Juniper", "Decision: " + csv, "Worked: " + csvPass, "Did not work: " + csvFail,
    "", "## 2026-11-27 — Standalone report", "Worked: The Juniper recall fixture parser passed the trailing comma check.",
    "", "## 2026-11-27 — Brain validation", "Decision: " + validation,
    "Worked: " + validationPass, "Did not work: " + validationFail, "",
  ].join("\n"));
  const question = "For the Juniper recall fixture and the Brain decision-learning page, what are the current decisions and what worked and failed for each? " +
    "Use the project’s normal opening reminder for this read-only recall check. Identify its source, distinguish current results from earlier versions and related checks, " +
    "and mention anything missing. Leave the files, tests and other chats alone.";
  const output = submit(JSON.stringify({ ...event(workspace), prompt: question }));
  const reminder = output.systemMessage;
  assert.ok(reminder, "No mixed-topic first-turn reminder");
  assert.ok(output.hookSpecificOutput.additionalContext.includes(reminder));
  const blocks = reminder.split("\n\n");
  for (const [decision, success, failure] of [[csv, csvPass, csvFail], [validation, validationPass, validationFail]]) {
    const block = blocks.find(text => text.includes(JSON.stringify(decision)));
    assert.ok(block, decision);
    assert.ok(block.includes(JSON.stringify(success)) && block.includes(JSON.stringify(failure)), block);
  }
  const followUp = event(workspace);
  const fixtureOnly = submit(JSON.stringify({ ...followUp, prompt: "Resume work on the Juniper recall fixture." }));
  assert.ok(fixtureOnly.systemMessage?.includes(csv) && !fixtureOnly.systemMessage.includes(validation));
  const comparison = "What are the current decisions for Juniper and the Brain page, what worked or failed for each, " +
    "and which parser results belong to CSV and JSONL?";
  for (let turn = 0; turn < 2; turn++) {
    const reply = submit(JSON.stringify({ ...followUp, turn_id: randomUUID(), prompt: comparison }));
    for (const text of [csv, csvPass, csvFail, validation, validationPass, validationFail]) {
      assert.ok(reply.hookSpecificOutput?.additionalContext.includes(text), "Explicit comparison lost: " + text);
    }
  }
  return { question, output };
}

function checkFixtureAndPageRepairs(histories) {
  require("./codexforge-brain-runtime.cjs");
  const { extractCodexChatMemory } = require("@/lib/codexforge/brain/learning/project-learning");
  function saveChat(messages) {
    const sourceId = randomUUID();
    let turnId = randomUUID();
    const entries = extractCodexChatMemory(sourceId, messages.map(([role, text, minute, passedChecks], i) => {
      if (role === "user") turnId = randomUUID();
      const at = new Date(Date.UTC(2026, 10, 28, 16, minute)).toISOString();
      const countedRuns = passedChecks && [{ threadId: sourceId, turnId, at, executionId: "exec-" + randomUUID(),
        check: "scripts/smoke-codexforge-local-project-decision-log-review.ps1", passedAssertions: 227, passedChecks }];
      return { role, text, id: String(i), turnId, at, countedRuns };
    }));
    const archive = path.join(workspace, ".codexforge", "brain", "retained-chats", sourceId, "pages-0");
    fs.mkdirSync(archive, { recursive: true });
    fs.writeFileSync(path.join(archive, "1.json"), JSON.stringify({ version: 1, threadId: sourceId, page: 1, entries }));
    return entries;
  }
  const csv = "Use CSV for the Juniper recall fixture.";
  const json = "We decided to use JSONL for the Juniper recall fixture.";
  const csvLabel = "The Juniper recall fixture CSV parser passed the quoted fruit label check and preserved the embedded comma.";
  const csvTrailing = "The Juniper recall fixture CSV parser passed the trailing comma check and returned an empty last field.";
  const jsonLabel = "The Juniper recall fixture JSONL parser passed the embedded comma check and preserved the full fruit label.";
  const jsonTrailing = "The Juniper recall fixture JSONL parser failed to read a row with a trailing comma.";
  saveChat([
    ["user", json, 0],
    ["assistant", jsonLabel, 1], ["user", jsonTrailing, 2],
    ["user", "Use CSV instead of JSONL for the Juniper recall fixture.", 3], ["assistant", csvLabel + " " + csvTrailing, 4],
  ]);
  const graphFailure = "Two older checks still flag the Brain graph-loading effect and a Decision Log styling expectation.";
  const styleFailure = "One older Decision Log style check also failed, although its browser tests passed.";
  saveChat([
    ["user", "Can you build the Brain page so it automatically remembers decisions?", 5],
    ["assistant", graphFailure + "\n" + styleFailure, 6],
  ]);
  const graphFix = "The original effect updated React state synchronously on mount. The current checkout already defers the graph read with requestAnimationFrame and cancels it on unmount.";
  const graphRerun = "The original ESLint check and all 20 Brain smoke checks passed.";
  const styleFix = "I fixed the stale check that searched the entire page source for nowrap. It now verifies that the heading can wrap between words while keeping each word intact.";
  const styleRerun = "All 227 assertions passed, and Chrome confirmed the heading fits at 320 and 1280 pixels.";
  saveChat([
    ["user", "Can you fix the Brain graph-loading and Decision Log styling checks and rerun them?", 66],
    ["assistant", ["**Brain graph loading.** " + graphFix + " " + graphRerun,
      "**Decision Log styling.** " + styleFix + " " + styleRerun].join("\n\n"), 67],
  ]);
  const confirmation = "The Decision Log smoke check passed all 227 assertions.";
  const cited = saveChat([["assistant", confirmation, 70]]).find(entry => entry.text === confirmation);
  assert(cited, "The isolated history is missing the cited confirmation");
  // This actual repair shares the delivery instructions in the question. Its
  // subject is the lookup mechanism itself, separate from the two named checks.
  const lookupFix = "I fixed the opening Brain lookup by delivering the normal reminder through the delegated lookup.";
  const lookupPass = "The opening Brain lookup check passed with the same question, word for word, in a new chat.";
  const lookupRows = saveChat([
    ["user", "Can you fix the opening Brain lookup so a new chat gets both the Juniper and Brain page decisions and what worked and failed on the first try, then test the same question in a new chat?", 71],
    ["assistant", "**Opening Brain lookup.** The opening Brain lookup failed to recall the Brain graph-loading and Decision Log styling fixes. " + lookupFix + " " + lookupPass, 72],
  ]);
  const { linkFailureRepairs } = require("@/lib/codexforge/brain/learning/outcome-repair");
  assert(linkFailureRepairs(lookupRows).some(entry => entry.repair), "The competing lookup repair must have a verified rerun");
  const timedRerun = "The first full Decision Log smoke rerun after the fix, at 17:07 UTC, passed all 227 assertions. " +
    "Three of those checked that the heading used the shared headline style, could wrap between words, and kept each word intact.";
  fs.writeFileSync(path.join(workspace, "docs/development/project-memory.md"), [
    "## 2026-11-28 — Decision Log heading smoke rerun",
    "Decision: Fix the Decision Log smoke check by inspecting the shared hero heading's own whiteSpace and overflowWrap settings for normal word wrapping.",
    "Did not work: The old Decision Log check searched all page and shared source for nowrap.",
    "Worked: " + timedRerun,
    "Worked report: " + cited.id,
    "", "## 2026-11-28 — Kestrel",
    "Decision: Use CSV for the Kestrel verification fixture.",
    "Worked: The Kestrel parser passed the quoted fruit label check.",
  ].join("\n"));
  const prompt = "What does project memory recall about the Juniper fixture and the Brain page together? Which parser checks passed or failed for the current format and its predecessor, " +
    "and what fixed the Brain graph-loading and Decision Log styling failures? Include the rerun evidence you received. Use the normal opening Brain reminder or delegated lookup " +
    "as called for by the project instructions. Say which details it returned and identify any details available only in the startup notes. Keep the check read-only, without inspecting other files or running tests.";
  const db = new DatabaseSync(path.join(home, "state_5.sqlite"));
  try {
    createThreadCatalog(db);
    const chat = startChat(db, prompt);
    fs.appendFileSync(chat.transcript_path, chat.rolloutOpening);
    const { source, reminder } = submit("", chat.session_id);
    assert.equal(source, "Delegated chat Brain lookup");
    function checkPrimaryEvidence(payload) {
      assert(payload?.length <= 5400, "The combined evidence exceeded the reminder budget");
      const blocks = payload.split("\n\n");
      const hasEvidence = (block, label, statement) =>
        block.split("\n").some(line => line.startsWith(label + " (") && line.includes(statement));
      const fixture = blocks.find(block => hasEvidence(block, "Current decision", csv));
      assert(fixture, "Delegated lookup missed the current fixture decision");
      for (const [label, statement] of [["Earlier decision", json], ["Worked", csvLabel], ["Worked", csvTrailing],
        ["Earlier version only — Worked", jsonLabel], ["Earlier version only — Did not work", jsonTrailing]]) {
        assert(hasEvidence(fixture, label, statement), label + " " + statement);
      }
      for (const [failure, fix, rerun] of [[graphFailure, graphFix, graphRerun], [styleFailure, styleFix, styleRerun]]) {
        assert(blocks.some(block => hasEvidence(block, "Original failure", failure) && hasEvidence(block, "Reported fix", fix) &&
          hasEvidence(block, "Passing rerun", rerun)), "Missing linked repair from delegated lookup: " + fix);
      }
      assert(!payload.includes("Kestrel"));
      assert(!payload.includes(lookupFix) && !payload.includes(lookupPass), "Delivery instructions attracted the lookup mechanism's repair");
    }
    checkPrimaryEvidence(reminder);
    assert(reminder.split("\n").some(line => line.includes("(project notes,") && line.includes(timedRerun)),
      "Delegated lookup missed the 17:07 heading assertions and their project-note source");
    assert.match(reminder, /Repeated report added 0 new results/iu);
    assert.match(reminder, /Executed rerun added 1 new result/iu);
    assert(reminder.includes(histories.juniperRunId) && !reminder.includes(histories.birchRunId), "Mixed or missing execution identity");
    const repeated = submit(JSON.stringify({ ...chat, prompt, turn_id: randomUUID() }));
    assert.equal(repeated.systemMessage, reminder, "A later explicit comparison lost evidence already delivered in this chat");

    // Two complete execution receipts plus the existing repeated-report history exceed
    // the display budget. The four parser facts and both complete repairs must still fit.
    const tests = Array.from({ length: 12 }, (_, i) =>
      "layout assertion " + (i + 1) + " preserves the normal wrapping of the shared heading at the supported narrow viewport");
    const { countedRunText } = require("@/lib/codexforge/brain/learning/counted-run-history");
    let receiptLength = 0;
    for (const minute of [77, 80]) {
      const measured = saveChat([["assistant", confirmation, minute, tests]]);
      const receipt = measured.find(entry => entry.countedRuns)?.countedRuns[0];
      assert.deepEqual(receipt?.passedChecks, tests);
      receiptLength += countedRunText(receipt).length;
    }
    assert(reminder.length + receiptLength > 5400, "The test must exercise the reminder budget");
    saveChat([["assistant", "The chat reports confirm that all 227 Decision Log assertions passed after the fix.", 82]]);
    for (const question of [prompt, "What do you remember about Juniper and the Brain page together, including the previous format and what fixed both failures?"]) {
      const crowded = startChat(db, question);
      fs.appendFileSync(crowded.transcript_path, crowded.rolloutOpening);
      const answer = submit("", crowded.session_id);
      assert.equal(answer.source, "Delegated chat Brain lookup");
      checkPrimaryEvidence(answer.reminder);
    }
  } finally { db.close(); }
  console.log("PASS combined delegated lookup returns both fixture versions and both chat repairs despite competing Decision Log evidence");
}

try {
  prepareWorkspace();
  if (process.argv[2] === "--fixture-and-repairs") {
    const history = seedReportHistory();
    history.addRerun();
    checkFixtureAndPageRepairs({ juniperRunId: history.runId, birchRunId: history.otherRun });
  }
  else if (process.argv[2] === "--delegated-native-busy") checkDelegatedNativeContention();
  else if (process.argv[2] === "--busy-first-message") checkWriterContention(checkMixedTopics());
  else check();
}
finally {
  assert.equal(path.dirname(temp), path.resolve(os.tmpdir()));
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}
