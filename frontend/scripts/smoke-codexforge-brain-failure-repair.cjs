"use strict";

const assert = require("node:assert/strict");
require("./codexforge-brain-runtime.cjs");
const { extractCodexChatMemory, extractConversationMemory } = require("@/lib/codexforge/brain/learning/project-learning");
const { failureRepairEvidence, linkFailureRepairs } = require("@/lib/codexforge/brain/learning/outcome-repair");

function chat(thread, id, minute, text, role = "assistant") {
  return extractCodexChatMemory(thread, [{ id, turnId: id, at: "2026-11-28T10:" + minute + ":00Z", role, text }]);
}
const [failure] = chat("original", "a", "00", "The receipt footer wrapping check failed at narrow widths.");
const [fix] = chat("repair", "b", "01", "I fixed the receipt footer wrapping check by enabling word wrapping.");
const [rerun] = chat("repair", "c", "02", "The receipt footer wrapping check passed on rerun.");
assert(failure && fix && rerun);
const history = [failure, fix, rerun];
const expected = { fixId: fix.id, rerunId: rerun.id };
function repairOf(rows, id = failure.id) { return linkFailureRepairs(rows).find(e => e.id === id)?.repair; }
assert.deepEqual(repairOf(history), expected);
assert.deepEqual(repairOf([...history].reverse()), expected);
const projected = linkFailureRepairs(history);
assert.deepEqual(projected, linkFailureRepairs(projected));
assert.deepEqual(failureRepairEvidence(projected[0], new Map(history.map(e => [e.id, e]))), { fix, rerun });
assert.equal(failure.repair, undefined);
assert.equal(repairOf(projected.slice(0, 2)), undefined);
assert.equal(repairOf([failure, rerun]), undefined);
assert.equal(repairOf([failure, { ...rerun, at: failure.at }, fix]), undefined);
assert.equal(repairOf([failure, fix, { ...rerun, text: "All tests passed." }]), undefined);
assert.equal(repairOf([failure, fix, { ...rerun, text: "The unrelated upload retry passed." }]), undefined);
assert.equal(repairOf([failure, fix, { ...rerun, text: "The receipt footer contrast check passed on rerun." }]), undefined);
const [regression] = chat("repair", "again", "02", "The receipt footer wrapping check failed again.");
assert.equal(repairOf([failure, fix, regression, { ...rerun, at: "2026-11-28T10:03:00Z" }]), undefined);
assert.equal(repairOf([{ ...failure, text: "Two older checks flag the receipt footer wrapping and the receipt header spacing." }, fix, rerun]), undefined);
assert.equal(repairOf([failure, { ...fix, text: "I fixed the receipt footer wrapping check by changing the margin; the desktop tests passed but its rerun failed." }]), undefined);
assert.equal(repairOf([failure, { ...fix, text: "I fixed the receipt footer wrapping check by changing the margin; other tests passed but its rerun did not pass." }]), undefined);
assert.equal(repairOf([failure, fix, { ...rerun, text: "Project memory shows the receipt footer wrapping check passed on rerun." }]), undefined);
assert.equal(repairOf([...history, { ...failure, id: "competing", text: "The receipt footer wrapping check failed on tablet." }]), undefined);
assert.equal(repairOf([failure, fix, { ...rerun, sourceType: "project-note" }]), undefined);
assert.equal(repairOf([failure, { ...fix, text: "The receipt footer wrapping check might be fixed by changing the container." }, rerun]), undefined);
assert.equal(repairOf(history.map(e => e === fix ? { ...e, text: "The receipt footer wrapping check was not fixed by changing the template." } : e)), undefined);
assert.equal(repairOf([...history.map((e, i) => ({ ...e, relatedDecisionId: i ? "current" : "old" })),
  { ...failure, kind: "decision", id: "old", supersededByDecisionId: "current" },
  { ...failure, kind: "decision", id: "current", supersedesDecisionId: "old" }]), undefined);
