"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

async function exercise() {
  require("./codexforge-brain-runtime.cjs");
  const { extractCodexChatMemory, extractConversationMemory } = require("@/lib/codexforge/brain/learning/project-learning");
  const { isRecallableProjectEvidence } = require("@/lib/codexforge/brain/learning/chat-table-evidence");
  const { mergeRetainedChatMemory, readAllRetainedChatMemory } = require("@/lib/codexforge/brain/learning/retained-chat-memory.server");
  const { readProjectMemoryFeed, readCodexProjectMemoryFeed, readSavedProjectMemory } = require("@/lib/codexforge/brain/learning/project-learning.server");
  const { publishProjectStartupContext, STARTUP_FILE } = require("@/lib/codexforge/brain/learning/startup-context.server");
  const { findSimilarWork } = require("@/lib/codexforge/brain/learning/similar-work");
  const source = randomUUID(), at = "2026-11-20T12:00:00.000Z";
  const row = "| Use SQLite for offline exports | The export tests passed | The export migration failed |";
  const real = "The live SQLite migration tests passed.";
  const retest = "i reloaded the hooks and clicked trust on UserPromptSubmit can you check its active now and test that a new chat reminds us what worked and what failed while keeping this chat open";
  const actualFailure = "Two older checks still flag the Brain graph-loading effect and a Decision Log styling expectation.";
  for (const request of [retest, "Please retest the failed browser checks.", "Retest the failing checks and tell me what passed."]) {
    const text = request + "\n" + real;
    const captured = extractCodexChatMemory(source, [{ id: "operator", turnId: "1", at, role: "user", text }]);
    assert.deepEqual(captured.map(e => [e.kind, e.text]), [["worked", real]]);
    const jarvis = extractConversationMemory({ conversationId: "test", title: "Test", turns: [{
      ordinal: 1, turnId: "1", userMessage: { messageId: "user", createdAt: at, text },
    }] });
    assert.deepEqual(jarvis.map(e => [e.kind, e.text]), [["worked", real]]);
  }
  for (const [text, kind, statement] of [
    ["The browser checks failed, please tell me what failed.", "did-not-work", "The browser checks failed"],
    ["The browser checks failed, can you retest them?", "did-not-work", "The browser checks failed"],
    ["Retest passed after the change.", "worked", "Retest passed after the change."],
  ]) {
    const reports = extractCodexChatMemory(source, [{ id: "mixed", turnId: "1", at, role: "user", text }]);
    assert.deepEqual(reports.map(e => [e.kind, e.text]), [[kind, statement]]);
  }
  const recovered = extractCodexChatMemory(source, [{ id: "mixed", turnId: "1", at, role: "user",
    text: "The browser checks failed, can you retest them? We decided to use SQLite." }]);
  assert.deepEqual(recovered.map(e => e.id.split(":").at(-1)), ["1", "0"]);
  const cells = ["Decision | What worked | What didn’t", "--- | --- | ---",
    "Use SQLite for offline exports | The export tests passed | The export migration failed"];
  for (const lines of [cells, cells.map(line => "| " + line + " |")]) {
    const text = ["The fixture contained three records.", ...lines, "", real].join("\n");
    const [evidence, extra] = extractCodexChatMemory(source, [{ id: "report", turnId: "1", at, role: "assistant", text }]);
    assert.equal(extra, undefined);
    assert.equal(evidence.text, real);
    assert.equal(evidence.id, `codex-chat:${source}:assistant:report:4`);
    const operator = extractConversationMemory({ conversationId: "test", title: "Test", turns: [{
      ordinal: 1, turnId: "1", userMessage: { messageId: "user", createdAt: at, text },
    }] });
    assert.deepEqual(operator.map(e => e.text), [real]);
    assert.equal(operator[0].id, "jarvis:test:user:4");
  }
  const decision = {
    id: `codex-chat:${source}:user:operator:0`, kind: "decision", text: "Use SQLite for the live database.",
    sourceType: "codex-chat", sourceId: source, sourceLabel: "User message", at, relatedDecisionId: null,
  };
  const report = { ...decision, id: `codex-chat:${source}:assistant:report:4`, sourceLabel: "Assistant report",
    kind: "worked", text: real, relatedDecisionId: decision.id };
  const linked = { ...report, id: `codex-chat:${source}:assistant:report:3`, kind: "did-not-work", text: row };
  const loose = { ...linked, id: `codex-chat:${source}:assistant:old:1`, relatedDecisionId: null };
  const oldRequest = { ...linked, id: `codex-chat:${source}:user:retest:0`, sourceLabel: "User message",
    text: retest, at: "2026-11-21T12:00:00.000Z" };
  const realFailure = { ...linked, id: `codex-chat:${source}:assistant:failure:0`, text: actualFailure };
  const instruction = { ...decision, id: `codex-chat:${source}:user:planning:0`, text: "Keep this planning-only." };
  const genuineFailure = { ...realFailure, id: `codex-chat:${source}:assistant:deploy:0`,
    text: "The webhook deployment failed.", relatedDecisionId: instruction.id };
  assert(isRecallableProjectEvidence({ ...report, text: "The tar | gzip | tee pipeline passed its tests." }));
  assert(isRecallableProjectEvidence({ ...report, sourceType: "project-note", text: row }));
  assert(!isRecallableProjectEvidence({ ...report, text: cells[2] }));
  const { recallableProjectEntries } = require("@/lib/codexforge/brain/learning/chat-table-evidence");
  const [corrected] = recallableProjectEntries([{ ...oldRequest, text: "The checks passed, please tell me what failed." }]);
  assert.deepEqual(corrected, { ...oldRequest, text: "The checks passed", kind: "worked" });
  for (const sourceType of ["jarvis", "codex-chat"]) {
    assert(!isRecallableProjectEvidence({ ...instruction, sourceType }));
    assert(!isRecallableProjectEvidence({ ...oldRequest, sourceType }));
    assert(isRecallableProjectEvidence({ ...decision, sourceType, text: "Make the Brain remember what worked and what failed." }));
  }
  assert(isRecallableProjectEvidence({ ...instruction, sourceType: "project-note" }));
  assert(isRecallableProjectEvidence({ ...oldRequest, sourceType: "creator" }));
  const historical = [decision, report, linked, loose, oldRequest, realFailure, instruction, genuineFailure];
  mergeRetainedChatMemory(source, historical);
  const archive = path.join(".codexforge", "brain", "retained-chats", source, "pages-0", "1.json");
  const before = fs.readFileSync(archive);
  for (const feed of [await readSavedProjectMemory(), (await readProjectMemoryFeed()).result, (await readCodexProjectMemoryFeed()).result]) {
    assert.deepEqual(new Set(feed.map(e => e.id)), new Set([decision.id, report.id, realFailure.id, genuineFailure.id]));
    assert.equal(feed.find(e => e.id === report.id).relatedDecisionId, decision.id);
    assert.equal(feed.find(e => e.id === genuineFailure.id).relatedDecisionId, null);
  }
  const [standalone] = findSimilarWork(historical, "Prepare webhook deployment");
  assert.equal(standalone.decision.id, genuineFailure.id);
  await publishProjectStartupContext();
  const briefing = fs.readFileSync(STARTUP_FILE, "utf8");
  assert(briefing.includes(real) && briefing.includes(decision.text));
  assert(!briefing.includes("The export migration failed"));
  assert(briefing.includes(actualFailure) && briefing.includes("1 passing check and 1 failing check from 2 reports."));
  assert(!briefing.includes(retest));
  assert(briefing.includes(genuineFailure.text) && !briefing.includes(instruction.text));
  assert.equal(readAllRetainedChatMemory().length, historical.length);
  assert.deepEqual(fs.readFileSync(archive), before);
  console.log("PASS legacy tables, recall requests and turn instructions excluded from memory feeds and startup; genuine reports and valid decision links preserved");

  // A chat-only read still needs the note to recognize a sentence copied from a longer outcome.
  const firstRun = "The first full receipt layout rerun at 08:13 UTC passed all 41 assertions.";
  const fullNote = firstRun + " Two checked the receipt footer.";
  const chatReport = (label, text) => ({ ...report, id: `codex-chat:${source}:assistant:${label}:0`, text, relatedDecisionId: null });
  const copy = chatReport("copy", firstRun);
  const recap = chatReport("recap", "The project note ties 08:13 UTC to the receipt layout rerun, when 41 assertions passed.");
  const rerun = { ...chatReport("fresh", "The receipt layout rerun passed all 41 assertions."), outcomeRunId: "second-run" };
  mergeRetainedChatMemory(source, [copy, recap, rerun]);
  fs.mkdirSync(path.join("docs", "development"), { recursive: true });
  fs.writeFileSync(path.join("docs", "development", "project-memory.md"), [
    "## 2026-11-19 — Receipt layout",
    "Decision: Check the receipt footer layout.",
    "Worked: " + fullNote,
    "Worked report: " + rerun.id,
  ].join("\n"));
  for (const records of [await readSavedProjectMemory(), (await readProjectMemoryFeed()).result]) {
    assert.deepEqual(records.filter(entry => entry.text === fullNote).map(entry => entry.sourceType), ["project-note"]);
    assert(!records.some(entry => entry.id === copy.id || entry.id === recap.id));
    const owner = records.find(entry => entry.sourceType === "project-note" && entry.kind === "decision");
    assert.deepEqual(owner.workedReportIds, [rerun.id]);
    assert.equal(records.find(entry => entry.id === rerun.id)?.relatedDecisionId, owner.id);
  }
  const scoped = (await readCodexProjectMemoryFeed()).result;
  assert(scoped.every(entry => entry.sourceType === "codex-chat"));
  assert(!scoped.some(entry => entry.id === copy.id || entry.id === recap.id));
  assert(scoped.some(entry => entry.id === rerun.id));
  console.log("PASS all Brain feeds attribute copied evidence to its note and preserve a separately executed chat rerun");
}

if (process.argv[2] === "--child") {
  exercise().catch(error => { console.error(error); process.exitCode = 1; });
} else {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "codexforge-table-evidence-"));
  const repo = path.resolve(__dirname, "..");
  try {
    const dll = path.join("build", "Release", "codexforge_creator_filesystem.node");
    for (const file of [dll, ".codex/config.toml"]) {
      fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true });
      fs.copyFileSync(path.join(repo, file), path.join(workspace, file));
    }
    const env = { ...process.env, CODEX_HOME: path.join(workspace, "home"), NODE_ENV: "production" };
    for (const key of Object.keys(env)) if (/^CODEXFORGE_(CREATOR|JARVIS_CHAT)_DETERMINISTIC_TEST_/u.test(key)) delete env[key];
    execFileSync(process.execPath, [__filename, "--child"], { cwd: workspace, env, stdio: "inherit", windowsHide: true });
  } finally {
    assert.equal(path.dirname(workspace), path.resolve(os.tmpdir()));
    fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
}
