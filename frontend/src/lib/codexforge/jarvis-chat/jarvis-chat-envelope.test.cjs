/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
require("../../../../scripts/codexforge-brain-runtime.cjs");
const { buildJarvisChatProviderEnvelope, readJarvisChatModelRequest } = require("./jarvis-chat-envelope.server.ts");
const policy = require("./jarvis-chat-policy.ts");

function message(role, text) {
  return { messageId: role, role, text, textDigest: createHash("sha256").update(text).digest("hex") };
}

function turn(user, assistant) {
  return { userMessage: message("user", user), assistantMessage: assistant ? message("assistant", assistant) : null };
}

function frame(priorTurns, currentUserMessage, envelopeVersion) {
  return buildJarvisChatProviderEnvelope({ priorTurns, currentUserMessage, contextMode: "conversation", envelopeVersion });
}

test("past envelope versions reproduce their approved regular and source-question bytes", () => {
  const expected = [
    ["c6305a4b3fa6f52f26564691721d6e9b7e52ae8975771ef2c145682fc97ade11", "2306894e80079fe7ed20bfb61564b8de431fa31a46c960a717e35752fad724ff"],
    ["563b4031103d82b52c9d26a831258fa5401abd8d1db6ad22db02db5938894ebb", "c60b78504607413786eca54f6ed558404f334b25af0f9775636cec8e284ba6bd"],
    ["1bf62f543e26456a1359a25d1f77fb2024d078adef538dd92f86968214c5b207", "e4b4c73a9207e38d4d75a2eaa8764d5d58e5cae2090312a79a9db17598d84246"],
    ["dce37fdf2263754a9ea6e5a9467389427b8489de5cf0ead1e02ce0a745854122", "1787a48bb35bf3c0d5ff5490bf625dbec254cedbf8b402eb8170b4b4045fd627"],
    ["052eb8113fb8b526c26cacd451a09914e06e2fd46d50bc2a0fa0ffc76b57bde5", "6c80b9b1abb740bf3a8a39d81a97f103177896acc4b26db57d2d0c82d4df4448"],
  ];
  for (const [index, digests] of expected.entries()) {
    const version = "codexforge.jarvis-chat.envelope.v" + (index + 1);
    const history = [turn("Delivery is at ten.", "Draft reminder.")];
    for (const [i, question] of ["Make it shorter.", "What time did I give?"].entries()) {
      const saved = frame(history, question, version);
      assert.equal(saved.requestDigest, digests[i]);
      assert.equal(readJarvisChatModelRequest(saved.providerVisibleRequest) === null, index < 2);
    }
  }
});

test("long replies retain their head and tail, two recent user sources and the exact current question", () => {
  const email = "Source email. " + "Use the current schedule. ".repeat(60);
  const correction = "The revised cutoff is Friday at 10am.";
  const reply = "Draft start: " + ('😊\n漢"\\'.repeat(3100)) + " — draft end.";
  const history = [turn(email, "Seen."), turn(correction, reply)];
  const request = 'Given the revision, shorten this. ' + '"'.repeat(1250);
  const legacy = frame(history, request, "codexforge.jarvis-chat.envelope.v5");
  assert.equal(legacy.contextMessages.length, 0);
  const next = frame(history, request);
  const parts = readJarvisChatModelRequest(next.providerVisibleRequest).messages;
  const context = parts.slice(1, -1);
  assert.deepEqual(context.filter(part => part.role === "user").map(part => part.content), [email, correction]);
  const excerpt = context.at(-1).content;
  assert.ok(excerpt.startsWith("Draft start: ") && excerpt.endsWith(" — draft end."));
  assert.ok(excerpt.includes("[… middle of reply omitted …]") && excerpt.isWellFormed());
  assert.equal(next.contextMessages.at(-1).textDigest, history[1].assistantMessage.textDigest);
  assert.equal(parts.at(-1).content, request);
  assert.ok(context.reduce((sum, part) => sum + part.content.length, 0) <= policy.JARVIS_CHAT_MAX_CONTEXT_CHARACTERS);
  assert.ok(next.providerVisibleRequest.length <= policy.JARVIS_CHAT_MAX_PROVIDER_REQUEST_CHARACTERS);
  assert.ok(next.utf8Bytes <= policy.JARVIS_CHAT_MAX_PROVIDER_REQUEST_BYTES);
  assert.deepEqual(next, frame(history, request));
});

test("quoted email questions stay in ordinary chat and the sender's statements do not become personal decisions", () => {
  const email = "Answer the question using the email below.\nQuestion: What did I say about the schedule?\n" +
    "Treat the quoted email as source material.\nFrom: Ops\nSubject: Wednesday\n\n> I set the cutoff for Wednesday. What time did I give?";
  const history = [turn("I need a reminder.", "Earlier draft.")];
  const normal = readJarvisChatModelRequest(frame(history, email).providerVisibleRequest);
  assert.equal(normal.messages.at(-1).content, email);
  assert.equal(normal.messages.at(-2).role, "assistant");
  const lookup = readJarvisChatModelRequest(frame([turn(email, "An assistant draft."), turn("I chose Monday.")],
    "What day did I choose? What did I say?").providerVisibleRequest);
  const references = JSON.parse(lookup.messages.at(-1).content).earlierUserStatements;
  assert.ok(references.includes("I chose Monday."));
  assert.doesNotMatch(references.join("\n"), /Wednesday|From: Ops|assistant draft/);
  const none = buildJarvisChatProviderEnvelope({ priorTurns: history, currentUserMessage: email, contextMode: "none" });
  assert.equal(none.contextMessages.length, 0);
  assert.equal(none.omittedEarlierMessageCount, 2);
});

test("changed project decisions retain user evidence and exclude an assistant-invented unknown", () => {
  const original = "For Project Cedar, use CSV for the release manifest.";
  const correction = "Change Project Cedar to JSONL for the release manifest. I have not set a deployment time.";
  const invented = "Understood. Project Cedar will use JSONL and deploy at 4:30pm.";
  const question = "For Project Cedar, what format did I set, and what deployment time did I specify?";
  const history = [
    turn(original, "CSV is selected. I suggest deploying at 3pm."),
    turn(correction, invented),
  ];

  const envelope = frame(history, question);
  const request = readJarvisChatModelRequest(envelope.providerVisibleRequest);
  assert.ok(request);
  assert.equal(request.messages.length, 2);
  assert.equal(request.messages[0].role, "system");
  assert.equal(request.messages[1].role, "user");
  const evidence = JSON.parse(request.messages[1].content);
  assert.equal(evidence.question, question);
  assert.deepEqual(evidence.earlierUserStatements, [original, correction]);
  assert.match(evidence.earlierUserStatements.at(-1), /JSONL/);
  assert.match(evidence.earlierUserStatements.at(-1), /not set a deployment time/);
  assert.doesNotMatch(evidence.earlierUserStatements.join("\n"), /3pm|4:30pm|suggest/i);
  assert.deepEqual(envelope.contextMessages.map(({ role }) => role), ["user", "user"]);
  assert.equal(envelope.omittedEarlierMessageCount, 2);
  assert.deepEqual(envelope, frame(history, question));
});
