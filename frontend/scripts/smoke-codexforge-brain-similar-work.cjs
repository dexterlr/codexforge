"use strict";

const assert = require("node:assert/strict");
require("./codexforge-brain-runtime.cjs");
const { findSimilarWork, formatSimilarWorkReminder } = require("@/lib/codexforge/brain/learning/similar-work");

function record(id, text, kind = "decision", relatedDecisionId = null, extra = {}) {
  return { id, text, kind, relatedDecisionId, at: "2026-11-26T09:00:00.000Z", sourceId: "last-chat",
    sourceLabel: "User message", sourceType: "codex-chat", ...extra };
}
function assertEvidence(block, label, report) {
  const found = block.split("\n").some(line => line.startsWith(label + " (") && line.endsWith(JSON.stringify(report.text)));
  assert(found, "Missing " + label + " evidence: " + report.text);
}
const old = record("old", "Use SQLite for offline invoice exports.", "decision", null, { supersededByDecisionId: "current" });
const current = record("current", "Stage invoice exports in the local queue.", "decision", null, {
  sourceType: "brain-review", sourceId: "review", supersedesDecisionId: old.id,
});
const worked = record("yes", "Batched writes kept the queued invoices intact.", "worked", current.id);
const failed = record("no", "Large SQLite transactions failed on reconnect.", "did-not-work", old.id);
const distractor = record("other", "Use SQLite for the calendar.");
const unrelated = record("date", "The calendar migration passed.", "worked", distractor.id);
const mistaken = record("example", "| Use SQLite | Export passed | Migration failed |", "did-not-work", current.id);
const orphan = record("orphan", "The offline invoice exports worked.", "worked", "missing");
const rows = [current, old, worked, failed, distractor, unrelated, mistaken, orphan];
{
  const { formatContext } = require("@/lib/codexforge/brain/learning/startup-context.server");
  const { projectMemoryGraph } = require("@/lib/codexforge/brain/learning/project-memory-graph");
  const check = "scripts/smoke-invoice-export.ps1";
  const run = (id, time) => ({ executionId: "exec-" + id, threadId: "54fe520a-4545-4ead-8474-1f235dedb8a5",
    turnId: "fd0cdbb8-81da-496b-8bc2-1b4b26c7e0f4", at: "2026-11-26T" + time + ":00.000Z", check, passedAssertions: 37 });
  const first = run("first", "09:23"), second = run("second", "09:41");
  const report = execution => record(execution.executionId + "-report", "The invoice export check passed all 37 assertions.",
    "worked", null, { sourceLabel: "Assistant report", sourceId: "chat-" + execution.executionId, at: execution.at,
      outcomeRunId: execution.executionId, countedRuns: [execution] });
  const fix = record("invoice-fix", "Correcting the invoice export date fixed the check.", "worked");
  const failure = record("invoice-failure", "The invoice export date check failed.", "did-not-work", null,
    { repair: { fixId: fix.id, rerunId: report(first).id } });
  const history = [report(second), fix, report(first), failure];
  const ask = "What do the invoice export assertion counts show for 09:23 and 09:41?";
  for (const text of [formatContext(history), formatSimilarWorkReminder(findSimilarWork(history, ask))]) {
    assert(text.includes("Post-fix rerun of " + check + " · 2026-11-26 09:23:00 UTC · 37 assertions passed · exec-first"));
    assert(text.includes("Later execution of " + check + " · 2026-11-26 09:41:00 UTC · 37 assertions passed · exec-second"));
  }
  const solitary = formatSimilarWorkReminder(findSimilarWork(history, "How many invoice export assertions passed at 09:23?"));
  assert(solitary.includes("09:23:00 UTC · 37 assertions passed · exec-first") && !solitary.includes("09:41:00 UTC"));
  assert(!formatSimilarWorkReminder(findSimilarWork(history, "How many payroll checks ran at 09:41?")).includes("exec-second"));
  const graph = projectMemoryGraph(history);
  assert.equal(graph.nodes.filter(node => node.kind === "run").length, 2);
  for (const executed of [first, second]) {
    assert(graph.edges.some(edge => edge.from === report(executed).id && edge.to === "command-run:" + executed.executionId));
  }
  const payroll = { ...second, check: "scripts/smoke-payroll-export.ps1", executionId: "exec-payroll" };
  const otherSuite = { ...report(payroll), sourceLabel: "Command result", text: "The payroll export suite passed." };
  const named = formatSimilarWorkReminder(findSimilarWork([...history, otherSuite], ask));
  assert(named.includes("exec-first") && named.includes("exec-second") && !named.includes("exec-payroll"));
  const sameMinute = { ...second, executionId: "exec-next", at: second.at.replace(":00.000Z", ":28.000Z") };
  const minuteMatches = findSimilarWork([...history, report(sameMinute), otherSuite], "Which invoice export assertions passed at 09:41?");
  const selectedMinute = formatSimilarWorkReminder(minuteMatches);
  assert(selectedMinute.includes("09:41:00 UTC") && selectedMinute.includes("09:41:28 UTC"));
  assert.deepEqual(minuteMatches.flatMap(match => (match.countedHistory ?? []).map(item => item.run.executionId)),
    [second.executionId, sameMinute.executionId]);
  for (const invalid of [{ ...report(first), outcomeRunId: "exec-other" }, { ...report(first), countedRuns: [first, second] },
    { ...report(first), sourceType: "project-note" }, { ...report(first), sourceLabel: "User message" }]) {
    assert(!formatContext([invalid]).includes("from completed commands"));
    assert(!projectMemoryGraph([invalid]).nodes.some(node => node.kind === "run"));
  }
}
const prompt = "Let's build the invoice exporter for use without an internet connection.";
const matches = findSimilarWork(rows, prompt);
assert.deepEqual(matches.map(group => group.decision.id), [current.id]);
assert.deepEqual(matches[0].outcomes.map(({ entry, decision }) => [entry.id, decision.id]), [["yes", "current"], ["no", "old"]]);
assert.deepEqual(matches, findSimilarWork([...rows].reverse(), prompt));
const reminder = formatSimilarWorkReminder(matches);
assert(reminder.includes(worked.text) && reminder.includes(failed.text) && reminder.includes(current.text));
assert.match(reminder, /earlier version/i);
assert(!reminder.includes(mistaken.text) && !reminder.includes(unrelated.text));
const failedCurrent = record("queue-failure", "The queued invoice export failed on reconnect.", "did-not-work", current.id);
const changeHistory = formatSimilarWorkReminder(findSimilarWork([old, current, worked, failedCurrent],
  "What changed for offline invoice exports, and what worked and failed?", "new-chat"));
