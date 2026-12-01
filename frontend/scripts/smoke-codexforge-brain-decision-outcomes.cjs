"use strict";

const assert = require("node:assert/strict");
require("./codexforge-brain-runtime.cjs");
const { extractCodexChatMemory } = require("@/lib/codexforge/brain/learning/project-learning");
const { summarizeDecisionOutcomes } = require("@/lib/codexforge/brain/learning/decision-outcome-summary");
const { formatContext } = require("@/lib/codexforge/brain/learning/startup-context.server");
const { findSimilarWork, formatSimilarWorkReminder } = require("@/lib/codexforge/brain/learning/similar-work");

const thread = "76eb40f5-945e-498c-b56b-d93d37ff4147";
const texts = [
  "We decided to use SQLite for exports.",
  "The SQLite export tests passed. The SQLite import tests passed. The SQLite migration failed.",
  "The SQLite export tests passed.",
];
const [decision, success, secondClause, failure, independent] = extractCodexChatMemory(thread, texts.map((text, i) => ({
  turnId: String(i), id: String(i), role: "user", at: new Date(Date.UTC(2026, 10, 28, 10, i)).toISOString(), text,
})));
assert.ok([success, secondClause, failure, independent].every(entry => entry.relatedDecisionId === decision.id));
const edited = { ...success, id: success.id + ":v-" + "a".repeat(64), text: "The SQLite export checks passed." };
const evidence = [decision, success, secondClause, failure, independent, edited, independent];
const mixed = summarizeDecisionOutcomes(evidence).get(decision.id);
assert.deepEqual(mixed, {
  status: "mixed", worked: 3, didNotWork: 1, sourceReports: 2, latestWorked: independent, latestDidNotWork: failure,
});
assert.deepEqual(summarizeDecisionOutcomes([...evidence].reverse()).get(decision.id), mixed);

const current = { ...decision, id: "brain-review:replacement", sourceType: "brain-review", supersedesDecisionId: decision.id };
const old = { ...decision, supersededByDecisionId: current.id };
const unresolved = { ...decision, id: "unresolved", unresolvedDecisionChange: true };
const unrelated = { ...success, id: "standalone", relatedDecisionId: null };
const missing = { ...failure, id: "dangling", relatedDecisionId: "unknown-decision" };
const jarvis = {
  ...success, sourceType: "jarvis", sourceId: "chat", id: "jarvis:chat:first:0", relatedDecisionId: current.id,
};
const history = [current, old, decision, ...evidence.slice(1), unresolved, unrelated, missing,
  { ...success, id: "unclear-result", relatedDecisionId: unresolved.id }];
const untouched = summarizeDecisionOutcomes(history);
assert.equal(untouched.size, 1);
assert.deepEqual(untouched.get(current.id), {
  status: "untried", worked: 0, didNotWork: 0, sourceReports: 0, latestWorked: null, latestDidNotWork: null,
});
const worked = summarizeDecisionOutcomes([...history, jarvis, { ...jarvis, id: "jarvis:chat:first:1" }]).get(current.id);
assert.equal(worked.status, "worked");
assert.equal(worked.worked, 1);
assert.equal(worked.sourceReports, 1);
const events = ["1", "2"].map(id => ({
  ...failure, relatedDecisionId: current.id, sourceType: "creator", sourceId: "id", id: "creator:id:" + id,
}));
const failed = summarizeDecisionOutcomes([...history, ...events, events[0]]).get(current.id);
assert.equal(failed.status, "did-not-work");
assert.equal(failed.didNotWork, 2);
assert.equal(failed.sourceReports, 2);
assert.equal(summarizeDecisionOutcomes([]).size, 0);
console.log("PASS current decision summaries count distinct checks, retain independent events and respect decision versions");

const newerFailure = { ...failure, id: "codex-chat:" + thread + ":user:retest:0",
  at: "2026-11-28T11:03:00Z", text: "A second check failed on reconnect." };
const revisedClause = { ...newerFailure, id: newerFailure.id + ":v-" + "a".repeat(64),
  at: "2026-11-28T11:02:00Z", text: "A previous wording of the same report failed." };
const repeatedText = { ...newerFailure, id: "codex-chat:" + thread + ":user:repeat:0",
  at: "2026-11-28T11:01:00Z", text: "A SECOND CHECK   FAILED ON RECONNECT!" };
const startupEntries = [decision, success, newerFailure, revisedClause, repeatedText];
const briefing = formatContext([...startupEntries, failure]);
for (const report of [success, failure, newerFailure]) assert(briefing.includes(JSON.stringify(report.text)));
for (const duplicate of [revisedClause, repeatedText]) assert(!briefing.includes(JSON.stringify(duplicate.text)));
assert.equal(briefing, formatContext([failure, ...startupEntries].reverse()));

