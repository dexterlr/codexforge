"use strict";

const assert = require("node:assert/strict");
require("./codexforge-brain-runtime.cjs");
const { extractCodexChatMemory, extractConversationMemory } = require("@/lib/codexforge/brain/learning/project-learning");

const base = Date.parse("2026-11-26T09:00:00.000Z");
function chat(prompts, source = "source", offset = 0) {
  return extractCodexChatMemory(source, prompts.map((value, i) => ({
    role: Array.isArray(value) ? "assistant" : "user", text: Array.isArray(value) ? value[0] : value,
    id: String(i), turnId: String(i), at: new Date(base + offset + i).toISOString(),
  })));
}

const [old, correction, outcome] = chat(["We decided to use SQLite for exports.", "Actually, let’s go with Postgres instead.", "The Postgres tests passed."]);
assert.equal(correction.changeContextId, old.id, "A committed correction must retain its immediate conversational antecedent");
const { parseDecisionChange, resolveDecisionChangeTarget, replacementDecisionText } = require("@/lib/codexforge/brain/learning/decision-change");
const findDecisionChangeTarget = (entry, candidates) => resolveDecisionChangeTarget(entry, candidates).target;
assert.equal(outcome.relatedDecisionId, correction.id);
assert.equal(findDecisionChangeTarget(correction, [old])?.id, old.id);
assert.equal(replacementDecisionText(parseDecisionChange(correction.text), old), "Use Postgres for exports.");

const [other] = chat(["We decided to use SQLite for analytics."], "other");
for (const text of [
  "Use Postgres instead of SQLite for exports.", "Actually, use Postgres for exports.",
  "For exports, replace SQLite with Postgres.", "Let's switch the export database from SQLite to Postgres.",
  "Change of plan: let's use Postgres for exports instead.", "Use Postgres for exports, not SQLite.",
  "We’re switching from SQLite to Postgres for exports.", "We changed our minds, let’s use Postgres for exports.",
  "Can you switch the export database from SQLite to Postgres",
]) {
  const [entry] = chat([text], "new", 50);
  assert(entry, text);
  assert.equal(findDecisionChangeTarget(entry, [old, other])?.id, old.id, text);
  assert.match(parseDecisionChange(text).replacementText, /Postgres/i);
  assert.doesNotMatch(parseDecisionChange(text).replacementText, /SQLite/i);
}
const [unscoped] = chat(["Use Postgres instead of SQLite."], "new", 50);
assert.equal(findDecisionChangeTarget(unscoped, [old, other]), null);
const [focused, focusedChange] = chat([old.text, "Use Postgres instead of SQLite."], "focus", 10);
assert.equal(findDecisionChangeTarget(focusedChange, [focused, other])?.id, focused.id);
assert.equal(findDecisionChangeTarget(unscoped, [{ ...old, supersededByDecisionId: "manual" }]), null);
assert.equal(findDecisionChangeTarget(unscoped, [{ ...old, at: unscoped.at }]), null);
const [different] = chat(["Replace SQLite with Postgres for analytics."], "new", 50);
assert.equal(findDecisionChangeTarget(different, [old]), null);
const [former, revised, newerResult, earlierResult] = chat(["We decided to use amber labels for dispatch.",
  "Actually, use blue labels instead of amber labels for dispatch.", "The blue labels for dispatch passed.",
  "The amber labels for dispatch failed."]);
assert.equal(newerResult.relatedDecisionId, revised.id);
assert.equal(earlierResult.relatedDecisionId, former.id);
const [distinctChoice] = chat(["Actually, use a bicycle for dispatch."], "second", 60);
assert.equal(findDecisionChangeTarget(distinctChoice, [former]), null);