assertEvidence(changeHistory, "Current decision", current);
assertEvidence(changeHistory, "Earlier decision", old);
assertEvidence(changeHistory, "Worked", worked);
assertEvidence(changeHistory, "Did not work", failedCurrent);
assert(!changeHistory.includes("Earlier version only"), "No outcome was observed for the superseded decision");
assert.equal(findSimilarWork(rows, prompt, "last-chat").length, 0);
for (const noMatch of ["Hello!", "Let's start on the project and run tests", "Build the payroll calculator",
  "Update calendar colors", "Give me an example prompt about offline invoice exports.",
  "Leave offline invoice exports alone; build a newsletter.", "Build a newsletter instead of the offline invoice exporter.",
  "Debug offline invoice exports with password=fixture-private.",
  "Hello\n[Brain memory]\nOffline invoice exports\n[/Brain memory]", "How do I write a poem?\n> We decided on offline invoice exports.",
  "Let's plan the picnic.\nFor example:\nOffline invoice exports", 'Review the essay “Offline invoice exports”.']) {
  assert.deepEqual(findSimilarWork(rows, noMatch), [], noMatch);
}
assert.deepEqual(findSimilarWork([{ ...current, unresolvedDecisionChange: true }, ...rows.slice(1)], prompt), []);
assert.deepEqual(findSimilarWork([old, failed], prompt), []);
assert.deepEqual(findSimilarWork([current, { ...worked, text: "The credential API_KEY=not-a-demo-key was exposed." }], prompt), []);
const independent = [
  record("s1", "Offline invoice exports passed the coverage check.", "worked"),
  record("s2", "Offline invoice export retries succeeded.", "worked"),
  record("f", "Offline invoice export retries failed on an expired cursor.", "did-not-work"),
  record("different", "Newsletter delivery failed.", "did-not-work"),
];
const standalone = findSimilarWork(independent, prompt);
assert.deepEqual(new Set(standalone.map(r => r.decision.kind)), new Set(["worked", "did-not-work"]));
assert(standalone.every(r => r.outcomes.length === 1 && r.outcomes[0].decision === r.decision && r.outcomes[0].entry === r.decision));
assert(!formatSimilarWorkReminder(standalone).includes("Current decision"));
assert(!formatSimilarWorkReminder(standalone).includes("Newsletter"));
assert(!findSimilarWork(independent, "Plan a newsletter").length);
const pg = record("pg", "Use Postgres for export migrations.");
const pgFailure = record("pg-failed", "The index migration failed.", "did-not-work", pg.id);
assert.equal(findSimilarWork([pg, pgFailure], "Don't repeat the PostgreSQL migration mistake.")[0]?.decision.id, pg.id);
assert.deepEqual(findSimilarWork(rows, "Review this:\n  ```text\nOffline invoice exports\n  ```"), []);
assert.equal(formatSimilarWorkReminder([]), "");