const [laterFix] = chat("repair", "fixagain", "03", "The receipt footer wrapping bug was fixed by measuring the label.");
assert.deepEqual(repairOf([failure, fix, laterFix, { ...rerun, at: "2026-11-28T10:04:00Z" }]), { fixId: laterFix.id, rerunId: rerun.id });
const combined = chat("original", "e", "03", "The receipt footer wrapping check passed on rerun after I fixed the receipt layout by setting the wrapping margin.");
assert.deepEqual(repairOf([failure, ...combined]), { fixId: combined[0].id, rerunId: combined[0].id });
const [pronoun] = chat("repair", "d", "03", "The rerun passed.");
assert.deepEqual(repairOf([failure, fix, pronoun]), { fixId: fix.id, rerunId: pronoun.id });
assert.equal(repairOf([failure, fix, { ...pronoun, sourceId: "unrelated" }]), undefined);
const [checksumFailure] = chat("exports", "one", "00", "The export checksum check failed.");
const [checksumFix] = chat("exports", "two", "01", "I fixed the export checksum check by reading the entire buffer.");
for (const text of ["Export formatting tests passed on rerun.", "The export checksum test passed before the change."]) {
  const [pass] = chat("exports", "three", "02", text);
  assert.equal(repairOf([checksumFailure, checksumFix, pass], checksumFailure.id), undefined, text);
}
const [unrelatedPass] = chat("exports", "mixed", "01", "I fixed the export checksum check by replacing the reader after the unrelated snapshot tests passed.");
assert.equal(repairOf([checksumFailure, unrelatedPass], checksumFailure.id), undefined);
const [checksumPass] = chat("exports", "three", "02", "The export checksum check passed on rerun.");
// The page loaded before the selector timed out. Page-loading evidence and suite totals
// cannot stand in for a pass on the missing option, even across plausible chat reports.
const edge = { ...failure, text: "Headless Edge loaded the Brain page, but the test timed out waiting for the current Juniper CSV option." };
const pageFix = { ...fix, text: "Fixed the Brain page loading error by giving each development build its own script URL." };
const totals = { ...rerun, id: "aggregate", text: "Brain and Juniper passed 65 checks, and OpenClaw passed all six launcher tests." };
const optionFix = { ...fix, text: "I fixed the current Juniper CSV option check by waiting for the decision list to load." };
const optionPass = { ...rerun, text: "The current Juniper CSV option check passed on rerun in headless Edge." };
assert.equal(repairOf([edge, pageFix, totals], edge.id), undefined);
assert.equal(repairOf([edge, pageFix, optionPass], edge.id), undefined);
for (const text of [totals.text, "The Brain and Juniper suite passed 65 checks.",
  "The current Juniper JSONL option check passed on rerun in Edge.",
  "The current Juniper CSV option check passed on rerun in Chrome.",
  "The current Juniper CSV option was skipped in Edge, but all other checks passed."]) {
  assert.equal(repairOf([edge, optionFix, { ...rerun, text }], edge.id), undefined, text);
}
assert.deepEqual(repairOf([edge, optionFix, totals, { ...optionPass, at: "2026-11-28T10:03:00Z" }], edge.id),
  { fixId: optionFix.id, rerunId: optionPass.id });
assert.deepEqual(repairOf([edge, optionFix, { ...pageFix, id: "later-page-fix", at: rerun.at },
  { ...optionPass, at: "2026-11-28T10:03:00Z" }], edge.id), { fixId: optionFix.id, rerunId: optionPass.id });