const manyDecisions = Array.from({ length: 60 }, (_, index) => ({
  ...decision, id: "decision-" + index, text: "Review item " + index + " " + "ü".repeat(220),
}));
const longFailure = { ...failure, text: "The older check failed " + "界".repeat(440) };
const primary = formatContext([...startupEntries, ...manyDecisions]);
const bounded = formatContext([...startupEntries, ...manyDecisions, longFailure]);
assert.deepEqual(bounded.match(/^- Decision .*$/gmu), primary.match(/^- Decision .*$/gmu));
assert(Buffer.byteLength(bounded) <= 12 * 1024);
assert(!bounded.includes(longFailure.text));
console.log("PASS startup quotes a second distinct failure without displacing primary evidence or exceeding the UTF-8 byte limit");

const { distinctProjectOutcomes } = require("@/lib/codexforge/brain/learning/outcome-identity");
const { recallableProjectEntries } = require("@/lib/codexforge/brain/learning/chat-table-evidence");
const revisedManifest = { ...decision, id: `codex-chat:${thread}:user:revision:0`,
  text: "Use JSONL for the parcel manifest.", at: "2026-11-28T10:01:00.000Z", supersedesDecisionId: decision.id };
const previousManifest = { ...decision, text: "Use CSV for the parcel manifest.", supersededByDecisionId: revisedManifest.id };
const retrospective = { ...failure, text: "The previous parcel manifest scan test failed.", at: "2026-11-28T10:02:00.000Z" };
const replayedRetrospective = { ...retrospective, id: retrospective.id + ":v-" + "b".repeat(64), relatedDecisionId: revisedManifest.id };
const retrospectiveFeed = recallableProjectEntries([previousManifest, revisedManifest, retrospective, replayedRetrospective]);
assert.deepEqual(retrospectiveFeed.filter(entry => entry.kind !== "decision"), [retrospective],
  "Replaying a clause that explicitly describes the prior check must keep its original decision link");
const secondChat = "71324bf1-5963-491f-92f1-c6ee369260a4";
function otherChatReport(message, at, extras = {}) {
  return { ...success, sourceId: secondChat, id: `codex-chat:${secondChat}:assistant:${message}:0`,
    sourceLabel: "Assistant report", at, ...extras };
}
const otherChatEcho = otherChatReport("recap", "2026-11-28T13:00:00.000Z", {
  text: "What worked: THE SQLITE EXPORT TESTS PASSED!", relatedDecisionId: null,
});
const actualRerun = otherChatReport("rerun", "2026-11-28T13:02:00.000Z", { outcomeRunId: "check-42" });
const sameRerun = otherChatReport("repeat", "2026-11-28T13:05:00.000Z", { outcomeRunId: "check-42" });
const importRerun = { ...actualRerun, id: actualRerun.id.replace(":0", ":2"), text: secondClause.text };
const failedRerun = { ...actualRerun, id: actualRerun.id.replace(":0", ":1"), kind: "did-not-work", text: failure.text };
const records = [sameRerun, failedRerun, otherChatEcho, success, failure, actualRerun, importRerun, decision];
for (const ordered of [records, [...records].reverse()]) {
  const feed = recallableProjectEntries(ordered);
  assert.deepEqual(new Set(feed.map(e => e.id)), new Set([success.id, failure.id, decision.id, actualRerun.id, importRerun.id, failedRerun.id]));
  assert.deepEqual(summarizeDecisionOutcomes(ordered).get(decision.id), {
    status: "mixed", worked: 3, didNotWork: 2, sourceReports: 2, latestWorked: importRerun, latestDidNotWork: failedRerun,
  });
}
const distinctScope = { ...otherChatEcho, relatedDecisionId: "decision-for-another-project-setting" };
assert.equal(distinctProjectOutcomes([success, distinctScope]).length, 2);
const genericResult = { ...success, relatedDecisionId: null, text: "The checks passed." };
assert.equal(distinctProjectOutcomes([genericResult, { ...otherChatEcho, text: genericResult.text }]).length, 2);
console.log("PASS a cross-chat recap adds no outcome, and an attested rerun counts each distinct check once");

const noteDecision = { ...decision, sourceType: "project-note", id: "project-note:decision", workedReportIds: ["original-chat-report"] };
const firstRun = "The first full Decision Log smoke rerun after the fix, at 17:07 UTC, passed all 227 assertions.";
const note = { ...success, sourceType: "project-note", id: "project-note:result", relatedDecisionId: noteDecision.id,
  at: "2026-11-28T00:00:00.000Z", text: firstRun + " Three checked how the shared heading wrapped." };
