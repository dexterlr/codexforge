"use strict";

const assert = require("node:assert/strict");
require("./codexforge-brain-runtime.cjs");
const { findSimilarWork, formatSimilarWorkReminder } = require("@/lib/codexforge/brain/learning/similar-work");
const { formatContext } = require("@/lib/codexforge/brain/learning/startup-context.server");

function entry(id, kind, text, extra = {}) {
  return { id, kind, text, sourceId: "recorded-chat", sourceType: "codex-chat", sourceLabel: "Assistant report",
    at: "2026-11-28T15:00:00.000Z", relatedDecisionId: "d", ...extra };
}
const decision = entry("d", "decision", "Repair both invoice import checks.", { relatedDecisionId: null });
const date = entry("date", "did-not-work", "The invoice import rejected ISO dates.", { repair: { fixId: "parser", rerunId: "pass" } });
const currency = entry("currency", "did-not-work", "The invoice import rounded currency totals.", { repair: { fixId: "cents", rerunId: "pass" } });
const parser = entry("parser", "worked", "Parsing ISO dates in UTC fixed the date validation.");
const cents = entry("cents", "worked", "Summing integer cents fixed currency rounding.");
const pass = entry("pass", "worked", "Both invoice import regression checks passed on rerun.");
const rows = [decision, date, currency, parser, cents, pass];
const question = "Which fixes and passing reruns link to the ISO dates and currency rounding failures?";
const reminder = findSimilarWork(rows, question);
assert.equal(reminder.length, 2);
assert.deepEqual(new Set(reminder.map(r => r.repair?.outcomes.map(({ entry }) => entry.id).join("/"))),
  new Set(["date/parser/pass", "currency/cents/pass"]));
for (const group of reminder) {
  const block = formatSimilarWorkReminder([group]);
  for (const step of group.repair.outcomes) assert(block.includes(step.role + " (") && block.includes(JSON.stringify(step.entry.text)));
}
assert.deepEqual(reminder, findSimilarWork(rows.toReversed(), question));
assert.deepEqual(new Set(findSimilarWork(rows, "Review how the invoice import handles ISO dates and currency rounding.")
  .map(group => group.repair?.outcomes[0].entry.id)), new Set(["date", "currency"]));
const startup = formatContext(rows);
assert.equal(startup.split("- Linked repair\n").length - 1, 2);
for (const { repair } of reminder) {
  assert(startup.split("- Linked repair\n").some(block =>
    repair.outcomes.every(step => block.includes(step.role + " (") && block.includes(JSON.stringify(step.entry.text)))));
}
assert.equal(findSimilarWork(rows, question, "recorded-chat").length, 0);
const missing = findSimilarWork(rows.filter(r => r.id !== "pass"), question);
assert(!missing.some(group => group.repair), "A missing rerun produced a verified chain");
console.log("PASS distinct chat repair histories retain their own fixes and a shared passing rerun");

// A fresh chat can receive startup notes without firing a per-prompt lookup.
// Use a different fixture name and a competing repair to exercise topic selection.
const report = "The Alder TSV test passed.";
const original = entry("codex-chat:first:assistant:original:0", "worked", report,
  { sourceId: "first", relatedDecisionId: null, at: "2026-11-28T17:05:00.000Z" });
const recap = { ...original, id: "codex-chat:next:assistant:recap:0", sourceId: "next", at: "2026-11-28T17:20:00.000Z" };
const rerun = { ...recap, id: "codex-chat:next:assistant:rerun:0", outcomeRunId: "exec-alder-verification", at: "2026-11-28T17:22:00.000Z" };
const history = [...rows, original, recap, rerun];
const startupNotes = formatContext(history);
const topicReminder = formatSimilarWorkReminder(findSimilarWork(history, "What does the Brain remember about Alder?"));
for (const opening of [startupNotes, topicReminder]) {
  assert.match(opening, /(?:repeat(?:ed report)?|recap)[^\n]*\b0 (?:new )?results/iu, opening);
  assert.match(opening, /rerun[^\n]*\b1 (?:new )?result/iu, opening);
  assert(opening.includes(rerun.outcomeRunId) && opening.includes(report), opening);
}
const invoiceReminder = formatSimilarWorkReminder(findSimilarWork(history, question));
assert(!invoiceReminder.includes(rerun.outcomeRunId), "An unrelated repair request received the Alder execution");
for (const incomplete of [[original, recap], [original, rerun]]) {
  const notes = formatContext(incomplete);
  assert(!(/(?:repeat(?:ed report)?|recap)[^\n]*\b0 (?:new )?results/iu.test(notes) &&
    /rerun[^\n]*\b1 (?:new )?result/iu.test(notes)), "Startup notes supplied evidence for a missing turn");
}
console.log("PASS startup notes and a topic-only opening preserve the recap and executed rerun counts");
