"use strict";

require("./codexforge-brain-runtime.cjs");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { countedCheckRun, isCountedCheckRun } = require("@/lib/codexforge/brain/learning/counted-check-run");

const thread = randomUUID(), turn = randomUUID();
const check = "scripts/smoke-file-index.ps1";
const output = "[PASS] stored index\n[OK] Index smoke passed.\nPass assertions: 12\n";
function completed(command, text = output) {
  return { type: "event_msg", payload: { type: "item_completed", thread_id: thread, turn_id: turn,
    completed_at_ms: Date.UTC(2026, 10, 28, 16, 2, 32),
    item: { type: "CommandExecution", id: "exec-" + randomUUID(), command, status: "completed", exit_code: 0,
      aggregated_output: text } } };
}

const oneLine = [
  "$ErrorActionPreference = 'Stop'", "$run = & .\\scripts\\smoke-file-index.ps1 -BaseUrl http://127.0.0.1:1842 6>&1",
  "$run | Select-String -Pattern 'stored|^\\[OK\\]|^\\[FAIL\\]'", "'Pass assertions: ' + @($run | Select-String '^\\[PASS\\]').Count",
].join("; ");
const multiLine = [
  "$ErrorActionPreference = 'Stop'", "try {", "  $index = @(& ./scripts/smoke-file-index.ps1 6>&1)",
  "  $index | Select-String '\\[PASS\\] stored|\\[OK\\]'",
  '  Write-Output ("Passed assertions: " + @($index | Select-String \'^\\[PASS\\]\').Count)',
  "} catch {", "  Write-Output $_.Exception.Message", "  Write-Output $_.ScriptStackTrace", "  exit 1", "}",
].join("\n");
const ps = cmd => ["C:\\Program Files\\PowerShell\\pwsh.exe", "-Command", cmd];
const first = completed(ps(oneLine)), second = completed(ps(multiLine), output.replace("Pass assertions", "Passed assertions"));
second.payload.completed_at_ms += 3 * 60_000;
const expected = event => ({ executionId: event.payload.item.id, threadId: thread, turnId: turn,
  at: new Date(event.payload.completed_at_ms).toISOString(), check, passedAssertions: 12, passedChecks: ["stored index"] });
assert.deepEqual(countedCheckRun(first), expected(first));
assert.deepEqual(countedCheckRun(second), expected(second));
assert.ok(isCountedCheckRun(expected(first)));
const { countedRunText } = require("@/lib/codexforge/brain/learning/counted-run-history");
const legacy = { ...expected(first) };
delete legacy.passedChecks;
assert.ok(isCountedCheckRun(legacy));
const marker = "UI marker hero title does not vertically wrap";
const heading = ["hero title uses the shared headline style", "hero title can wrap at word boundaries", "hero title keeps words intact"];
const selected = [marker, ...heading].map(label => "[PASS] " + label).join("\n") + "\nPass assertions: 227";
const receipt = countedCheckRun(completed(ps(oneLine), selected));
assert.equal(receipt.passedAssertions, 227);
assert.deepEqual(receipt.passedChecks, [marker, ...heading]);
assert(countedRunText(receipt).includes("3 checks beginning “hero title”"));
assert(countedRunText(receipt).includes(marker));
for (const label of heading) assert(countedRunText(receipt).includes(label));
assert.equal(countedCheckRun(completed(ps(oneLine), selected.replace("227", "3"))), null);
const privateLabel = "[PASS] access token: do-not-retain\nPassed assertions: 1";
assert.equal(countedCheckRun(completed(ps(oneLine), privateLabel)).passedChecks, undefined);
assert.equal(isCountedCheckRun({ ...legacy, passedChecks: ["bad\nlabel"] }), false);
assert.deepEqual(countedCheckRun(completed(["bash", "-lc", "node --test tests/file-index.test.mjs"], "All 42 assertions passed."))?.check,
  "tests/file-index.test.mjs");
