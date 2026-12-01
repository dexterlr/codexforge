"use strict";

const assert = require("node:assert/strict");
require("./codexforge-brain-runtime.cjs");
const { findSimilarWork, formatSimilarWorkReminder } = require("@/lib/codexforge/brain/learning/similar-work");
const { formatContext } = require("@/lib/codexforge/brain/learning/startup-context.server");

function report(id, kind, text, sourceId, day, extra = {}) {
  return { id, kind, text, sourceType: "codex-chat", sourceLabel: "Assistant report", sourceId,
    at: `2026-11-${day}T10:00:00Z`, relatedDecisionId: null, ...extra };
}
const failed = report("failure", "did-not-work", "The lunar parcel importer failed on a split manifest.", "original", 20,
  { repair: { fixId: "fix", rerunId: "rerun" } });
const fix = report("fix", "worked", "Adding an advisory lock fixed the importer race.", "repair-chat", 21);
const rerun = report("rerun", "worked", "The split manifest rerun passed on all eight parcels.", "verification-chat", 22);
const rows = [rerun, failed, fix];
for (const question of ["Review the lunar parcel importer.", "Why was the advisory lock needed?", "Review the split manifest."]) {
  const match = findSimilarWork(rows, question);
  assert.equal(match.length, 1);
  assert.deepEqual(match[0].outcomes.map(({ entry }) => entry.id), ["failure", "fix", "rerun"]);
  assert.equal(formatSimilarWorkReminder(match), formatSimilarWorkReminder(findSimilarWork([...rows].reverse(), question)));
}
function paired(text) {
  for (const [label, entry] of [["Original failure", failed], ["Reported fix", fix], ["Passing rerun", rerun]]) {
    assert(text.split("\n").some(line => line.includes(label + " (") && line.includes(entry.at.slice(0, 10)) &&
      line.endsWith(JSON.stringify(entry.text))), label + " attribution missing");
    assert.equal(text.split(JSON.stringify(entry.text)).length, 2, "Repeated evidence from " + entry.id);
  }
}
const prompt = "Review the lunar parcel importer.";
paired(formatSimilarWorkReminder(findSimilarWork(rows, prompt)));
paired(formatContext(rows));
// A question about the failure alone should surface the command that verified its fix.
const receipt = {
  executionId: "exec-importer-repair", threadId: "54fe520a-4545-4ead-8474-1f235dedb8a5",
  turnId: "fd0cdbb8-81da-496b-8bc2-1b4b26c7e0f4", at: "2026-11-22T09:58:00.000Z",
  check: "scripts/test-importer.ps1", passedAssertions: 37,
};
const verified = { ...rerun, outcomeRunId: receipt.executionId, countedRuns: [receipt] };
const receiptRows = [failed, fix, verified];
const startupRepair = formatContext(receiptRows).split("- Linked repair\n")[1].split("\n- ")[0];
const topicRepair = formatSimilarWorkReminder(findSimilarWork(receiptRows, prompt));
for (const output of [startupRepair, topicRepair]) {
  assert(output.includes(rerun.text) && output.includes("09:58:00 UTC · 37 assertions passed · exec-importer-repair"));
}
const staleReceipt = { ...verified, outcomeRunId: "exec-unrelated" };
const staleRepair = formatSimilarWorkReminder(findSimilarWork([failed, fix, staleReceipt], prompt));
assert(!staleRepair.includes(receipt.executionId), "An unmatched execution was shown as the repair verification");
// Reproducing a previously reported failure identifies the precise assertion that the fix verified.
const genericFailure = { ...failed, id: "generic-failure", text: "An older lunar parcel importer check failed." };
const reproduced = { ...failed, id: "reproduced", at: "2026-11-21T08:00:00Z",
  text: "The lunar parcel importer failed when the manifest was split during concurrent writes." };
const sharedFix = { ...fix, text: "Adding an advisory lock fixed the lunar parcel importer race on a split manifest." };
const sameRepair = [genericFailure, reproduced, sharedFix, verified];
const targeted = findSimilarWork(sameRepair, "Which failure did the split manifest fix address in the lunar parcel importer?");
assert.equal(targeted[0].repair?.outcomes[0].entry.id, reproduced.id);
const mostRecent = [23, 24].flatMap(day => {
  const laterFail = report("fail-" + day, "did-not-work", "The import preview stalled.", "later", day,
    { repair: { fixId: "fix-" + day, rerunId: "pass-" + day } });
  return [laterFail, report("fix-" + day, "worked", "Refreshing the import preview fixed it.", "later", day),
    report("pass-" + day, "worked", "The preview passed on rerun.", "later", day)];
});
const currentBriefing = formatContext([...sameRepair, ...mostRecent]);
assert(currentBriefing.split("- Linked repair\n").some(block => {
  const repair = block.split("\n- ")[0];
  return repair.includes(reproduced.text) && repair.includes(receipt.executionId);
}));
const original = { ...failed, id: "joint", repair: undefined, text: "Two checks flagged the lunar parcel importer and the manifest formatter." };
const scoped = { ...failed, originalFailureId: original.id };
const scopedRows = [original, scoped, fix, rerun];
for (const output of [formatSimilarWorkReminder(findSimilarWork(scopedRows, prompt)), formatContext(scopedRows)]) {
  const originalLine = output.split("\n").find(line => line.includes("Original failure ("));
  assert(originalLine?.endsWith(JSON.stringify(original.text)), "Quote the original chat report for a derived failure");
}
const excludeSource = formatSimilarWorkReminder(findSimilarWork(rows, prompt, rerun.sourceId));
assert(!excludeSource.includes(rerun.text) && !excludeSource.includes("Reported fix ("));
const competing = report("other-failure", "did-not-work", "The lunar parcel importer and harbor checkpoint loader checks failed.", "other", 20,
  { repair: { fixId: "other-fix", rerunId: "other-rerun" } });