// A committed "make that ..." refers to the choice under discussion. The
// operator need not repeat the superseded value, its scope, or a replacement verb.
const parcelChoice = "We decided to use willow tags for parcel sorting.";
const mapleCorrection = "Actually, make that maple tags.";
for (const revision of [mapleCorrection, "On second thought, let’s make it maple tags."]) {
  const entries = chat([parcelChoice,
    "The willow tags sorting check passed.", "The willow tags scan test failed.",
    revision, "The maple tags sorting check passed.", "The maple tags scan test failed.",
  ]);
  const [original] = entries;
  const changed = entries.find(entry => entry.kind === "decision" && entry.text === revision);
  assert.equal(changed?.changeContextId, original.id, "Missing conversational correction: " + revision);
  assert.equal(findDecisionChangeTarget(changed, [original])?.id, original.id);
  assert.equal(replacementDecisionText(parseDecisionChange(revision), original), "Use maple tags for parcel sorting.");
  for (const [decision, value] of [[original, "willow"], [changed, "maple"]]) {
    const reports = entries.filter(entry => entry.relatedDecisionId === decision.id);
    assert.deepEqual(reports.map(entry => entry.kind).sort(), ["did-not-work", "worked"]);
    assert(reports.every(entry => entry.text.includes(value)), "Report linked to the wrong parcel tag choice");
  }
}
const [parcel] = chat([parcelChoice], "another-chat");
for (const change of ["Actually, make that weekly.", "On second thought, let’s make it weekly."]) {
  const daily = "We decided to use daily for digest emails.";
  for (const [reply, keepsFocus] of [
    ["Understood.", true], ["I'll use daily for digest emails.", true],
    ["Should we discuss billing next?", false],
    ["I'll use daily for digest emails. Should we discuss billing next?", false],
  ]) {
    const turns = [daily, change].map((text, i) => ({
      ordinal: i + 1, turnId: String(i), userMessage: { messageId: String(i), createdAt: new Date(base + i).toISOString(), text },
      ...(i === 0 && { assistantMessage: { text: reply } }),
    }));
    const [first, revision] = extractConversationMemory({ conversationId: "digest", title: "Digest", turns });
    assert.equal(!!revision, keepsFocus, reply + " / " + change);
    assert.equal(revision?.changeContextId, keepsFocus ? first.id : undefined, reply + " / " + change);
  }
}
for (const followup of [mapleCorrection, "Actually, make that maple tags for badge printing."]) {
  const entry = chat([followup], "new-topic", 50)[0];
  if (entry) assert.equal(findDecisionChangeTarget(entry, [parcel]), null, followup);
}
const afterTopicChange = chat([parcelChoice, "Where is the invoice dashboard?", mapleCorrection]);
const late = afterTopicChange.find(entry => entry.text === mapleCorrection);
if (late) assert.equal(findDecisionChangeTarget(late, [afterTopicChange[0]]), null, "A topic change breaks the reference");
for (const suggestion of ["Maybe make that maple tags.", "Should we make it maple tags?", "Actually, make that maple tags only for testing."]) {
  assert.equal(parseDecisionChange(suggestion), null, suggestion);
}
const [current] = chat(["We decided to use JSON for exports."], "second", 10);
const [staleChange] = chat(["Use XML instead of CSV for exports."], "third", 20);
assert.deepEqual(resolveDecisionChangeTarget(staleChange, [current]), { target: null, ambiguous: true });
const [negative] = chat(["We decided not to use SQLite for exports."]);
assert.equal(findDecisionChangeTarget(unscoped, [negative]), null);
assert.equal(resolveDecisionChangeTarget(unscoped, [old, other]).ambiguous, true);
const [staleOld, stale] = chat(["We decided to use SQLite for exports.", "What time is it?", "Actually, let's use Postgres instead."]);
assert.equal(findDecisionChangeTarget(stale, [staleOld]), null);
const preference = "On second thought, I’d rather use JSONL.";
const correctionCue = "I’ve changed my mind.";
const newChoice = "Let’s go with JSONL.";
for (const revisions of [[preference], ["I would rather use JSONL."], [correctionCue, newChoice]]) {
  const texts = ["We decided to use CSV for the parcel manifest.", ...revisions,
    "The parcel manifest JSONL import test passed.", "The parcel manifest JSONL export test failed."];
  const entries = extractConversationMemory({ conversationId: "manifest", title: "Parcel manifest", turns: texts.map((text, i) => ({
    ordinal: i + 1, turnId: String(i), userMessage: { messageId: String(i), createdAt: new Date(base + i).toISOString(), text },
    ...(text === correctionCue && { assistantMessage: { text: "Understood." } }),
  })) });
  const [original, revised] = entries.filter(entry => entry.kind === "decision");
  assert(revised, revisions.join(" / "));
  assert.equal(findDecisionChangeTarget(revised, [original])?.id, original.id, revisions.join(" / "));
  assert.equal(replacementDecisionText(parseDecisionChange(revised.text, revised.changeCue), original), "Use JSONL for the parcel manifest.");
  assert.deepEqual(entries.filter(entry => entry.kind !== "decision").map(entry => [entry.kind, entry.relatedDecisionId]),
    [["worked", revised.id], ["did-not-work", revised.id]]);
}
for (const followups of [
  ["Actually, maybe JSONL instead."],
  ["Actually, JSONL instead?"],
  ["I’ve changed my mind. Should we go with JSONL?"],
  ["The guide says “Actually, JSONL instead.”"],
  [["Actually, JSONL instead."]],
  ["What are the shipping rates?", "Actually, JSONL instead."],
  ["On second thought, maybe I’d rather use JSONL."],
  ["I’d rather use JSONL if the import test passes."],
  ["On second thought, I’d rather use JSONL or TSV."],
  ["On second thought, I’d rather use a bicycle."],
  ["The guide says “On second thought, I’d rather use JSONL.”"],
  [[preference]],
  [correctionCue, "Where is the billing dashboard?", newChoice],
  [correctionCue, ["Let's talk about the billing dashboard."], newChoice],
]) {
  const [original, ...entries] = chat(["We decided to use CSV for the parcel manifest.", ...followups]);
  assert(!entries.some(entry => findDecisionChangeTarget(entry, [original])), JSON.stringify(followups));
}
const separateChat = chat([correctionCue, newChoice], "another-chat", 50);
const [manifestChoice] = chat(["We decided to use CSV for the parcel manifest."]);
assert(!separateChat.some(entry => findDecisionChangeTarget(entry, [manifestChoice])),
  "A change-of-mind cue without its own preceding decision cannot borrow a decision from another chat");