assert.equal(countedCheckRun(completed(["python", "tests/test_index.py"], "Passed assertions: 0"))?.passedAssertions, 0);
assert.equal(countedCheckRun(completed(["C:\\Program Files\\nodejs\\node.exe", "tests/file-index.test.cjs"],
  "Passed assertions: 7"))?.passedAssertions, 7);
assert.equal(countedCheckRun(completed(ps("& ./scripts/smoke-file-index.ps1"), "21 assertions passed"))?.passedAssertions, 21);

for (const command of [
  oneLine.replace("@($run |", "@($earlier |"),
  oneLine.replace("'Pass assertions: ' +", "'Pass assertions: 12'; #"),
  oneLine.replace("$run | Select-String -Pattern", "$run += Get-Content saved.log; $run | Select-String -Pattern"),
  oneLine.replace("'^\\[PASS\\]'", "'PASS|FAIL'"),
  multiLine.replace("exit 1", "exit 0"),
  "Write-Output 'Passed assertions: 12'",
  "node --test tests/index.test.js ../another.test.js",
  "node tests/index.test.js --help",
  "node tests/index.test.js; Get-Content old.log",
]) assert.equal(countedCheckRun(completed(ps(command))), null, command);

for (const text of ["Tests passed: 12", "Pass assertions: 11\nPass assertions: 12", "Passed assertions: 9\nmore output",
  "[FAIL] index\nPassed assertions: 0", "Passed assertions: 10000000000000001", "All twelve checks passed."]) {
  assert.equal(countedCheckRun(completed(ps(oneLine), text)), null, text);
}
for (const event of [
  { ...first, type: "response_item" }, { ...first, payload: { ...first.payload, type: "agent_message" } },
  { ...first, payload: { ...first.payload, item: { ...first.payload.item, exit_code: 1 } } },
  { ...first, payload: { ...first.payload, item: { ...first.payload.item, status: "in_progress" } } },
  { ...first, payload: { ...first.payload, completed_at_ms: null } },
]) assert.equal(countedCheckRun(event), null);

for (const invalid of [
  { ...expected(first), rawOutput: output }, { ...expected(first), check: "../" + check },
  { ...expected(first), check: "test-sk-" + "x".repeat(20) + ".js" },
  { ...expected(first), at: "2026-02-30T00:00:00.000Z" }, { ...expected(first), passedAssertions: -1 },
]) assert.equal(isCountedCheckRun(invalid), false);
console.log("PASS exact execution identity, two counting wrappers, direct suite totals, rejected unrelated counts and private fields");

const { extractCodexChatMemory } = require("@/lib/codexforge/brain/learning/project-learning");
const { distinctProjectOutcomes } = require("@/lib/codexforge/brain/learning/outcome-identity");
const measured = expected(first), confirmation = expected(second);
const reportId = randomUUID();
function capture(text, countedRuns, at = confirmation.at) {
  const checkRuns = countedRuns.map(run => ({ id: run.executionId, terms: ["file", "index"], passed: true }));
  return extractCodexChatMemory(thread, [{ id: reportId, role: "assistant", turnId: turn, at, text, countedRuns, checkRuns }]);
}
const named = "The file index check passed all 12 assertions.";
const attached = capture(named, [measured]);
assert.equal(attached.length, 1);
assert.equal(attached[0].sourceLabel, "Assistant report");
assert.equal(attached[0].outcomeRunId, measured.executionId);
assert.equal(capture(named, [confirmation], measured.at)[0].countedRuns, undefined);
for (const text of ["The unrelated export check passed all 12 assertions.", "The file index check passed all 21 assertions."]) {
  const records = capture(text, [measured]);
  assert.equal(records.filter(entry => entry.countedRuns).length, 1);
  assert.equal(records.find(entry => entry.countedRuns).sourceLabel, "Command result");
}
const ambiguous = capture(named, [measured, confirmation]);
assert.deepEqual(ambiguous.filter(e => e.sourceLabel === "Command result").map(e => e.outcomeRunId), [measured.executionId, confirmation.executionId]);
assert.equal(ambiguous.find(e => e.sourceLabel === "Assistant report").outcomeRunId, undefined);
const timed = capture("The file index check passed all 12 assertions at 16:02 UTC.", [measured, confirmation]);
assert.equal(timed.find(e => e.sourceLabel === "Assistant report").outcomeRunId, measured.executionId);
assert.equal(timed.find(e => e.sourceLabel === "Command result").outcomeRunId, confirmation.executionId);
const fallback = ambiguous.find(e => e.outcomeRunId === measured.executionId);
assert.deepEqual(distinctProjectOutcomes([fallback, ...attached]), attached);
console.log("PASS counted runs bind to their named reports, remain independent on ambiguity, and survive a later attribution without double counting");