const otherFix = report("other-fix", "worked", "Deferring the harbor checkpoint read fixed the crash.", "other", 23);
const otherRerun = report("other-rerun", "worked", "The harbor checkpoint check passed on rerun.", "other", 24);
const namedFix = { ...fix, text: "Adding an advisory lock fixed the lunar parcel importer race." };
const laterNote = report("later-note", "worked", "The lunar parcel importer passed another check.", "notes", 25,
  { sourceType: "project-note" });
const specific = findSimilarWork([competing, otherFix, otherRerun, laterNote, failed, namedFix, rerun],
  "I’m revisiting the lunar parcel importer. What changed and what happened when it was checked again? Use only your opening context.");
assert.deepEqual(specific.map(match => match.repair?.outcomes[0].entry.id), [failed.id]);
const noteSource = { sourceType: "project-note", sourceLabel: "Parcel rerun" };
const noteDecision = report("note-decision", "decision", "Fix the lunar parcel importer split manifest handling.", "notes", 19,
  { ...noteSource, workedReportIds: ["cited"] });
const notePass = report("note-pass", "worked", "At 14:31 UTC the first full lunar parcel rerun passed eight assertions, including two parcel-count checks.", "notes", 19,
  { ...noteSource, relatedDecisionId: noteDecision.id });
const citedPass = report("cited", "worked", "The lunar parcel importer passed eight assertions.", "verification", 23, { relatedDecisionId: noteDecision.id });
const noteRows = [...rows, noteDecision, notePass, citedPass];
const citation = "original report cited by the project note, report recorded at 2026-11-23 10:00:00 UTC";
for (const question of ["Which sources establish the time and count of the first lunar parcel importer rerun?",
  "What happened in the lunar parcel rerun at 14:31?"]) {
  const output = formatSimilarWorkReminder(findSimilarWork(noteRows, question));
  assert(output.split("\n").some(line => line.startsWith("Worked (project notes,") && line.endsWith(JSON.stringify(notePass.text))));
  assert(output.split("\n").some(line => line.startsWith("Worked (Codex assistant report,") && line.includes(citation) && line.endsWith(JSON.stringify(citedPass.text))));
  assert(!output.includes(fix.text), "A source question gained a repair with no requested additional detail");
}
const otherDecision = report("ledger-decision", "decision", "Verify lunar parcel tax ledger reconciliation with signed account balances.", "ledger", 25);
const otherPass = report("ledger-pass", "worked", "Signed account balances matched the lunar parcel tax ledger.", "ledger", 25, { relatedDecisionId: otherDecision.id });
const otherTopic = findSimilarWork([...noteRows, otherDecision, otherPass],
  "What evidence supports lunar parcel tax ledger reconciliation with signed account balances?");
assert.equal(otherTopic[0].decision.id, otherDecision.id, "An incidental note match displaced the requested source");
const crowded = noteRows.concat(Array.from({ length: 100 }, (_, i) =>
  report("recent-" + i, "decision", ("Review the independent ledger entry " + i).padEnd(420, "x"), "new-chat", 25)));
const startup = formatContext(crowded);
assert(Buffer.byteLength(startup) <= 12 * 1024);
assert(startup.split("\n").some(line => line.includes("Worked (Project notes,") && line.endsWith(JSON.stringify(notePass.text))));
assert(startup.split("\n").some(line => line.includes("Worked (Codex chat, Assistant report,") && line.includes(citation) && line.endsWith(JSON.stringify(citedPass.text))));
const unsafe = [failed, fix, { ...rerun, text: "Rerun passed using password=fixture-private." }];
for (const text of [formatContext(unsafe), formatSimilarWorkReminder(findSimilarWork(unsafe, prompt))]) {
  assert(!text.includes("Passing rerun (") && !text.includes("fixture-private"));
}

const combined = { ...fix, text: "Adding an advisory lock fixed the importer race and the rerun passed." };
const together = [{ ...failed, repair: { fixId: combined.id, rerunId: combined.id } }, combined];
for (const text of [formatContext(together), formatSimilarWorkReminder(findSimilarWork(together, prompt))]) {
  assert(text.includes("Fix and passing rerun ("));
  assert.equal(text.split(JSON.stringify(combined.text)).length, 2);
}
const old = report("old", "decision", "Use a shared folder for the lunar parcel importer.", "setup", 19,
  { supersededByDecisionId: "current" });
const current = report("current", "decision", "Use a queue for the lunar parcel importer.", "review", 24,
  { supersedesDecisionId: old.id });
const history = [current, old, ...rows.map(entry => ({ ...entry, relatedDecisionId: old.id }))];
const previous = formatSimilarWorkReminder(findSimilarWork(history, prompt));
for (const text of [previous, formatContext(history)]) {
  assert(text.includes(current.text) && text.includes("Earlier version only — Original failure ("));
  assert(text.includes("Earlier version only — Passing rerun ("));
}
console.log("PASS repair recall from failure, fix, or rerun; complete cross-chat sources, actual decision versions, combined reports and exclusion rules");