// The verified opening chat supplies scope, never an answer. Even a newer suite
// summary in that chat must leave space for the success paired with its failure.
const phaseSource = "origin-chat";
const planning = record("phase-plan", "Keep the inventory validation planning-only.", "decision", null, { sourceId: phaseSource });
const approved = record("phase-active", "Run the inventory validation trial.", "decision", null, {
  sourceType: "brain-review", sourceId: "phase-review", supersedesDecisionId: planning.id,
});
const trialFacts = [
  record("assistant:message:10", "All five regression suites passed.", "worked", approved.id),
  record("assistant:message:12", "The explicit format revision passed.", "worked", approved.id),
  record("assistant:message:13", "The conversational direction change failed.", "did-not-work", approved.id),
  record("assistant:later:1", "The inventory regression checks passed.", "worked", approved.id, {
    at: "2026-11-28T10:00:00.000Z",
  }),
];
const otherTrial = record("other-inventory", "Run the inventory validation trial for the other warehouse.", "decision", null, { sourceId: "other-chat" });
const parentRows = [planning, approved, ...trialFacts, otherTrial, record("other-result", "The warehouse check passed.", "worked", otherTrial.id)];
for (const query of [
  "What did we decide about the inventory validation trial in the chat that opened this one, and what worked and what failed?",
  "What was the updated decision and both lessons from the chat that opened this one?",
]) {
  const parentReminder = findSimilarWork(parentRows, query, "new-chat", phaseSource);
  assert.deepEqual(parentReminder.map(group => group.decision.id), [approved.id], query);
  assert.deepEqual(parentReminder[0].outcomes.slice(0, 2).map(report => report.entry.id), trialFacts.slice(1, 3).map(entry => entry.id));
}
const briefing = require("@/lib/codexforge/brain/learning/startup-context.server").formatContext(parentRows);
assert(briefing.includes(trialFacts[1].text) && briefing.includes(trialFacts[2].text));
assert.deepEqual(findSimilarWork(parentRows, "What did the chat that opened this one decide about lunar telemetry?", "new-chat", phaseSource), []);
assert.deepEqual(findSimilarWork(parentRows, "Hello", "new-chat", phaseSource), []);
const newSubject = "Review the other warehouse inventory trial. Keep the original chat open.";
assert.equal(findSimilarWork(parentRows, newSubject, "new-chat", phaseSource)[0]?.decision.id, otherTrial.id);
const laterParentRows = parentRows.map(entry => entry.id === "other-result" ? { ...entry, at: "2026-11-29T09:00:00.000Z" } : entry);
const topicalContinuation = "We're continuing the inventory validation trial. What did we decide to do, and what worked and failed?";
assert.equal(findSimilarWork(laterParentRows, topicalContinuation, "new-chat")[0]?.decision.id, otherTrial.id);
assert.equal(findSimilarWork(laterParentRows, topicalContinuation, "new-chat", phaseSource)[0]?.decision.id, approved.id);
assert.equal(findSimilarWork(laterParentRows, newSubject, "new-chat", phaseSource)[0]?.decision.id, otherTrial.id);