const { countedRepairContexts } = require("@/lib/codexforge/brain/learning/counted-run-history");
const { projectMemoryGraph } = require("@/lib/codexforge/brain/learning/project-memory-graph");
const rerun = attached[0];
const fix = { ...rerun, id: "fix", countedRuns: undefined, outcomeRunId: undefined, text: "I fixed the file index check by reading the stored index." };
const failure = { ...fix, id: "failure", kind: "did-not-work", text: "The stored index check failed.", repair: { fixId: fix.id, rerunId: rerun.id } };
const later = { ...capture(named, [confirmation])[0], id: "later" };
const unrelated = { ...confirmation, check: "scripts/smoke-folder-index.ps1", executionId: "exec-" + randomUUID() };
const other = { ...later, id: "other", outcomeRunId: unrelated.executionId, countedRuns: [unrelated] };
const rows = [other, later, failure, fix, rerun];
const contexts = countedRepairContexts(rows);
assert.equal(contexts.get(measured.executionId).verifiedRun.executionId, measured.executionId);
assert.deepEqual(contexts.get(confirmation.executionId).failures.map(entry => entry.id), [failure.id]);
assert.equal(contexts.get(confirmation.executionId).verifiedRun.executionId, measured.executionId);
assert.equal(contexts.has(unrelated.executionId), false);
const graph = projectMemoryGraph(rows);
for (const origin of [fix, failure]) {
  assert(graph.edges.some(edge => edge.from === origin.id && edge.to === "command-run:" + measured.executionId));
  assert(!graph.edges.some(edge => edge.from === origin.id && edge.to === "command-run:" + confirmation.executionId));
}
console.log("PASS the counted rerun links directly to its failure and fix, and later executions retain their own identity");

const { recallableProjectEntries } = require("@/lib/codexforge/brain/learning/chat-table-evidence");
const { countedRunHistories } = require("@/lib/codexforge/brain/learning/counted-run-history");
const decisionLogScript = "scripts/smoke-codexforge-local-project-decision-log-review.ps1";
const decisionLogRun = completed(ps("& ./" + decisionLogScript), "227 assertions passed");
const firstDecisionLogRun = countedCheckRun(decisionLogRun);
const secondDecisionLogEvent = completed(ps("& ./" + decisionLogScript), "227 assertions passed");
secondDecisionLogEvent.payload.completed_at_ms += 120_000;
const secondDecisionLogRun = countedCheckRun(secondDecisionLogEvent);
const passReport = "The Decision Log smoke check passed all 227 assertions.";
const repeatedReport = "The chat reports confirm that all 227 Decision Log assertions passed after the fix.";

function decisionLogReport(run) {
  return extractCodexChatMemory(thread, [{ id: randomUUID(), role: "assistant", turnId: turn,
    at: run.at, text: passReport, countedRuns: [run] }]);
}
const recapThread = randomUUID();
const recap = { id: randomUUID(), role: "assistant", turnId: randomUUID(),
  at: new Date(decisionLogRun.payload.completed_at_ms + 60_000).toISOString(), text: repeatedReport };
