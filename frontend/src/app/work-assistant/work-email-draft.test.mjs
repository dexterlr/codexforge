import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import "../../../scripts/codexforge-brain-runtime.cjs";

const require = createRequire(import.meta.url);
const { prepareEmailDraft, parseEmailDraftForDisplay, EMAIL_QUESTION_MAX_CHARACTERS } = require("./work-email-draft.ts");
const { JARVIS_CHAT_MAX_USER_MESSAGE_CHARACTERS } = require("../../lib/codexforge/jarvis-chat/jarvis-chat-policy.ts");

test("the question and its evidence survive trimming a long email", () => {
  const filler = "This month the team reviewed the archive, sorted photographs and filed the signed forms. ".repeat(37);
  const evidence = "Send the print proof to Nia by Friday at 10am. The design review starts at 2pm.";
  const body = filler + "\n\n" + evidence + "\n\n" + filler;
  const question = "When does Nia need the print proof, and when does the design review start?";
  const draft = prepareEmailDraft({ subject: "Print production", from: "Leah", body }, "question", question);
  assert.ok(draft.text.includes(question));
  assert.ok(draft.text.includes(evidence));
  assert.ok(draft.text.includes("[Email excerpt]"));
  assert.ok(draft.shortened);
  assert.ok(draft.text.length <= JARVIS_CHAT_MAX_USER_MESSAGE_CHARACTERS);
});

test("summary and reply keep late action items, with omissions marked", () => {
  const body = "Opening note for the studio.\n" +
    "Our offices are open throughout the summer. ".repeat(150) +
    "\nPlease deliver the cover art by Thursday at 4pm.";
  for (const task of ["summary", "reply"]) {
    const { text, shortened } = prepareEmailDraft({ subject: "Cover art", body }, task);
    assert.ok(text.includes("Please deliver the cover art by Thursday at 4pm."));
    assert.ok(text.includes("[…]"));
    assert.ok(text.length <= JARVIS_CHAT_MAX_USER_MESSAGE_CHARACTERS);
    assert.ok(shortened);
  }
});

test("short mail stays intact and upstream truncation is disclosed", () => {
  const email = { subject: "Design", body: "Hello!\nThe purple proof is ready.\nPlease send comments." };
  const question = "Who owns the review?";
  const draft = prepareEmailDraft(email, "question", question);
  assert.equal(draft.shortened, false);
  assert.ok(draft.text.endsWith("> Hello!\n> The purple proof is ready.\n> Please send comments."));
  assert.ok(draft.text.includes("If a detail is missing from the available text, say so."));
  assert.equal(prepareEmailDraft({ ...email, truncated: true }, "question", question).shortened, true);
});

test("empty and over-limit questions are refused, and long Unicode drafts fit", () => {
  const email = { subject: "📬".repeat(100), from: "🟢".repeat(100), body: "🏞".repeat(4000) };
  for (const question of ["  ", "\u200B", "w".repeat(EMAIL_QUESTION_MAX_CHARACTERS + 1)]) {
    assert.equal(prepareEmailDraft(email, "question", question).text, "");
  }
  assert.equal(prepareEmailDraft({ ...email, body: " " }, "question", "Who?").text, "");
  const { text } = prepareEmailDraft(email, "question", "x".repeat(EMAIL_QUESTION_MAX_CHARACTERS));
  assert.ok(text.length <= JARVIS_CHAT_MAX_USER_MESSAGE_CHARACTERS);
  assert.ok(text.isWellFormed());
});

test("the compact display keeps the actual question and all forwarded source text", () => {
  for (const task of ["question", "summary", "reply"]) {
    const email = { subject: "Press proofs", from: "Studio", body: "Red cover\n\nDue at four.", truncated: true };
    const { text } = prepareEmailDraft(email, task, "Who approves the cover?");
    const display = parseEmailDraftForDisplay(text);
    assert.equal(display?.subject, "Press proofs");
    assert.equal(display.source, "From: Studio\nSubject: Press proofs\n\n> Red cover\n> \n> Due at four.\n[Email excerpt]");
    assert.ok(text.startsWith(display.request) || display.request === "Who approves the cover?");
    assert.equal(parseEmailDraftForDisplay(text + "\nAlso add a greeting."), null);
    assert.equal(parseEmailDraftForDisplay("My own instructions\n" + text), null);
  }
  const { text } = prepareEmailDraft({ subject: "", body: "A short note." }, "question", "What changed?");
  assert.equal(parseEmailDraftForDisplay(text)?.source, "> A short note.");
  assert.equal(parseEmailDraftForDisplay("An ordinary chat message."), null);
});