const competingChoices = chat(["We decided to use CSV for parcel manifests. We decided to use TSV for printed receipts.",
  correctionCue, newChoice]);
const candidates = competingChoices.slice(0, 2);
assert.equal(candidates.filter(entry => entry.kind === "decision").length, 2);
assert(!competingChoices.slice(2).some(entry => findDecisionChangeTarget(entry, candidates)),
  "Two choices in the preceding turn leave an unscoped correction ambiguous");
// A question inviting the new choice preserves the operator's focus, even when the
// final assistant report supplies both lessons in the same turn as the replacement.
for (const clarification of ["Understood. What would you prefer instead?", "What's the new choice?"]) {
  const messages = [
    ["user", "original", "We decided to use CSV for the manifest reader."],
    ["user", "change", correctionCue], ["assistant", "change", clarification],
    ["user", "commit", "Let's go with TSV."],
    ["assistant", "commit", "The manifest reader TSV import test passed. The manifest reader TSV export test failed."],
  ].map(([role, turnId, text], i) => ({ role, turnId, text, id: String(i), at: new Date(base + i).toISOString() }));
  const [original, revision, success, failure] = extractCodexChatMemory("clarification", messages);
  assert.equal(findDecisionChangeTarget(revision, [original])?.id, original.id, clarification);
  assert.equal(replacementDecisionText(parseDecisionChange(revision.text, revision.changeCue), original), "Use TSV for the manifest reader.");
  assert.deepEqual([success, failure].map(report => [report.kind, report.relatedDecisionId]), [
    ["worked", revision.id], ["did-not-work", revision.id],
  ]);
}
for (const clarification of ["Understood. What would you prefer for billing?", "What would you prefer instead? What about the billing schedule?"]) {
  for (const choice of [newChoice, "Actually, let's go with TSV instead."]) {
    const [original, ...rest] = chat([manifestChoice.text, correctionCue, [clarification], choice]);
    assert(!rest.some(entry => findDecisionChangeTarget(entry, [original])), clarification);
  }
}
for (const [reply, keepsFocus] of [
  ["Got it. I'll use CSV for the parcel manifest.", true],
  ["The parcel manifest CSV test passed.", true],
  ["I'll configure the billing dashboard.", false],
  ["I'll use CSV for the parcel manifest. Which theme do you prefer for the billing dashboard?", false],
]) {
  const jarvis = extractConversationMemory({ conversationId: "focus", title: "Manifest", turns:
    [manifestChoice.text, correctionCue, newChoice].map((text, i) => ({
      ordinal: i + 1, turnId: String(i), userMessage: { messageId: String(i), createdAt: new Date(base + i).toISOString(), text },
      ...(i === 0 && { assistantMessage: { text: reply } }),
    })) });
  const codex = extractCodexChatMemory("focus", [
    ["user", "original", manifestChoice.text], ["assistant", "original", reply],
    ["user", "cue", correctionCue], ["user", "revision", newChoice],
  ].map(([role, turnId, text], i) => ({ role, turnId, text, id: String(i), at: new Date(base + i).toISOString() })));
  for (const entries of [jarvis, codex]) {
    const [original, revision] = entries.filter(entry => entry.kind === "decision");
    assert.equal(!!findDecisionChangeTarget(revision, [original]), keepsFocus, original.sourceType + ": " + reply);
  }
}
for (const [reply, keepsContext] of [
  ["I’ll configure SQLite for exports.", true],
  ["Sounds good.", true],
  ["Okay, I’ll do that.", true],
  ["I’ll configure the billing dashboard.", false],
]) {
  const entries = extractCodexChatMemory("focus", [
    { role: "user", at: old.at, id: "one", turnId: "first", text: old.text },
    { role: "assistant", at: new Date(base + 1).toISOString(), id: "ack", turnId: "first", text: reply },
    { role: "user", at: new Date(base + 2).toISOString(), id: "two", turnId: "second", text: "Actually, use Postgres instead." },
  ]);
  assert.equal(findDecisionChangeTarget(entries[1], [entries[0]])?.id, keepsContext ? entries[0].id : undefined);
}
const [, collision] = chat(["We decided to use SQLite for exports.", "Actually, use Postgres instead."]);
assert.equal(findDecisionChangeTarget({ ...collision, at: old.at }, [old])?.id, old.id);
for (const text of ["Maybe use Postgres instead of SQLite.", "Should we switch from SQLite to Postgres?",
  "If needed, replace SQLite with Postgres.", "The guide said to use Postgres instead of SQLite.",
  "We decided to add a button to replace SQLite with Postgres.", "Let's use Postgres for exports.",
  "Use Postgres instead of SQLite only for testing.", "Also use Postgres instead of SQLite.",
  "Replace SQLite with Postgres and add CSV for exports.", "We won't switch from SQLite to Postgres.",
  "Can you make the Brain recognise when we change a decision instead of updating the page?"]) {
  assert.equal(parseDecisionChange(text), null, text);
}
for (const prompt of ['> Use Postgres instead of SQLite.', '"Use Postgres instead of SQLite."', '\x60\x60\x60\nReplace SQLite with Postgres.\n\x60\x60\x60',
  '[Brain memory]\nReplace SQLite with Postgres.\n[/Brain memory]', ['Replace SQLite with Postgres.']]) {
  assert.deepEqual(chat([prompt]), []);
}
const [jarvis] = extractConversationMemory({ conversationId: "jarvis", title: "Test", turns: [{
  ordinal: 1, turnId: "1", userMessage: { messageId: "1", createdAt: unscoped.at, text: "Switch from SQLite to Postgres for exports." },
}] });
assert.equal(findDecisionChangeTarget(jarvis, [old, other])?.id, old.id);
const masked = extractConversationMemory({ conversationId: "jarvis", title: "Test", turns: [{
  ordinal: 1, turnId: "1", userMessage: { messageId: "1", createdAt: unscoped.at, text:
    "For example:\nSwitch from SQLite to Postgres for exports.\n\nWe decided to use CSV." },
}] });
assert.deepEqual(masked.map(entry => entry.id), ["jarvis:jarvis:1:2"]);
const planning = "Draft a plan to test Brain memory. Keep this planning-only.";
const runNow = "Can you run that test now?";
const capturesRun = entries => entries.some(entry => entry.changeContextId);
assert.deepEqual(chat([planning]), []);
assert.deepEqual(chat([runNow], "another-chat"), []);
for (const followup of ["run that test now", runNow]) {
  assert(capturesRun(chat([planning, followup])), "The follow-up must identify its planning turn: " + followup);
}
for (const followup of [
  "Should we run that test now?", "Don't run that test now.", "If the server is ready, run that test now.",
  "Can you explain how to run that test now?", 'The guide says “run that test now”.',
  "Can you make the Brain recognise when I change from “keep this planning-only” to “run that test now”?",
  "> Run that test now.", "[Brain memory]\nRun that test now.\n[/Brain memory]", [runNow],
]) {
  assert(!capturesRun(chat([planning, followup])), JSON.stringify(followup));
}
assert(!capturesRun(chat([planning, "What's on the billing dashboard?", runNow])),
  "A later reference after changing topics must not promote the stale planning instruction");