const oldDuplicate = { id: `codex-chat:${recapThread}:assistant:${recap.id}:0`, sourceId: recapThread,
  at: recap.at, sourceType: "codex-chat", sourceLabel: "Assistant report", kind: "worked",
  text: repeatedReport, relatedDecisionId: "old-instruction" };
const newCapture = extractCodexChatMemory(recapThread, [recap]);
const firstPass = decisionLogReport(firstDecisionLogRun);
const archived = [...firstPass, oldDuplicate, ...newCapture];
assert.deepEqual(recallableProjectEntries(archived), firstPass, "Neither legacy nor fresh recaps add a pass to the Brain feed");
const laterPass = decisionLogReport(secondDecisionLogRun);
const afterRerun = recallableProjectEntries([...archived, ...laterPass, ...laterPass]);
assert.deepEqual(afterRerun, [...firstPass, ...laterPass], "Reading the same execution again must not add a third pass");
assert.deepEqual(countedRunHistories(afterRerun).map(history => history.map(({ run }) => [run.executionId, run.passedAssertions])), [
  [[firstDecisionLogRun.executionId, 227], [secondDecisionLogRun.executionId, 227]],
]);
assert.deepEqual(newCapture.map(entry => entry.sourceLabel), ["Chat retelling"],
  "An explicit citation stays a retelling even when the original question is unavailable");
const sourceQuestion = { id: randomUUID(), role: "user", turnId: recap.turnId, at: firstDecisionLogRun.at,
  text: "Can you tell from the chat reports alone when all 227 Decision Log assertions first passed after the fix?" };
assert.deepEqual(extractCodexChatMemory(recapThread, [sourceQuestion, { ...recap, text: passReport }]), [],
  "Answering a question about earlier chat reports cannot add an uncredited pass");
const requestedRun = extractCodexChatMemory(thread, [
  { ...sourceQuestion, turnId: turn, text: sourceQuestion.text + " Then rerun the Decision Log check." },
  { ...recap, turnId: turn, at: secondDecisionLogRun.at, text: passReport, countedRuns: [secondDecisionLogRun] },
]);
assert.deepEqual(countedRunHistories(recallableProjectEntries(requestedRun)).flat().map(({ run }) => run.executionId),
  [secondDecisionLogRun.executionId]);
const attributed = extractCodexChatMemory(recapThread, [{ ...recap,
  text: "According to the chat reports, the Decision Log smoke check passed all 227 assertions and the heading test passed." }]);
assert.deepEqual(attributed.map(entry => entry.sourceLabel), ["Chat retelling"]);
assert.deepEqual(recallableProjectEntries(attributed), []);
console.log("PASS the 227-assertion Decision Log recap adds no pass on capture or archive replay, and a new execution adds exactly one");

const { withUnreportedCommands } = require("@/lib/codexforge/brain/learning/codex-history.server");
const completedTurnRuns = new Map([[turn, [secondDecisionLogRun]]]);
const beforeReply = withUnreportedCommands([], completedTurnRuns);
const pendingReport = extractCodexChatMemory(thread, beforeReply);
assert.deepEqual(pendingReport.map(entry => [entry.sourceLabel, entry.outcomeRunId]),
  [["Command result", secondDecisionLogRun.executionId]]);
const final = { id: randomUUID(), role: "assistant", turnId: turn, at: secondDecisionLogRun.at,
  text: passReport, countedRuns: [secondDecisionLogRun] };
assert.deepEqual(withUnreportedCommands([final], completedTurnRuns), [final]);
const completeReport = extractCodexChatMemory(thread, [final, ...beforeReply]);
assert.equal(completeReport.length, 1);
assert.deepEqual(distinctProjectOutcomes([...pendingReport, ...completeReport]), completeReport);
console.log("PASS a completed command counts while the chat is open and its later final report is counted only once");