const echoes = [
  "The project note ties 17:07 UTC to the first full smoke rerun, when all 227 assertions passed, including three about the heading.",
  "Only the project note ties the 227 passes to the first full rerun after the fix at 17:07 UTC.",
  "According to the project note, the heading smoke tests passed.",
  "According to the note, the heading smoke tests passed.",
  "The note records that all heading checks passed on rerun.",
];
const oldEchoes = [firstRun, ...echoes].map((text, i) => otherChatReport("note-echo-" + i, actualRerun.at, {
  text, relatedDecisionId: i === 0 ? null : noteDecision.id,
}));
const cited = { ...oldEchoes[0], id: "original-chat-report", relatedDecisionId: noteDecision.id };
const fresh = { ...actualRerun, relatedDecisionId: noteDecision.id, text: firstRun };
const beforeNote = { ...oldEchoes[0], id: "earlier-observation", at: "2026-11-27T10:00:00.000Z" };
const preserved = [noteDecision, note, cited, fresh, beforeNote];
for (const project of [[...preserved, ...oldEchoes], [...oldEchoes, ...preserved].reverse()]) {
  assert.deepEqual(new Set(recallableProjectEntries(project).map(e => e.id)), new Set(preserved.map(e => e.id)));
  assert.equal(summarizeDecisionOutcomes(project).get(noteDecision.id).worked, 3);
}
assert.deepEqual(recallableProjectEntries(oldEchoes.slice(1)), [], "An explicit attribution also survives a chat-only read");
function noteTurn(question, reply) {
  return extractCodexChatMemory(thread, [question, reply].map((text, i) => ({
    text, id: String(i), turnId: "note", role: i ? "assistant" : "user", at: actualRerun.at,
  }))).filter(e => e.kind !== "decision");
}
for (const question of [
  "Does the opening memory tie the Chrome checks to that first rerun or report them separately?",
  "Using only the chat reports in your opening memory, what can you say about that rerun?",
  "Does the chat report independently confirm those details, or is it repeating the project note?",
]) assert.deepEqual(noteTurn(question, firstRun), [], question);
const work = "Rerun the Decision Log smoke test and report the saved note too.";
assert.deepEqual(noteTurn(work, echoes.join(" ")), []);
assert.deepEqual(noteTurn(work, "The project note says the export check passed and the import check failed."), []);
const check = "I reran the project note parser tests and they passed.";
const observed = noteTurn(work, echoes[0] + " " + check);
assert.equal(observed.length, 1);
assert.equal(observed[0].text, check);
assert.ok(observed[0].outcomeRunId);
assert.deepEqual(noteTurn(work, "The project note records an earlier pass, but " + check), observed);
const headed = noteTurn(work, "From the project note:\n\nThe heading smoke tests passed.\nThe export check failed.\n\nThe note importer tests passed.");
assert.deepEqual(headed.map(e => e.text), ["The note importer tests passed."]);
console.log("PASS project-note recaps add no evidence on capture or replay, while earlier, cited and freshly executed observations survive");

const csv = { ...current, text: "Use CSV for the Juniper recall fixture." };
const jsonl = { ...old, text: "Use JSONL for the Juniper recall fixture." };
const label = { ...jarvis, text: "The Juniper recall fixture CSV parser passed the quoted fruit label check and preserved the embedded comma." };
const trailing = { ...jarvis, id: "jarvis:chat:first:1", text: "The Juniper recall fixture CSV parser passed the trailing comma check and returned an empty last field." };
const earlierLabel = { ...success, text: "The JSONL parser passed the embedded comma test." };
const earlierTrailing = { ...failure, text: "The JSONL parser failed the trailing comma test." };
const versions = [csv, jsonl, earlierLabel, earlierTrailing, label, trailing];
const csvSummary = summarizeDecisionOutcomes(versions).get(csv.id);
assert.deepEqual([csvSummary.worked, csvSummary.didNotWork, csvSummary.sourceReports], [2, 0, 1]);
const versioned = formatContext([...versions, ...manyDecisions]);
const currentBlock = versioned.split("  - Earlier version only")[0];
assert.match(currentBlock, /^  Reported outcomes: 2 passing checks from 1 report\.$/mu);
assertReportId(currentBlock, label, "jarvis:chat:first");
assertReportId(currentBlock, trailing, "jarvis:chat:first");
assert(!currentBlock.includes(earlierLabel.text) && !currentBlock.includes(earlierTrailing.text));
assert([earlierLabel, earlierTrailing].every(entry =>
  versioned.split("\n").some(line => line.includes("Earlier version only") && line.includes(JSON.stringify(entry.text)))));
for (const entry of [earlierLabel, earlierTrailing]) {
  assertReportId(versioned, entry, `codex-chat:${thread}:user:1`);
}
assert(Buffer.byteLength(versioned) <= 12 * 1024);