const selectorRequest = "Please fix the Brain page so the Juniper selector loads, then select CSV and JSONL and check the results.";
const browserReport = [
  "I fixed the Brain page so it retries when the first memory load fails. In headless Edge, I selected each Juniper decision on the live [Brain page](http://localhost/brain) and checked the visible **Linked outcomes** list.",
  "| Selected decision | Label | Trailing comma |\n|---|---|---|\n| **Current CSV** | Worked | Worked |\n| **Superseded JSONL** | Worked | Failed |",
  "Each selection showed exactly its own two results. The page was slow to load during the check, but both selections completed.",
].join("\n\n");
assert.equal(repairOf([{ ...failure, text: "The operator wanted to check whether the receipt footer wrapping check failed." }, fix, rerun]), undefined);
function browserRows(body, request = selectorRequest) {
  return extractCodexChatMemory("original", [
    { id: "select", turnId: "select", at: fix.at, role: "user", text: request },
    { id: "browser", turnId: "select", at: rerun.at, role: "assistant", text: body },
  ]);
}
const observed = browserRows(browserReport);
const actions = observed.filter(entry => entry.kind === "worked");
assert.equal(actions.length, 2);
assert(actions.every(entry => !entry.outcomeRunId && !entry.countedRuns));
assert.equal(observed.filter(entry => entry.kind === "did-not-work").length, 0);
assert.deepEqual(repairOf([edge, ...observed, totals], edge.id), { fixId: actions[0].id, rerunId: actions[1].id });
for (const invalid of [
  browserReport.replace("Current CSV", "Current JSONL").replace("Superseded JSONL", "Superseded CSV"),
  browserReport.replace("headless Edge", "Chrome"),
  browserReport.replace("I fixed the Brain page", "I fixed the Studio page"),
  browserReport.replace("I selected", "I could have selected"),
  browserReport.replace("both selections completed", "one selection failed"),
  browserReport.replace("| Selected decision", "| Example decision"),
  "Example:\n" + browserReport,
]) assert.equal(repairOf([edge, ...browserRows(invalid)], edge.id), undefined, invalid);
assert.equal(repairOf([edge, ...browserRows(browserReport, "What worked and failed last time?")], edge.id), undefined);
console.log("PASS Edge selector repair needs a matching browser and selected option; suite totals and recalled fixture cells add no run");
const twoClauseFix = chat("exports", "twoclauses", "01", "I fixed the export checksum check. The fix was to read the entire buffer.");
assert.deepEqual(repairOf([checksumFailure, ...twoClauseFix, checksumPass], checksumFailure.id),
  { fixId: twoClauseFix[1].id, rerunId: checksumPass.id });
const [nextFailure] = chat("exports", "four", "03", "The export checksum check failed again.");
const [nextFix] = chat("exports", "five", "04", "I fixed the export checksum check by reading the final segment.");
const [nextPass] = chat("exports", "six", "05", "The export checksum check passed on rerun.");
const incidents = linkFailureRepairs([checksumFailure, checksumFix, checksumPass, nextFailure, nextFix, nextPass]);
assert.deepEqual(incidents.find(e => e.id === checksumFailure.id).repair, { fixId: checksumFix.id, rerunId: checksumPass.id });
assert.deepEqual(incidents.find(e => e.id === nextFailure.id).repair, { fixId: nextFix.id, rerunId: nextPass.id });
const [jarvis] = extractConversationMemory({ conversationId: "one", title: "Receipts", turns: [{
  turnId: "turn", ordinal: 1, userMessage: { messageId: "result", createdAt: fix.at, text: "Fix: Enable normal wrapping for the receipt footer." },
}] });
assert.equal(jarvis.kind, "worked");
assert.deepEqual(repairOf([failure, jarvis, rerun]), { fixId: jarvis.id, rerunId: rerun.id });