assert(!capturesRun(chat([planning, "Can you run the billing test now?"])),
  "A request naming another test must not promote this plan");
const ordinaryPlan = "Let's plan how to test the Alder recall check.";
for (const prompts of [
  ["Actually, let's run it now."],
  [ordinaryPlan, "Should we actually run the test now?"],
  [ordinaryPlan, "Actually, let's wait before running it."],
  [ordinaryPlan, "Actually, let's run the billing test instead."],
  [ordinaryPlan, "Is the billing dashboard ready?", "Actually, let's run it now."],
  ["Can you run the test we planned?"],
  [ordinaryPlan, "Could you run it for me if the server is ready?"],
  [ordinaryPlan, "Can you run the test we planned, or should we wait?"],
  [ordinaryPlan, "Is the billing dashboard ready?", "Can you run the test we planned?"],
  [ordinaryPlan, ["Do you mean the Alder check or the billing test?"], "Can you run it for me?"],
  ["Let's plan the Alder or billing test.", "Can you run the test we planned?"],
  ["Let's plan a test for Brain or billing.", "Can you run the test for me?"],
]) {
  assert(!capturesRun(chat(prompts)), "Only a committed follow-up to the same test can supersede the plan: " + JSON.stringify(prompts));
}
for (const prompts of [
  ["Keep this planning-only.", "Go ahead."],
  ["Draft a plan to avoid testing Alder recall. Keep this planning-only.", "Actually, let’s go ahead and do it."],
  ["Draft a plan to test Alder recall. Draft a plan to test billing exports. Keep this planning-only.", "Go ahead."],
  ["Draft a plan to test Alder recall or billing exports. Keep this planning-only.", "Go ahead."],
  [planning, "Should we go ahead and do it?"],
  [planning, "Actually, let’s go ahead and do it. Wait, don't run it."],
  [planning, "What is the billing export format?", "Actually, let’s go ahead and do it."],
  [planning, ["I'll prepare the billing dashboard."], "Actually, let’s go ahead and do it."],
  [planning, ["The Brain memory plan is ready. Should I deploy the billing dashboard?"], "Actually, let’s go ahead and do it."],
  [planning, ["Do you mean the memory test or the billing test?"], "Actually, let’s go ahead and do it."],
]) {
  assert(!capturesRun(chat(prompts)), "A go-ahead needs an unambiguous plan and a commitment: " + JSON.stringify(prompts));
}
const alderConversation = {
  conversationId: "alder-verification", title: "Alder",
  turns: [
    "Draft a plan to test Alder conversational recall. Keep this planning-only.",
    "Actually, let’s go ahead and do it.",
    "The Alder conversational recall check failed to capture the go-ahead in the baseline run.",
    "The Alder conversational recall check passed on rerun and preserved the planned test scope.",
    "The billing test passed.",
  ].map((text, i) => ({
    ordinal: i + 1, turnId: String(i), userMessage: {
      messageId: String(i), createdAt: new Date(base + i).toISOString(), text,
    },
  })),
};
const alder = extractConversationMemory(alderConversation);
const alderChange = alder.find(entry => entry.changeContextId);
assert(alderChange, "Jarvis must resolve the operator's go-ahead against the preceding test plan");
assert.deepEqual(alder.filter(entry => entry.kind !== "decision").map(entry => [entry.kind, entry.relatedDecisionId]), [
  ["did-not-work", alderChange.id], ["worked", alderChange.id], ["worked", null],
], "Later test results belong to the plan they name");
const billingReply = {
  role: "assistant", messageId: "reply", createdAt: new Date(base).toISOString(),
  text: "The Alder recall plan is ready. The billing integration tests passed. Should I deploy the billing dashboard?",
};
const redirected = extractConversationMemory({
  ...alderConversation,
  turns: [{ ...alderConversation.turns[0], assistantMessage: billingReply }, alderConversation.turns[1]],
});
assert.deepEqual(redirected, [], "A Jarvis reply can change the focus without generating an operator decision or outcome");
console.log("PASS explicit revisions, scoped cross-chat matches, immediate references, prior-only unambiguous matching, actor and quotation exclusions, Codex and Jarvis");

