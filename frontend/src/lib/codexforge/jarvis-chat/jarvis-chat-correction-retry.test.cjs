/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
require("../../../../scripts/codexforge-brain-runtime.cjs");

const { readJarvisChatModelRequest } = require("./jarvis-chat-envelope.server.ts");
const { createJarvisChatService } = require("./jarvis-chat-service.server.ts");

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

function inMemoryPersistence() {
  const heads = new Map();
  const revisions = new Map();
  const creates = new Map();

  const revisionKey = (conversationId, revision) => `${conversationId}:${revision}`;
  const store = (conversation) => {
    heads.set(conversation.conversationId, conversation);
    revisions.set(revisionKey(conversation.conversationId, conversation.revision), conversation);
    return conversation;
  };

  return {
    async createConversation(input) {
      const priorId = creates.get(input.createKeyHash);
      if (priorId) {
        return { conversation: heads.get(priorId), created: false };
      }
      creates.set(input.createKeyHash, input.conversation.conversationId);
      return { conversation: store(input.conversation), created: true };
    },
    async getConversation(conversationId) {
      const conversation = heads.get(conversationId);
      assert.ok(conversation, `missing in-memory conversation ${conversationId}`);
      return conversation;
    },
    async getConversationRevision(conversationId, revision) {
      const conversation = revisions.get(revisionKey(conversationId, revision));
      assert.ok(conversation, `missing in-memory revision ${conversationId}:${revision}`);
      return conversation;
    },
    async listConversations(limit) {
      return [...heads.values()]
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
        .slice(0, limit)
        .map((conversation) => {
          const turn = conversation.turns.at(-1);
          return {
            conversationId: conversation.conversationId,
            title: conversation.title,
            state: conversation.state,
            revision: conversation.revision,
            turnCount: conversation.turns.length,
            createdAt: conversation.createdAt,
            updatedAt: conversation.updatedAt,
            lastMessagePreview: (turn.assistantMessage?.text ?? turn.userMessage.text).slice(0, 120),
          };
        });
    },
    async projectLiveConversations(project) {
      return [...heads.values()].flatMap(project);
    },
    async commitConversation({ expected, next }) {
      const current = heads.get(expected.conversationId);
      assert.equal(current?.recordDigest, expected.recordDigest, "in-memory revision conflict");
      return store(next);
    },
    async deleteConversation() {
      throw new Error("Correction retry regression forbids deletion.");
    },
    async getDeletionTombstone() {
      return null;
    },
    async cleanupTestData() {},
  };
}

function deterministicLifecycle() {
  const runs = new Map();
  let bindCalls = 0;
  let approveCalls = 0;
  let executeCalls = 0;

  const lifecycle = {
    identity: {
      modelKey: "ollama-local::gpt-oss:20b",
      runtimeModel: "gpt-oss:20b",
      installedDigest: "17052f91a42e97930aa6e28a6c6c06a983e6a58dbb00434885a0cf5313e376f7",
      maximumOutputTokens: 4096,
      thinkLevel: "low",
    },
    async bindRun(input) {
      bindCalls += 1;
      const run = {
        runId: hash(`run:${bindCalls}:${input.conversationId}:${input.turnId}`).slice(0, 24),
        revision: 1,
        approvalScopeHash: hash(`scope:${input.ownershipBindingId}:${input.instruction}`),
        request: {
          modelKey: "ollama-local::gpt-oss:20b",
          modelPreferenceLabel: "gpt-oss:20b",
        },
      };
      runs.set(run.runId, run);
      return run;
    },
    async recoverBoundRun() {
      throw new Error("Correction retry regression forbids bind recovery.");
    },
    async getRun(input) {
      const run = runs.get(input.runId);
      assert.ok(run, `missing deterministic run ${input.runId}`);
      return run;
    },
    async approveRun(input) {
      approveCalls += 1;
      const run = runs.get(input.runId);
      assert.equal(run?.revision, input.expectedRunRevision);
      assert.equal(run?.approvalScopeHash, input.approvalScopeHash);
      const approved = { ...run, revision: run.revision + 1 };
      runs.set(run.runId, approved);
      return approved;
    },
    async executeRun(input) {
      executeCalls += 1;
      const run = runs.get(input.runId);
      assert.equal(run?.revision, input.expectedRunRevision);
      assert.equal(run?.approvalScopeHash, input.approvalScopeHash);
      assert.equal(await input.admitProviderStart(), true, "server admission fence must open once");
      const completed = {
        ...run,
        revision: run.revision + 1,
        state: executeCalls === 3 ? "failed" : "succeeded",
      };
      runs.set(run.runId, completed);
      const outputs = [
        "The plan currently uses Tuesday.",
        "The corrected plan now uses Thursday.",
        null,
        "Thursday checklist: confirm the room, invite the team, and send the agenda.",
      ];
      return {
        run: completed,
        outputText: outputs[executeCalls - 1],
        replayed: false,
        responseStatus: 200,
        errorCode: executeCalls === 3 ? "local_provider_unavailable" : null,
        safeErrorMessage: executeCalls === 3
          ? "The one local response attempt failed safely. No automatic retry occurred."
          : null,
      };
    },
    async cancelRun() {
      throw new Error("Correction retry regression forbids cancellation.");
    },
    async reconcileRun() {
      throw new Error("Correction retry regression forbids lifecycle recovery.");
    },
    async readKillSwitch() {
      return { engaged: false, source: "deterministic-test" };
    },
  };

  return {
    lifecycle,
    counts: () => ({ bindCalls, approveCalls, executeCalls }),
  };
}