const { completedChatCheck } = require("@/lib/codexforge/brain/learning/chat-outcome-run");
const command = "node scripts/smoke-codexforge-retained-chat-memory.cjs";
function exitReport(id, minute, code, commandLine = command) {
  const receipt = completedChatCheck("exec-" + id, commandLine, code ? "failed" : "completed", code);
  return extractCodexChatMemory("storage", [{ id, turnId: id, at: "2026-11-28T10:" + minute + ":00Z",
    role: "assistant", text: "The suite exited with code " + code + ".", checkRuns: [receipt] }])[0];
}
const exitFailure = exitReport("baseline", "00", 1);
assert.equal(exitFailure.text, "The suite exited with code 1.");
assert.equal(exitFailure.outcomeRunSubject, "retained chat memory");
const [namedFix] = chat("storage", "repair", "02", "I fixed the retained-chat memory regression suite by correcting the storage handle.");
const [namedPass] = chat("storage", "pass", "03", "The retained-chat memory regression suite passed on rerun.");
assert.deepEqual(repairOf([exitFailure, namedFix, namedPass], exitFailure.id), { fixId: namedFix.id, rerunId: namedPass.id });
const exitPass = exitReport("rerun", "03", 0);
assert.deepEqual(repairOf([exitFailure, namedFix, exitPass], exitFailure.id), { fixId: namedFix.id, rerunId: exitPass.id });
const otherPass = exitReport("other", "03", 0, "node scripts/smoke-codexforge-retained-chat-backup.cjs");
assert.equal(repairOf([exitFailure, namedFix, otherPass], exitFailure.id), undefined);
assert.equal(repairOf([exitFailure, namedFix, { ...namedPass, text: "The retained-chat memory backup suite passed on rerun." }], exitFailure.id), undefined);
const repeatedFailure = exitReport("diagnostic", "01", 1);
assert.equal(repairOf([exitFailure, repeatedFailure, namedFix, exitPass], exitFailure.id), undefined);
const [citedFix] = chat("storage", "citation", "02", "I fixed the retained-chat memory regression suite by correcting the storage handle (original run exec-baseline).");
const resolved = [exitFailure, repeatedFailure, citedFix, exitPass];
assert.deepEqual(repairOf(resolved, exitFailure.id), { fixId: citedFix.id, rerunId: exitPass.id });
assert.equal(repairOf(resolved, repeatedFailure.id), undefined);
const { distinctProjectOutcomes } = require("@/lib/codexforge/brain/learning/outcome-identity");
const { outcomeRunSubject, ...legacyExit } = exitFailure;
const previous = { ...legacyExit, relatedDecisionId: "previous" };
const replacement = { ...previous, kind: "decision", id: "replacement", relatedDecisionId: null, supersedesDecisionId: "previous" };
const variant = { ...exitFailure, id: exitFailure.id + ":v-" + "a".repeat(64), relatedDecisionId: replacement.id };
const [reconciled] = distinctProjectOutcomes([previous, variant, replacement]).filter(entry => entry.kind === "did-not-work");
assert.equal(reconciled.id, previous.id);
assert.equal(reconciled.outcomeRunSubject, outcomeRunSubject);
assert.deepEqual(repairOf([reconciled, namedFix, exitPass], previous.id), { fixId: namedFix.id, rerunId: exitPass.id });
const markedId = "646d7307-f452-4bb7-87f8-2a425f22fe14";
const markedFailure = exitReport(markedId, "00", 1);
const applied = "The fixture fix for run `exec-" + markedId + "` moved the archive into the verification directory and preserves the error if saving fails.";
const successful = "The retained-chat memory regression suite passed after the archive correction.";
function reportedFix(body) {
  return extractCodexChatMemory("storage", [{ id: "final", turnId: "final", role: "assistant", at: "2026-11-28T10:03:00Z",
    text: body, checkRuns: [completedChatCheck("exec-verification", command, "completed", 0)] }]);
}
const markedReport = reportedFix(applied + "\n\n" + successful + " Rerun `exec-" + markedId + "` exited with code 0.");
const markedPass = markedReport.find(entry => entry.outcomeRunId === "exec-verification");
const markedFix = markedReport.find(entry => entry.text.startsWith("The fixture fix"));
assert.equal(markedFix.text, applied.replaceAll("`", ""));
assert.equal(markedPass.id, reportedFix(successful)[0].id);
assert.deepEqual(repairOf([markedFailure, ...markedReport], markedFailure.id), { fixId: markedFix.id, rerunId: markedPass.id });
assert.equal(repairOf([markedFailure, ...reportedFix(successful + "\n\n" + applied)], markedFailure.id), undefined);
for (const citation of ["> " + applied, "Examples:\n" + applied, "```\n" + applied + "\n```",
  applied.replace("moved", "might move"), applied.replace("moved", "never moved"),
  applied.replace(markedId, "unverified"), applied.replace("the archive", "`an unrelated command`")]) {
  assert.equal(repairOf([markedFailure, ...reportedFix(citation + "\n\n" + successful)], markedFailure.id), undefined, citation);
}
const mismatch = '**Receipt layout still failed.** The smoke check expects the title to use `whiteSpace: "nowrap"`, but its style uses `whiteSpace: "normal"`.';
function reportedMismatches(request, answer = mismatch) {
  return extractCodexChatMemory("review", [
    { id: "ask", turnId: "run", role: "user", at: "2026-11-28T09:58:00Z", text: request },
    { id: "observed", turnId: "run", role: "assistant", at: "2026-11-28T09:59:00Z", text: answer },
  ]).filter(e => e.kind === "did-not-work" && e.text.includes("whiteSpace: nowrap"));
}
const [diagnostic] = reportedMismatches("Can you rerun the older checks?");
assert(diagnostic);
assert.equal(reportedMismatches("What happened on the rerun?").length, 0);
assert.equal(reportedMismatches("Please do not rerun the check.").length, 0);
assert.equal(reportedMismatches("Please rerun the check.", mismatch.replace("still failed", "never failed")).length, 0);
const sections = extractCodexChatMemory("other", [
  { id: "ask", role: "user", turnId: "fix", at: "2026-11-28T10:00:00Z", text: "Please fix and rerun the receipt layout check." },
  { id: "reply", role: "assistant", turnId: "fix", at: "2026-11-28T10:02:00Z", text:
    "**Receipt layout.** I fixed the stale assertion that required nowrap. It now checks normal wrapping. All 31 assertions passed." },
]);
const sectionFix = sections.find(e => e.text.startsWith("Receipt layout. I fixed"));
const sectionPass = sections.find(e => e.text.startsWith("Receipt layout. All 31"));
assert(sectionFix && sectionPass);
const receipt = { executionId: "exec-receipt-layout", check: "scripts/test-receipt-layout.ps1", passedAssertions: 31,
  at: "2026-11-28T10:01:00.000Z", threadId: "00000000-0000-4000-8000-000000000001", turnId: "00000000-0000-4000-8000-000000000002" };