// A follow-up chat can ask about the original validation run even when its
// immediate parent only worked on surfacing Juniper and the Brain page together.
{
  const subject = "validate how the Brain software automatically learns from decisions on the existing page";
  const earlier = record("brain-plan", "Draft a two-sentence plan to " + subject + ". Keep this planning-only.");
  const request = "Can you run that test now and check the Brain page saves the decision and what worked and failed, " +
    "then open a new chat to verify recall?";
  const revised = record("brain-run", "The operator asked to run the test to " + subject + " in the original chat.", "decision", null, {
    changeContextId: earlier.id, supersedesDecisionId: earlier.id, planningRevision: { restriction: "Keep this planning-only.", request },
  });
  const pass = record("brain-pass", "Automatic revision and recall passed for the explicit CSV-to-JSONL change.", "worked", revised.id);
  const fail = record("brain-fail", "The Brain did not capture that conversational change of direction.", "did-not-work", revised.id);
  const parent = record("joint-lookup", "Fix the Brain lookup so a new chat asking about both Juniper and the Brain page " +
    "gets both current decisions and what worked and failed for each.", "decision", null, { sourceId: "immediate-parent" });
  const suite = record("joint-suite", "All six targeted regression suites, TypeScript, and scoped ESLint passed.", "worked",
    parent.id, { sourceId: parent.sourceId });
  const billingChat = { sourceId: "cedar-billing" };
  const billingPlan = record("cedar-plan", "Draft a plan to test Cedar invoice rounding. Keep this planning-only.", "decision", null, billingChat);
  const billingRun = record("cedar-run", "Run the test for Cedar invoice rounding.", "decision", null, {
    ...billingChat, changeContextId: billingPlan.id, supersedesDecisionId: billingPlan.id,
    planningRevision: { restriction: "Keep this planning-only.", request: "Go ahead and run the test." },
  });
  const billingPass = record("cedar-pass", "The invoice total rounded correctly.", "worked", billingRun.id, billingChat);
  const billingFail = record("cedar-fail", "Rounding the tax adjustment failed.", "did-not-work", billingRun.id, billingChat);
  const colors = record("status-colors", "Use amber for the Brain page status colors.");
  const colorsPass = record("colors-pass", "The amber status indicator passed the contrast check.", "worked", colors.id);
  const rows = [{ ...earlier, supersededByDecisionId: revised.id }, revised, pass, fail, parent, suite, colors, colorsPass, ...parentRows,
    { ...billingPlan, supersededByDecisionId: billingRun.id }, billingRun, billingPass, billingFail];
  for (const question of [
    "What did the operator ultimately decide about the Brain page validation exercise in the original chat, and what did that exercise show worked and failed? " +
      "Use the separate project Brain lookup for this opening question, identify the earlier decision it replaced, and report the lessons tied to the updated decision. Please check recall only.",
    "What is the current decision for the project’s Brain page validation exercise, which instruction did it replace, and what worked and failed in that exercise? " +
      "Please verify using the normal topic lookup across the project’s saved memory and report what that lookup itself returned.",
    "What was the updated decision about validating how the Brain automatically learns from decisions on the existing page in the original chat? " +
      "What did the operator change their mind about, and what success and failure were recorded for the updated decision? " +
      "This is a read-only recall check. Use the project’s topic-specific opening reminder, including the delegated Brain lookup if needed. " +
      "Say which evidence it supplied, and flag anything missing. Please keep the original chat open.",
    "When we switched from planning the Brain validation test to running it, what was the updated decision and what worked and failed?",
  ]) {
    const matches = findSimilarWork(rows, question, "new-chat", parent.sourceId);
    assert.equal(matches[0]?.decision.id, revised.id, question);
    const block = formatSimilarWorkReminder([matches[0]]);
    assertEvidence(block, "Current decision", revised);
    assertEvidence(block, "Worked", pass);
    assertEvidence(block, "Did not work", fail);
    assert(block.includes(JSON.stringify(revised.planningRevision.restriction)) && block.includes(JSON.stringify(request)));
    const all = formatSimilarWorkReminder(matches);
    assert(!all.includes(parent.text) && !all.includes(suite.text), "The parent chat's separate lookup task leaked into this reminder");
    assert(!all.includes(billingPass.text) && !all.includes(billingFail.text), "The separate invoice test supplied evidence for the Brain test");
  }
  const billingQuestion = "When we switched from planning the Cedar invoice rounding test to running it, what worked and failed?";
  const billingMatch = findSimilarWork(rows, billingQuestion, "new-chat", parent.sourceId);
  assert.deepEqual(billingMatch.map(group => group.decision.id), [billingRun.id]);
  const billingBlock = formatSimilarWorkReminder(billingMatch);
  assertEvidence(billingBlock, "Worked", billingPass);
  assertEvidence(billingBlock, "Did not work", billingFail);
  assert.deepEqual(findSimilarWork(rows, "What worked and failed?\n> " + billingQuestion, "new-chat", parent.sourceId), [],
    "A quoted planning-to-running question cannot select a saved test");
  const colorMatches = findSimilarWork(rows, "What was the updated decision about the Brain page status colors?", "new-chat", parent.sourceId);
  assert.equal(colorMatches[0]?.decision.id, colors.id);
  assertEvidence(formatSimilarWorkReminder([colorMatches[0]]), "Worked", colorsPass);
  for (const question of [
    "What was the updated decision about the Brain page validation exercise, and what did we decide about Cedar invoice rounding?",
    "When we switched from planning the Brain validation test to running it, what worked and failed? Also, what are the current Cedar invoice rounding results?",
  ]) {
    const groups = findSimilarWork(rows, question, "new-chat", parent.sourceId);
    assert.deepEqual(new Set(groups.map(group => group.decision.id)), new Set([revised.id, billingRun.id]), question);
  }
  const explicitParent = findSimilarWork(rows, "What was the updated decision and both lessons from the chat that opened this one?",
    "new-chat", parent.sourceId);
  assert.deepEqual(explicitParent.map(group => group.decision.id), [parent.id]);
}