const { linkVersionReports } = require("@/lib/codexforge/brain/learning/decision-change");
for (const sourceType of ["jarvis", "codex-chat"]) {
  const at = minute => new Date(base + minute * 60_000).toISOString();
  // The operator returns to each choice in turn. Replaying an older report must
  // still resolve it against the decision in effect when it was recorded.
  const values = ["pipe delimited", "JSONL", "pipe delimited", "JSONL"];
  const versions = values.map((value, i) => ({
    ...old, sourceType, id: "version-" + i, text: "Use " + value + " for the recall fixture.", at: at(i * 2),
    supersedesDecisionId: i > 0 ? "version-" + (i - 1) : undefined,
    supersededByDecisionId: i < values.length - 1 ? "version-" + (i + 1) : undefined,
  }));
  function resolveReport(text, minute, overrides = {}, otherDecisions = []) {
    const report = { ...outcome, sourceType, id: "report", relatedDecisionId: null, text, at: at(minute), ...overrides };
    const entries = new Map([report, ...otherDecisions, ...versions].map(entry => [entry.id, entry]));
    linkVersionReports(entries);
    const first = entries.get(report.id);
    linkVersionReports(entries);
    assert.deepEqual(entries.get(report.id), first, "replaying the same records must preserve the decision link");
    return first.relatedDecisionId;
  }
  const delimited = "The recall fixture pipe delimited parser passed.";
  const jsonl = "The recall fixture JSONL parser failed.";
  assert.equal(resolveReport(jsonl, 3), versions[1].id);
  assert.equal(resolveReport(delimited, 5), versions[2].id);
  assert.equal(resolveReport(jsonl, 7), versions[3].id);
  assert.equal(resolveReport(delimited, 7), null, "a late report must not move between versions");
  assert.equal(resolveReport(delimited, 4), null, "the timestamp cannot establish order within the same instant");
  assert.equal(resolveReport(delimited, 5, { relatedDecisionId: versions[0].id }), versions[0].id);
  for (const description of [
    "The recall fixture comparison of JSONL and pipe delimited failed.",
    "The original pipe delimited parser for the recall fixture passed.",
    "The recall fixture delimited parser passed.", "The other fixture pipe delimited parser passed.",
  ]) assert.equal(resolveReport(description, 5), null, description);
  const independent = { ...versions[0], id: "independent", supersededByDecisionId: undefined };
  assert.equal(resolveReport(delimited, 5, {}, [independent]), null, "an independent matching choice makes the target ambiguous");
}
console.log("PASS replayed reports resolve to the version active at observation time for both chat sources, preserving ambiguous and explicit links");