const countQuestion = "How many checks passed for the current Juniper recall fixture decision?";
const versionMatches = findSimilarWork(versions, countQuestion);
assert.deepEqual(versionMatches.map(group => group.decision.id), [csv.id]);
assert.deepEqual(versionMatches[0].outcomes.map(({ entry, decision }) => [entry.id, decision.id]), [
  [label.id, csv.id], [trailing.id, csv.id], [earlierLabel.id, jsonl.id], [earlierTrailing.id, jsonl.id],
]);
const [currentSection, earlierSection] = formatSimilarWorkReminder(versionMatches).split("\nEarlier decision (");
assert(currentSection.includes(csv.text) && currentSection.includes(label.text) && currentSection.includes(trailing.text));
assert.match(currentSection, /^Current decision outcomes: 2 passing checks from 1 report\.$/mu);
function assertReportId(reminder, check, expectedId) {
  const line = reminder.split("\n").find(line => line.includes(JSON.stringify(check.text)));
  assert.ok(line, `Missing check: ${check.text}`);
  assert.equal(/Report ID: ([^\s)\]]+)/u.exec(line)?.[1], expectedId, `Wrong source report ID for ${check.text}`);
}
assertReportId(currentSection, label, "jarvis:chat:first");
assertReportId(currentSection, trailing, "jarvis:chat:first");
assert(earlierSection.includes(jsonl.text) && earlierSection.includes(earlierLabel.text) && earlierSection.includes(earlierTrailing.text));
assert(!earlierSection.includes("jarvis:chat:first"), "The CSV source report ID was attributed to the JSONL checks");
assert.equal((earlierSection.match(/Earlier version only/g) || []).length, 2);

const kestrel = { ...decision, id: "kestrel", sourceType: "jarvis", sourceId: "other", text: "We decided to use CSV for the Kestrel parser verification fixture." };
const lookup = { ...decision, id: "lookup",
  text: "Make the opening Brain lookup show the shared report ID for both passing Juniper CSV checks, then verify it in a new chat." };
const competing = [...versions, kestrel, lookup,
  { ...label, id: "jarvis:other:result:0", sourceId: kestrel.sourceId, relatedDecisionId: kestrel.id, text: "The Kestrel CSV parser passed the quoted fruit label check." },
  { ...trailing, id: "jarvis:other:result:1", sourceId: kestrel.sourceId, relatedDecisionId: kestrel.id, text: "The Kestrel CSV parser passed the trailing comma check." },
  { ...success, id: "lookup-passed", relatedDecisionId: lookup.id, text: "The opening lookup showed two passing Juniper CSV checks in one report." },
];
for (const question of [
  "For the current Juniper recall fixture decision, did the two CSV parser checks come from one report or separate reports? Give each check and the exact report ID shown beside it in the opening Brain lookup.",
  "Can you tell from the startup notes and opening lookup whether the two Juniper CSV checks passed in one report or two separate reports?",
  "does the opening memory give the shared report ID for both Juniper CSV checks? if so, what is it? keep it brief, no tools.",
]) {
  const primary = findSimilarWork(competing, question)[0];
  assert.equal(primary?.decision.id, csv.id, question);
  const report = formatSimilarWorkReminder([primary]);
  assertReportId(report, label, "jarvis:chat:first");
  assertReportId(report, trailing, "jarvis:chat:first");
}
const ordinary = findSimilarWork(versions, "Review the Juniper recall fixture.");
assert.match(formatSimilarWorkReminder(ordinary), /^Current decision outcomes: 2 passing checks from 1 report\.$/mu,
  "An ordinary first-turn lookup should distinguish the two current checks from their single report");
// Only two current successes are quoted. The tally still includes every distinct, directly linked check.
const extra = { ...label, id: "jarvis:chat:first:2", text: "The CSV parser accepted a blank record." };
const more = findSimilarWork([...versions, extra], countQuestion);
assert.equal(more[0].outcomes.filter(report => report.decision.id === csv.id).length, 2);
assert.match(formatSimilarWorkReminder(more), /^Current decision outcomes: 3 passing checks from 1 report\.$/mu);
const independentFailure = { ...trailing, id: "jarvis:chat:rerun:0", kind: "did-not-work", text: "The parser failed on a truncated quote." };
const mixedReminder = findSimilarWork([...versions, independentFailure], countQuestion);
const mixedText = formatSimilarWorkReminder(mixedReminder);
assert.match(mixedText, /^Current decision outcomes: 2 passing checks and 1 failing check from 2 reports\.$/mu);
assertReportId(mixedText, independentFailure, "jarvis:chat:rerun");
console.log("PASS startup and first-turn recall show current check and report counts together, including when the display limits quotes");