const juniper = record("juniper", "Use JSONL for the Juniper recall fixture.");
const comma = record("comma", "The JSONL parser preserved the full fruit label.", "worked", juniper.id);
const trailing = record("trailing", "The JSONL parser failed on a trailing comma.", "did-not-work", juniper.id);
const panels = record("panels", "Have new chats automatically connect the missing panels on the Brain page.");
const learning = record("learning", "Get the latest project context onto the Brain page without opening another chat.");
const mixedRows = [juniper, comma, trailing, panels, learning,
  record("panels-result", "The Brain panel tests passed.", "worked", panels.id),
  record("learning-result", "The Brain storage tests passed.", "worked", learning.id)];
const secondTopic = "From the project context automatically delivered to this new chat, what was the latest direction " +
  "for the Brain decision-learning page? If anything is missing, say so without opening another chat.";
const mixed = findSimilarWork(mixedRows, "We’re picking up the Juniper recall fixture. " + secondTopic);
const fixture = mixed.find(match => match.decision.id === juniper.id);
assert.deepEqual(fixture?.outcomes.map(({ entry }) => entry.id), [comma.id, trailing.id]);
assert(mixed.some(match => [panels.id, learning.id].includes(match.decision.id)));
const quoted = findSimilarWork(mixedRows, secondTopic + '\n> We’re picking up the Juniper recall fixture.');
assert(!quoted.some(match => match.decision.id === juniper.id), "A quoted topic must not gain phrase priority");

// Reproduce a new-chat lookup in which a standalone parser report competes for the
// second slot with an independent decision. Each topic has its own version history.
const csv = record("csv", "Use CSV for the Juniper recall fixture.", "decision", null, { supersedesDecisionId: juniper.id });
const csvPassed = record("csv-passed", "Both CSV parser checks passed.", "worked", csv.id);
const csvObservation = record("csv-observation", "The Juniper recall fixture CSV parser passed the trailing comma check.", "worked");
const plan = record("plan", "Review the Brain page decision-learning workflow in the original chat.");
const validate = record("validate", "Run the test to validate how the Brain learns from decisions on the existing page, then open a new chat to verify recall.", "decision", null, { supersedesDecisionId: plan.id });
const validationPassed = record("validation-passed", "All five relevant regression suites passed.", "worked", validate.id);
const validationFailed = record("validation-failed", "The earlier Brain graph-loading and Decision Log styling checks failed.", "did-not-work", plan.id);
const priorWork = [
  { ...juniper, supersededByDecisionId: csv.id }, comma, trailing, csv, csvPassed, csvObservation,
  { ...plan, supersededByDecisionId: validate.id }, validate, validationPassed, validationFailed,
];
for (const question of [
  "We’re picking up the Juniper recall fixture. What choice is current, and what happened in the recorded parser checks? " +
    "Also, for the Brain decision-learning page, what was the latest direction about validating it, and which checks passed or flagged problems?",
  "What were the decisions and parser or validation results for both the Brain decision-learning page and the Juniper recall fixture?",
  "What are the current decisions for Juniper and the Brain page, and what worked and failed for each?",
]) {
  const reminders = findSimilarWork(priorWork, question);
  const decisions = reminders.filter(({ decision }) => decision.kind === "decision").map(({ decision }) => decision.id);
  assert.deepEqual(new Set(decisions), new Set([csv.id, validate.id]), question);
  for (const [decision, success, earlier, failure] of [
    [csv, csvPassed, juniper, trailing], [validate, validationPassed, plan, validationFailed],
  ]) {
    const group = reminders.find(match => match.decision.id === decision.id);
    const block = formatSimilarWorkReminder([group]);
    assertEvidence(block, "Worked", success);
    assertEvidence(block, "Earlier decision", earlier);
    assertEvidence(block, "Earlier version only — Did not work", failure);
  }
  assert.equal(formatSimilarWorkReminder(reminders), formatSimilarWorkReminder(findSimilarWork([...priorWork].reverse(), question)));
}