const measuredPass = { ...sectionPass, outcomeRunId: receipt.executionId, countedRuns: [receipt] };
const browserReceipt = { ...receipt, passedChecks: ["Headless Edge selects the current Juniper CSV option"] };
const browserGate = { ...rerun, id: "selector-gate", text: "The browser tests passed.", outcomeRunId: receipt.executionId,
  countedRuns: [browserReceipt] };
assert.deepEqual(repairOf([edge, optionFix, browserGate], edge.id), { fixId: optionFix.id, rerunId: browserGate.id });
assert.equal(repairOf([edge, optionFix, { ...browserGate, countedRuns: [receipt] }], edge.id), undefined);
assert.equal(repairOf([edge, optionFix, { ...browserGate, countedRuns: [{ ...browserReceipt, at: edge.at }] }], edge.id), undefined);
const sources = [diagnostic, sectionFix, measuredPass];
assert.deepEqual(repairOf(sources, diagnostic.id), { fixId: sectionFix.id, rerunId: sectionPass.id });
assert.equal(repairOf([diagnostic, sectionFix, sectionPass], diagnostic.id), undefined);
assert.equal(repairOf([diagnostic, { ...sectionFix, text: sectionFix.text.replace("nowrap", "ellipsis") }, measuredPass], diagnostic.id), undefined);
assert.equal(repairOf([diagnostic, sectionFix, { ...measuredPass, countedRuns: [{ ...receipt, at: "2026-11-28T09:00:00.000Z" }] }], diagnostic.id), undefined);
assert.equal(repairOf([...sources, ...[sectionFix, measuredPass].map(e => ({ ...e, id: e.id.replace(":reply:", ":second:") }))], diagnostic.id), undefined);
console.log("PASS historical and cross-chat repair links, observed reruns, provenance, ambiguous subjects, versions, order and recaps");

const { parseProjectNoteMemory, linkVerifiedNoteRepairs } = require("@/lib/codexforge/brain/learning/project-note-memory.server");
const label = "Receipt layout wraps at narrow widths";
const gate = { ...measuredPass, countedRuns: [{ ...receipt, passedChecks: [label] }] };
const noteLines = ["## 2026-11-28 — Receipt layout", "Worked: Receipt layout was fixed by enabling normal word wrapping.",
  "Verified repair: " + diagnostic.id + " | " + receipt.executionId + " | " + label];
const [review] = parseProjectNoteMemory(noteLines.join("\n"));
function reviewedLink(evidence) {
  return linkVerifiedNoteRepairs([diagnostic, ...evidence]).find(entry => entry.id === diagnostic.id).repair;
}
assert.deepEqual(reviewedLink([review, gate]), { fixId: review.id, rerunId: gate.id });
assert.equal(diagnostic.repair, undefined);
assert.equal(reviewedLink([review, measuredPass]), undefined, "A passing total does not prove a named assertion");
assert.equal(reviewedLink([review, { ...gate, countedRuns: [{ ...gate.countedRuns[0], at: diagnostic.at }] }]), undefined);
assert.equal(reviewedLink([review, { ...review, id: review.id + "-other" }, gate]), undefined);
assert.equal(reviewedLink([gate, ...parseProjectNoteMemory([...noteLines, noteLines[2]].join("\n"))]), undefined);
assert.equal(reviewedLink([gate, ...parseProjectNoteMemory([noteLines[0], noteLines[1], "> " + noteLines[2]].join("\n"))]), undefined);
console.log("PASS project-note repairs retain the original failure and require an unambiguous named passing execution");