async function approveAndExecute(service, conversation, keyPrefix) {
  const binding = conversation.turns.at(-1).runBinding;
  assert.ok(binding, "turn must have an exact local run binding");
  const approval = await service.actOnConversation(conversation.conversationId, {
    action: "approve-turn",
    expectedRevision: conversation.revision,
    approvalScopeHash: binding.approvalScopeHash,
    acknowledgement: true,
  }, `${keyPrefix}-approve`);
  const executeInput = {
    action: "execute-turn",
    expectedRevision: approval.conversation.revision,
    approvalScopeHash: approval.conversation.turns.at(-1).runBinding.approvalScopeHash,
    acknowledgement: true,
  };
  const executionKey = `${keyPrefix}-execute`;
  return {
    result: await service.actOnConversation(conversation.conversationId, executeInput, executionKey),
    executeInput,
    executionKey,
  };
}

test("a failed follow-up after a saved correction replays once and a contextual retry keeps the correction", async () => {
  const persistence = inMemoryPersistence();
  const fixture = deterministicLifecycle();
  let clock = Date.parse("2026-11-30T12:00:00.000Z");
  const service = createJarvisChatService({
    persistence,
    lifecycle: fixture.lifecycle,
    now: () => clock++,
  });

  const created = await service.createConversation(
    { message: "Plan the review for Tuesday." },
    "correction-retry-create"
  );
  const first = await approveAndExecute(service, created.conversation, "correction-retry-turn-1");
  assert.equal(first.result.conversation.turns.at(-1).assistantMessage.text, "The plan currently uses Tuesday.");

  const correctionInput = {
    action: "append-turn",
    expectedRevision: first.result.conversation.revision,
    message: "Correction: use Thursday, not Tuesday.",
    contextMode: "conversation",
  };
  const correction = await service.actOnConversation(
    created.conversation.conversationId,
    correctionInput,
    "correction-retry-turn-2-append"
  );
  const second = await approveAndExecute(service, correction.conversation, "correction-retry-turn-2");
  assert.equal(second.result.conversation.turns.at(-1).assistantMessage.text, "The corrected plan now uses Thursday.");

  const failedFollowUpInput = {
    action: "append-turn",
    expectedRevision: second.result.conversation.revision,
    message: "Turn the corrected plan into a short checklist.",
    contextMode: "conversation",
  };
  const failedFollowUp = await service.actOnConversation(
    created.conversation.conversationId,
    failedFollowUpInput,
    "correction-retry-turn-3-append"
  );
  const failedRequest = readJarvisChatModelRequest(
    failedFollowUp.conversation.turns.at(-1).envelope.providerVisibleRequest
  );
  assert.ok(failedRequest.messages.some((message) => message.content === correctionInput.message));
  const third = await approveAndExecute(service, failedFollowUp.conversation, "correction-retry-turn-3");
  assert.equal(third.result.conversation.state, "failed");
  assert.equal(third.result.conversation.turns.at(-1).assistantMessage, null);
  assert.equal(fixture.counts().executeCalls, 3);

  const failedReplay = await service.actOnConversation(
    created.conversation.conversationId,
    third.executeInput,
    third.executionKey
  );
  assert.equal(failedReplay.replayed, true);
  assert.equal(failedReplay.conversation.recordDigest, third.result.conversation.recordDigest);
  assert.equal(failedReplay.conversation.turns.length, 3);
  assert.equal(fixture.counts().executeCalls, 3, "exact failed replay must not execute the provider again");

  const retryInput = {
    action: "append-turn",
    expectedRevision: failedReplay.conversation.revision,
    message: "Retry that checklist and keep the corrected Thursday date.",
    contextMode: "conversation",
  };
  const retry = await service.actOnConversation(
    created.conversation.conversationId,
    retryInput,
    "correction-retry-turn-4-append"
  );
  const retryRequest = readJarvisChatModelRequest(
    retry.conversation.turns.at(-1).envelope.providerVisibleRequest
  );
  const retryContents = retryRequest.messages.map((message) => message.content);
  assert.ok(retryContents.includes(correctionInput.message), "retry request must retain the saved correction");
  assert.ok(retryContents.includes(failedFollowUpInput.message), "retry request must retain the failed follow-up text");
  assert.equal(retryContents.at(-1), retryInput.message);

  const fourth = await approveAndExecute(service, retry.conversation, "correction-retry-turn-4");
  assert.equal(fourth.result.conversation.state, "ready");
  assert.match(fourth.result.conversation.turns.at(-1).assistantMessage.text, /^Thursday checklist:/u);
  assert.deepEqual(fixture.counts(), { bindCalls: 4, approveCalls: 4, executeCalls: 4 });

  const successReplay = await service.actOnConversation(
    created.conversation.conversationId,
    fourth.executeInput,
    fourth.executionKey
  );
  assert.equal(successReplay.replayed, true);
  assert.equal(successReplay.conversation.recordDigest, fourth.result.conversation.recordDigest);
  assert.deepEqual(fixture.counts(), { bindCalls: 4, approveCalls: 4, executeCalls: 4 });

  const reopened = await service.getConversation(created.conversation.conversationId);
  assert.equal(reopened.turns.length, 4);
  assert.equal(reopened.turns.filter((turn) => turn.assistantMessage).length, 3);
  assert.equal(new Set(reopened.turns.flatMap((turn) => turn.assistantMessage?.messageId ?? [])).size, 3);
  assert.equal(reopened.turns[1].userMessage.text, correctionInput.message);
  assert.equal(reopened.turns[2].state, "failed");
  assert.equal(reopened.turns[3].contextMode, "conversation");
  assert.equal(reopened.auditEvents.filter((event) => event.eventType === "turn.execution_requested").length, 4);
  assert.equal(reopened.idempotencyRecords.filter((record) => record.action === "execute_turn").length, 4);
  assert.ok(reopened.turns.every((turn) => turn.runBinding.modelKey === "ollama-local::gpt-oss:20b"));
});