// The live record also includes results stored separately from the two current
// decisions. Keep those results with their original sources when showing them.
const review = record("review-checks", "When reviewing the Brain page and Decision Log, defer the graph read until after render and check the heading at narrow widths.");
const reviewFailed = record("review-failed", "The original Brain graph-loading effect failed ESLint and the Decision Log styling check failed.", "did-not-work", review.id);
const reviewFixed = record("review-fixed", "Deferring the graph read and checking the heading's wrapping fixed both checks.", "worked", review.id);
const crossTopic = record("link-test", "Verify that the Brain page links Juniper parser results to the CSV decision.");
const linkFailed = record("link-failed", "The Brain link check failed.", "did-not-work", crossTopic.id);
const withSeparateReports = priorWork.filter(entry => entry !== csvPassed && entry !== validationFailed).concat(
  review, reviewFixed, reviewFailed, crossTopic, linkFailed,
);
const withRelated = findSimilarWork(withSeparateReports, "We're picking up the Juniper recall fixture. How did its parser checks go? " +
  "Also, for the Brain decision-learning page, what was the latest direction about validating it, and which checks passed or flagged problems?");
const omitted = findSimilarWork(priorWork, "Review the Juniper recall fixture and skip the Brain decision-learning page.");
assert(omitted.some(group => group.decision.id === csv.id) && !omitted.some(group => group.decision.id === validate.id));
assert.deepEqual(new Set(withRelated.map(({ decision }) => decision.id)), new Set([csv.id, validate.id]));
const fixtureGroup = withRelated.find(({ decision }) => decision.id === csv.id);
const validationGroup = withRelated.find(({ decision }) => decision.id === validate.id);
const fixtureBlock = formatSimilarWorkReminder([fixtureGroup]);
assertEvidence(fixtureBlock, "Earlier version only — Worked", comma);
assertEvidence(fixtureBlock, "Earlier version only — Did not work", trailing);
assert(fixtureBlock.includes(JSON.stringify(csvObservation.text)), "Lost the standalone CSV result");
assert(fixtureGroup.outcomes.some(({ entry, decision }) => entry.id === csvObservation.id && decision.id === csvObservation.id),
  "The lookup attributed a standalone CSV observation to a different decision");
const validationBlock = formatSimilarWorkReminder([validationGroup]);
assertEvidence(validationBlock, "Worked", validationPassed);
assertEvidence(validationBlock, "Related decision", review);
assertEvidence(validationBlock, "Related work — Worked", reviewFixed);
assertEvidence(validationBlock, "Related work — Did not work", reviewFailed);
assert(!validationBlock.includes(linkFailed.text), "A Juniper CSV linkage check was reported as a Brain page validation failure");
const csvLabel = record("csv-label", "The Juniper CSV parser preserved the quoted fruit label with its embedded comma.", "worked", csv.id);
const csvTrailing = record("csv-trailing", "The Juniper CSV parser returned an empty last field for a trailing comma.", "worked", csv.id);
const directlyLinked = withSeparateReports.filter(entry => entry !== csvObservation).concat(csvLabel, csvTrailing);
{
  const repaired = ["Brain graph-loading", "Decision Log styling"].flatMap((name, index) => {
    const root = "repair-check-" + index;
    return [
      record(root, "Review the " + name + " check."),
      record(root + "-fail", "The " + name + " check failed.", "did-not-work", root,
        { repair: { fixId: root + "-fix", rerunId: root + "-pass" } }),
      record(root + "-fix", name + " was fixed by " + (index ? "checking the heading's word wrapping." : "deferring the graph read."), "worked", root),
      record(root + "-pass", "The " + name + " check passed on rerun.", "worked", root),
    ];
  });
  const receipts = ["17:07:01", "17:10:39"].map((time, index) => {
    const run = { executionId: "exec-decision-log-" + index, threadId: "54fe520a-4545-4ead-8474-1f235dedb8a5",
      turnId: "fd0cdbb8-81da-496b-8bc2-1b4b26c7e0f4", at: "2026-11-28T" + time + ".000Z",
      check: "scripts/smoke-local-decision-log.ps1", passedAssertions: 227 };
    return record(index ? "later-execution" : "repair-check-1-pass", "The Decision Log styling check passed on rerun.", "worked", "repair-check-1",
      { sourceLabel: "Assistant report", at: run.at, outcomeRunId: run.executionId, countedRuns: [run] });
  });
  const history = [csv, juniper, csvLabel, csvTrailing, comma, trailing, ...repaired.filter(row => row.id !== receipts[0].id), ...receipts];
  const result = formatSimilarWorkReminder(findSimilarWork(history, "Which Juniper CSV and JSONL results does memory recall? " +
    "What fixed the Brain graph-loading and Decision Log styling failures? Include both 227-assertion reruns."));
  for (const row of [csvLabel, csvTrailing]) assertEvidence(result, "Worked", row);
  assertEvidence(result, "Earlier version only — Worked", comma);
  assertEvidence(result, "Earlier version only — Did not work", trailing);
  for (const row of repaired.filter(row => row.id.endsWith("-fix"))) assertEvidence(result, "Reported fix", row);
  for (const row of receipts) {
    const { at, executionId } = row.countedRuns[0];
    assert(result.includes(at.slice(11, 19) + " UTC · 227 assertions passed · " + executionId));
  }
}
const bothTopics = findSimilarWork(directlyLinked, "For the Juniper recall fixture and the Brain decision-learning page, " +
  "what are the current decisions, and what worked and failed for each?");
