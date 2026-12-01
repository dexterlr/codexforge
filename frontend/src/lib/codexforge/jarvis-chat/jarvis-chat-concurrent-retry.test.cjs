/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
require("../../../../scripts/codexforge-brain-runtime.cjs");

const {
  createJarvisChatLifecycleAdapterForTesting,
} = require("./jarvis-chat-private-alpha-adapter.server.ts");
const {
  creatorNativeRootExists,
  openCreatorNativeRoot,
} = require("../creator/creator-native-filesystem.server.ts");
const {
  createJarvisChatPersistenceForTesting,
} = require("./jarvis-chat-persistence.server.ts");
const { createJarvisChatService } = require("./jarvis-chat-service.server.ts");

const SUFFIX = "jarvis-two-tab-retry";

function fixtureIdentity() {
  return Object.freeze({
    providerId: "ollama-local",
    providerLabel: "Counted local fixture",
    modelId: "gpt-oss:20b",
    modelLabel: "gpt-oss:20b",
    modelKey: "ollama-local::gpt-oss:20b",
    locality: "local",
    dataBoundary: "local-machine",
    costClass: "local-no-provider-token-charge",
    approvedMaximumOutputTokens: 4096,
  });
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function countedProvider() {
  const gates = new Map();
  let availabilityCalls = 0;
  let generationCalls = 0;

  const gateFor = (marker) => {
    const gate = { started: deferred(), release: deferred() };
    gates.set(marker, gate);
    return gate;
  };

  return {
    provider: {
      identity: fixtureIdentity(),
      async getAvailability() {
        availabilityCalls += 1;
        return {
          providerAvailable: true,
          modelAvailable: true,
          quotaState: "not-applicable",
          errorCode: null,
          safeErrorMessage: null,
        };
      },
      async generateApprovedText(input) {
        generationCalls += 1;
        assert.equal(input.model, "gpt-oss:20b");
        assert.equal(input.maximumOutputTokens, 4096);
        const marker = ["TWO_TAB_SUCCESS", "TWO_TAB_FAILURE"]
          .find((candidate) => input.approvedRequestText.includes(candidate));
        if (marker) {
          const gate = gates.get(marker);
          assert.ok(gate, `missing provider gate ${marker}`);
          gate.started.resolve();
          await gate.release.promise;
        }
        if (input.approvedRequestText.includes("TWO_TAB_FAILURE")) {
          throw new Error("Counted fixture provider failed this one approved attempt.");
        }
        const outputText = input.approvedRequestText.includes("SINGLE_TAB")
          ? "Ordinary single-tab response completed once."
          : "Both tabs recovered this one stored response.";
        return {
          outputText,
          doneReason: "stop",
          totalDurationNanoseconds: 1,
          loadDurationNanoseconds: 0,
          promptEvalCount: 1,
          evalCount: 1,
        };
      },
    },
    gateFor,
    counts: () => ({ availabilityCalls, generationCalls }),
  };
}

function serviceFor(provider) {
  return createJarvisChatService({
    persistence: createJarvisChatPersistenceForTesting(SUFFIX),
    lifecycle: createJarvisChatLifecycleAdapterForTesting(SUFFIX, provider),
  });
}

async function createApprovedTurn(service, marker, keyPrefix) {
  const created = await service.createConversation(
    { message: `${marker}: answer this harmless local request.` },
    `${keyPrefix}-create`
  );
  const binding = created.conversation.turns.at(-1).runBinding;
  assert.ok(binding);
  const approved = await service.actOnConversation(created.conversation.conversationId, {
    action: "approve-turn",
    expectedRevision: created.conversation.revision,
    approvalScopeHash: binding.approvalScopeHash,
    acknowledgement: true,
  }, `${keyPrefix}-approve`);
  return approved.conversation;
}

async function executeFromTwoTabs(service, conversation, key, gate) {
  const binding = conversation.turns.at(-1).runBinding;
  const input = {
    action: "execute-turn",
    expectedRevision: conversation.revision,
    approvalScopeHash: binding.approvalScopeHash,
    acknowledgement: true,
  };
  const firstRequests = [
    service.actOnConversation(conversation.conversationId, input, key),
    service.actOnConversation(conversation.conversationId, input, key),
  ];
  await gate.started.promise;
  await new Promise((resolve) => setTimeout(resolve, 25));
  gate.release.resolve();
  const settled = await Promise.allSettled(firstRequests);
  assert.ok(settled.some((entry) => entry.status === "fulfilled"), "one tab must publish the result");

  const results = [];
  for (const entry of settled) {
    if (entry.status === "fulfilled") {
      results.push(entry.value);
    } else {
      // A colliding request may fail closed while the original request owns the
      // immutable completion. The same tab retries the same body and key only.
      results.push(await serviceFor(providerFixture.provider).actOnConversation(
        conversation.conversationId,
        input,
        key
      ));
    }
  }
  return { input, results, initialSettled: settled };
}

const providerFixture = countedProvider();

test("two tabs recover one disk-backed success or failure without duplicate provider execution", async () => {
  const repositoryRoot = path.resolve(__dirname, "../../../..");
  const workingRoot = fs.realpathSync.native(process.cwd());
  const temporaryRoot = fs.realpathSync.native(os.tmpdir());
  assert.notEqual(workingRoot, repositoryRoot, "disk-backed race test must not use repository storage");
  assert.ok(
    workingRoot.startsWith(`${temporaryRoot}${path.sep}`) &&
      !fs.lstatSync(workingRoot).isSymbolicLink(),
    "disk-backed race test requires one real disposable directory under TEMP"
  );
  const root = path.resolve(process.cwd(), ".codexforge", "private-alpha-tests", SUFFIX);
  assert.equal(fs.existsSync(root), false, "disposable server-owned test root must begin absent");
  const cleanup = createJarvisChatPersistenceForTesting(SUFFIX);

  try {
    const service = serviceFor(providerFixture.provider);

    const successGate = providerFixture.gateFor("TWO_TAB_SUCCESS");
    const successApproved = await createApprovedTurn(service, "TWO_TAB_SUCCESS", "two-tab-success");
    const beforeSuccess = providerFixture.counts();
    const success = await executeFromTwoTabs(
      service,
      successApproved,
      "two-tab-success-execute",
      successGate
    );
    assert.equal(providerFixture.counts().generationCalls - beforeSuccess.generationCalls, 1);
    assert.equal(success.results[0].conversation.recordDigest, success.results[1].conversation.recordDigest);
    assert.equal(success.results[0].conversation.state, "ready");
    assert.equal(success.results[0].conversation.turns.at(-1).assistantMessage.text,
      "Both tabs recovered this one stored response.");
    assert.equal(success.results[0].conversation.turns.at(-1).assistantMessage.messageId,
      success.results[1].conversation.turns.at(-1).assistantMessage.messageId);

    const successReload = await serviceFor(providerFixture.provider)
      .getConversation(successApproved.conversationId);
    assert.equal(successReload.recordDigest, success.results[0].conversation.recordDigest);
    assert.equal(successReload.auditEvents.filter((event) => event.eventType === "turn.execution_requested").length, 1);
    assert.equal(successReload.idempotencyRecords.filter((record) => record.action === "execute_turn").length, 1);

    const failureGate = providerFixture.gateFor("TWO_TAB_FAILURE");
    const failureApproved = await createApprovedTurn(service, "TWO_TAB_FAILURE", "two-tab-failure");
    const beforeFailure = providerFixture.counts();
    const failure = await executeFromTwoTabs(
      service,
      failureApproved,
      "two-tab-failure-execute",
      failureGate
    );
    assert.equal(providerFixture.counts().generationCalls - beforeFailure.generationCalls, 1);
    assert.equal(failure.results[0].conversation.recordDigest, failure.results[1].conversation.recordDigest);
    assert.equal(failure.results[0].conversation.state, "failed");
    assert.equal(failure.results[0].conversation.turns.at(-1).assistantMessage, null);

    const failureReload = await serviceFor(providerFixture.provider)
      .getConversation(failureApproved.conversationId);
    assert.equal(failureReload.recordDigest, failure.results[0].conversation.recordDigest);
    assert.equal(failureReload.auditEvents.filter((event) => event.eventType === "turn.execution_requested").length, 1);
    assert.equal(failureReload.auditEvents.filter((event) => event.eventType === "turn.failed").length, 1);
    assert.equal(failureReload.idempotencyRecords.filter((record) => record.action === "execute_turn").length, 1);

    const singleApproved = await createApprovedTurn(service, "SINGLE_TAB", "single-tab");
    const beforeSingle = providerFixture.counts();
    const singleBinding = singleApproved.turns.at(-1).runBinding;
    const single = await service.actOnConversation(singleApproved.conversationId, {
      action: "execute-turn",
      expectedRevision: singleApproved.revision,
      approvalScopeHash: singleBinding.approvalScopeHash,
      acknowledgement: true,
    }, "single-tab-execute");
    assert.equal(providerFixture.counts().generationCalls - beforeSingle.generationCalls, 1);
    assert.equal(single.conversation.state, "ready");
    assert.equal(single.conversation.turns.at(-1).assistantMessage.text,
      "Ordinary single-tab response completed once.");

    assert.deepEqual(providerFixture.counts(), { availabilityCalls: 3, generationCalls: 3 });
    assert.ok([success, failure].every(({ results }) =>
      results.some((result) => result.replayed === true)));
  } finally {
    await cleanup.cleanupTestData();
    const segments = [".codexforge", "private-alpha-tests", SUFFIX];
    if (creatorNativeRootExists(segments)) {
      openCreatorNativeRoot(segments, "removable").removeRoot();
    }
  }
  assert.equal(fs.existsSync(root), false, "disposable server-owned test root must be removed");
});