assert.deepEqual(new Set(bothTopics.map(group => group.decision.id)), new Set([csv.id, validate.id]));
const parserHistory = formatSimilarWorkReminder([bothTopics.find(group => group.decision.id === csv.id)]);
assertEvidence(parserHistory, "Worked", csvLabel);
assertEvidence(parserHistory, "Worked", csvTrailing);
assertEvidence(parserHistory, "Earlier version only — Worked", comma);
assertEvidence(parserHistory, "Earlier version only — Did not work", trailing);

// The operator names both topics in one clause. A separate CSV verification task
// mentions both topics and has its own failure, but owns neither decision.
const combinedQuestion = "can you run the separate Brain lookup for the Brain page and Juniper together and check it recalls both current decisions, what worked and what failed, and which parser results belong to JSONL and CSV";
const csvVerification = { ...crossTopic, text: "Add a Juniper CSV fixture, check the quoted fruit label and trailing comma, then check the Brain page and a new chat link those results to CSV." };
const validationSucceeded = record("revision-passed", "Automatic revision and recall passed for the explicit CSV-to-JSONL change.", "worked", validate.id);
const changeFailed = record("direction-failed", "The Brain did not capture the conversational change of direction.", "did-not-work", validate.id);
const kestrel = record("kestrel", "Use JSONL for the Kestrel parser verification fixture.", "decision", null,
  { supersedesDecisionId: "kestrel-csv", at: "2026-11-28T23:30:00.000Z" });
const combinedRows = directlyLinked.map(row => row.id === crossTopic.id ? csvVerification : row).concat(
  record("verification-passed", "Both CSV tests passed.", "worked", csvVerification.id), validationSucceeded, changeFailed,
  kestrel, record("kestrel-check", "Both Kestrel JSONL parser results passed.", "worked", kestrel.id),
);
for (const question of [
  combinedQuestion, combinedQuestion.replace("the Brain page and Juniper", "Juniper and the Brain page"),
  "What are the current decisions for Juniper and the Brain page, what worked or failed for each, and which parser results belong to CSV and JSONL?",
  "Which approach are we using for Juniper and the Brain page?",
  "Give me a summary of the Juniper fixture and the Brain page.",
]) {
  const combined = findSimilarWork(combinedRows, question);
  assert.deepEqual(new Set(combined.map(group => group.decision.id)), new Set([validate.id, csv.id]), question);
  const combinedValidation = formatSimilarWorkReminder([combined.find(group => group.decision.id === validate.id)]);
  assertEvidence(combinedValidation, "Did not work", changeFailed);
  assertEvidence(combinedValidation, "Worked", validationSucceeded);
  assertEvidence(combinedValidation, "Worked", validationPassed);
  assertEvidence(combinedValidation, "Related work — Worked", reviewFixed);
  assertEvidence(combinedValidation, "Related work — Did not work", reviewFailed);
  const combinedFixture = combined.find(group => group.decision.id === csv.id);
  const combinedParser = formatSimilarWorkReminder([combinedFixture]);
  assertEvidence(combinedParser, "Worked", csvLabel);
  assertEvidence(combinedParser, "Worked", csvTrailing);
  assertEvidence(combinedParser, "Earlier version only — Worked", comma);
  assertEvidence(combinedParser, "Earlier version only — Did not work", trailing);
  assert.deepEqual(combinedFixture.outcomes.filter(report => [csv.id, juniper.id].includes(report.decision.id) &&
    report.entry.kind === "did-not-work").map(report => report.entry.id), [trailing.id],
    "The JSONL trailing-comma report is the only recorded parser failure");
  const delivered = formatSimilarWorkReminder(combined);
  for (const decision of [csv, validate]) assertEvidence(delivered, "Current decision", decision);
  assert.equal(delivered, formatSimilarWorkReminder(findSimilarWork([...combinedRows].reverse(), question)));
}
const optionalPasses = Array.from({ length: 30 }, (_, i) => record("extra-" + i,
  ("Supplementary observation " + i + " passed. ").padEnd(480, "x"), "worked", i % 2 ? csv.id : validate.id));
const crowded = findSimilarWork([...combinedRows, ...optionalPasses], combinedQuestion);
const limited = formatSimilarWorkReminder(crowded);
assert(limited.length <= 5400);
assert.deepEqual(new Set(crowded.map(group => group.decision.id)), new Set([csv.id, validate.id]));
for (const group of crowded) {
  assert.deepEqual(new Set(group.outcomes.map(({ entry }) => entry.kind)), new Set(["worked", "did-not-work"]));
  for (const { entry } of group.outcomes) assert(limited.includes(JSON.stringify(entry.text)), "Delivery receipt includes an undisplayed quote");
}
const supplied = crowded.flatMap(group => group.outcomes.map(({ entry }) => entry.id));
assert(optionalPasses.some(row => supplied.includes(row.id)) && optionalPasses.some(row => !supplied.includes(row.id)));

// Escaped quotation marks can make two complete histories exceed the budget.
// Compact quotation still displays the entire source text for each step.
const longRepairRows = ["invoice dates", "calendar offsets"].flatMap((subject, i) => {
  const id = "repair-" + i;
  const long = text => text.padEnd(480, '"');
  return [
    record(id, long("Review the " + subject + " workflow.")),
    record(id + "-failure", long("The " + subject + " check failed."), "did-not-work", id,
      { repair: { fixId: id + "-fix", rerunId: id + "-pass" } }),
    record(id + "-fix", long("Adjusting " + subject + " parsing fixed the check."), "worked", id),
    record(id + "-pass", long("The " + subject + " check passed on rerun."), "worked", id),
    record(id + "-optional", "An extra " + subject + " observation passed.", "worked", id),
  ];
});
const repairs = findSimilarWork(longRepairRows, "Which fixes and passing reruns link to the invoice dates and calendar offsets failures?");
assert.equal(repairs.length, 2, "Dropped a topic when two mandatory repair histories crossed the ordinary budget");
const complete = formatSimilarWorkReminder(repairs);
assert(complete.length <= 5400);
for (const group of repairs) {
  assert(complete.includes("“" + group.decision.text + "”"));
  assert.deepEqual(group.outcomes.map(({ entry }) => entry.id), group.repair.outcomes.map(({ entry }) => entry.id));
  for (const step of group.repair.outcomes) assert(complete.split("\n").some(line =>
    line.startsWith(step.role + " (") && line.endsWith("“" + step.entry.text + "”")));
}

// Here the fix and rerun belong to different decisions. Even raw single-line
// quotes and their required attributions cannot fit both full histories.
const extraOwners = [];
const crossDecisionRepairs = longRepairRows.map(row => {
  if (!row.id.endsWith("-fix") && !row.id.endsWith("-pass")) return row;
  const owner = record("owner-" + row.id, ("Review " + row.id + " evidence. ").padEnd(480, "x"));
  extraOwners.push(owner);
  return { ...row, relatedDecisionId: owner.id };
});
const bounded = findSimilarWork([...crossDecisionRepairs, ...extraOwners],
  "Which fixes and passing reruns link to the invoice dates and calendar offsets failures?");
const boundedText = formatSimilarWorkReminder(bounded);
assert(boundedText.length <= 5400);
assert.deepEqual(new Set(bounded.map(group => group.decision.id)), new Set(["repair-0", "repair-1"]));
assert(bounded.some(group => group.repair) && bounded.some(group => !group.repair));
for (const group of bounded) {
  assert(boundedText.includes(group.decision.text));
  if (group.repair) assert.deepEqual(group.outcomes, group.repair.outcomes);
  else assert.deepEqual(group.outcomes.map(report => report.entry.kind), ["did-not-work"]);
  for (const { entry } of group.outcomes) assert(boundedText.includes(entry.text));
}
console.log("PASS similar work ranks named tasks in mixed requests, budgets both topics, reports outcomes with version and source, excludes unrelated, unsafe and same-chat evidence");
