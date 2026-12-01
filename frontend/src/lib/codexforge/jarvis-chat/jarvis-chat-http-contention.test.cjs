/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { fork } = require("node:child_process");
require("../../../../scripts/codexforge-brain-runtime.cjs");

const {
  creatorNativeRootExists,
  openCreatorNativeRoot,
} = require("../creator/creator-native-filesystem.server.ts");
const {
  createJarvisChatLifecycleAdapterForTesting,
} = require("./jarvis-chat-private-alpha-adapter.server.ts");
const {
  createJarvisChatPersistenceForTesting,
} = require("./jarvis-chat-persistence.server.ts");
const { createJarvisChatService } = require("./jarvis-chat-service.server.ts");

const SUFFIX = "jarvis-http-client-contention";
const SHARED_UUID = "4cb844d0-b922-4b91-8141-75c82d5f8db9";
const DISTINCT_UUID = "29e4c943-a7a5-4a7f-9d8e-95af705283d1";
const EXPECTED_KEY = `jarvis-chat-ui-${SHARED_UUID}`;
const WORKER = path.resolve(
  __dirname,
  "../../../../scripts/codexforge-jarvis-chat-http-client-worker.cjs"
);

function fixtureIdentity() {
  return Object.freeze({
    providerId: "ollama-local",
    providerLabel: "HTTP parent setup fixture",
    modelId: "gpt-oss:20b",
    modelLabel: "gpt-oss:20b",
    modelKey: "ollama-local::gpt-oss:20b",
    locality: "local",
    dataBoundary: "local-machine",
    costClass: "local-no-provider-token-charge",
    approvedMaximumOutputTokens: 4096,
  });
}

const setupProvider = {
  identity: fixtureIdentity(),
  async getAvailability() { throw new Error("Setup must not call provider availability."); },
  async generateApprovedText() { throw new Error("Setup must not generate output."); },
};

function service() {
  return createJarvisChatService({
    persistence: createJarvisChatPersistenceForTesting(SUFFIX),
    lifecycle: createJarvisChatLifecycleAdapterForTesting(SUFFIX, setupProvider),
  });
}

async function createApproved(label) {
  const instance = service();
  const created = await instance.createConversation(
    { message: `${label}: return one harmless local response.` },
    `${label}-create`
  );
  const binding = created.conversation.turns.at(-1).runBinding;
  const approved = await instance.actOnConversation(created.conversation.conversationId, {
    action: "approve-turn",
    expectedRevision: created.conversation.revision,
    approvalScopeHash: binding.approvalScopeHash,
    acknowledgement: true,
  }, `${label}-approve`);
  return approved.conversation;
}

function providerController() {
  let availabilityCalls = 0;
  let generationCalls = 0;
  let hold = true;
  const held = [];
  const respond = (child, message, value) => child.send({
    type: "provider-response",
    requestId: message.requestId,
    ok: true,
    value,
  });
  return {
    handle(child, message) {
      if (message.type === "provider-availability") {
        availabilityCalls += 1;
        respond(child, message, {
          providerAvailable: true,
          modelAvailable: true,
          quotaState: "not-applicable",
          errorCode: null,
          safeErrorMessage: null,
        });
        return true;
      }
      if (message.type === "provider-generation") {
        generationCalls += 1;
        assert.equal(message.model, "gpt-oss:20b");
        assert.equal(message.maximumOutputTokens, 4096);
        const release = () => respond(child, message, {
          outputText: "Both HTTP clients recovered this one immutable response.",
          doneReason: "stop",
          totalDurationNanoseconds: 1,
          loadDurationNanoseconds: 0,
          promptEvalCount: 1,
          evalCount: 1,
        });
        if (hold) held.push(release);
        else release();
        return true;
      }
      return false;
    },
    release() {
      hold = false;
      held.splice(0).forEach((release) => release());
    },
    resetHold() { hold = true; },
    counts: () => ({ availabilityCalls, generationCalls }),
  };
}

const activeWorkers = new Set();

function launchClient(conversation, controller, uuid = SHARED_UUID) {
  const binding = conversation.turns.at(-1).runBinding;
  const child = fork(WORKER, [
    SUFFIX,
    conversation.conversationId,
    String(conversation.revision),
    binding.approvalScopeHash,
    uuid,
  ], { cwd: process.cwd(), silent: true });
  activeWorkers.add(child);
  const pending = new Map();
  let sequence = 0;
  let readyResolve;
  let readyReject;
  let readySettled = false;
  let stdout = "";
  let stderr = "";
  const ready = new Promise((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  child.on("message", (message) => {
    if (!message || typeof message !== "object") return;
    if (message.type === "ready") {
      readySettled = true;
      readyResolve();
    }
    else if (message.type === "command-result") {
      const waiting = pending.get(message.commandId);
      if (!waiting) return;
      pending.delete(message.commandId);
      waiting.resolve(message);
    } else {
      controller.handle(child, message);
    }
  });
  child.on("exit", (code, signal) => {
    activeWorkers.delete(child);
    if (!readySettled) {
      readySettled = true;
      readyReject(new Error(`HTTP client worker exited before ready ${code ?? signal}. stdout=${stdout} stderr=${stderr}`));
    }
    for (const waiting of pending.values()) {
      waiting.reject(new Error(`HTTP client worker exited ${code ?? signal}. stdout=${stdout} stderr=${stderr}`));
    }
    pending.clear();
  });
  const command = (name) => {
    const commandId = `${process.pid}-${++sequence}`;
    return new Promise((resolve, reject) => {
      pending.set(commandId, { resolve, reject });
      child.send({ type: "command", commandId, command: name });
    });
  };
  return { child, ready, command };
}

async function closeClient(client) {
  if (!client.child.connected) return;
  await client.command("shutdown").catch(() => undefined);
}

async function waitFor(predicate, label) {
  const deadline = Date.now() + 10_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function runRace(conversation, controller, uuids = [SHARED_UUID, SHARED_UUID]) {
  const generationBefore = controller.counts().generationCalls;
  const left = launchClient(conversation, controller, uuids[0]);
  const right = launchClient(conversation, controller, uuids[1]);
  await Promise.all([left.ready, right.ready]);
  const outcomesPromise = Promise.all([left.command("execute"), right.command("execute")]);
  await waitFor(
    () => controller.counts().generationCalls === generationBefore + 1,
    "the HTTP fixture generation"
  );
  await new Promise((resolve) => setTimeout(resolve, 40));
  controller.release();
  const outcomes = await outcomesPromise;
  const winnerIndex = outcomes.findIndex((entry) => entry.ok);
  const loserIndex = outcomes.findIndex((entry) => !entry.ok);
  assert.notEqual(winnerIndex, -1);
  assert.notEqual(loserIndex, -1);
  const clients = [left, right];
  return {
    winner: outcomes[winnerIndex],
    loser: outcomes[loserIndex],
    winnerClient: clients[winnerIndex],
    loserClient: clients[loserIndex],
    clients,
  };
}

test("real routes preserve one execution across contention, response loss, retry, and refresh", async () => {
  const repositoryRoot = path.resolve(__dirname, "../../../..");
  const workingRoot = fs.realpathSync.native(process.cwd());
  const temporaryRoot = fs.realpathSync.native(os.tmpdir());
  assert.notEqual(workingRoot, repositoryRoot);
  assert.ok(workingRoot.startsWith(`${temporaryRoot}${path.sep}`));
  const root = path.resolve(process.cwd(), ".codexforge", "private-alpha-tests", SUFFIX);
  assert.equal(fs.existsSync(root), false);
  const cleanup = createJarvisChatPersistenceForTesting(SUFFIX);
  const controller = providerController();

  try {
    const retryConversation = await createApproved("http-contention-retry");
    const retryRace = await runRace(retryConversation, controller);
    assert.equal(retryRace.loser.error.status, 409);
    assert.equal(retryRace.loser.error.code, "lifecycle_conflict");
    assert.deepEqual(retryRace.loser.error.keys, [EXPECTED_KEY]);
    assert.deepEqual(retryRace.winner.value.keys, [EXPECTED_KEY]);
    assert.deepEqual(controller.counts(), { availabilityCalls: 1, generationCalls: 1 });

    const retried = await retryRace.loserClient.command("execute");
    assert.equal(retried.ok, true);
    assert.equal(retried.value.result.replayed, true);
    assert.deepEqual(retried.value.keys, [EXPECTED_KEY]);
    assert.equal(retried.value.result.recordDigest, retryRace.winner.value.result.recordDigest);
    assert.equal(retried.value.result.assistantMessageId, retryRace.winner.value.result.assistantMessageId);
    assert.deepEqual(controller.counts(), { availabilityCalls: 1, generationCalls: 1 });
    await Promise.all(retryRace.clients.map(closeClient));

    controller.resetHold();
    const refreshConversation = await createApproved("http-contention-refresh");
    const refreshRace = await runRace(refreshConversation, controller);
    assert.equal(refreshRace.loser.error.code, "lifecycle_conflict");
    assert.deepEqual(refreshRace.loser.error.keys, [EXPECTED_KEY]);
    assert.deepEqual(controller.counts(), { availabilityCalls: 2, generationCalls: 2 });

    const refreshed = await refreshRace.loserClient.command("refresh");
    assert.equal(refreshed.ok, true);
    assert.equal(refreshed.value.result.retiredCount, 1);
    assert.equal(refreshed.value.result.recordDigest, refreshRace.winner.value.result.recordDigest);
    assert.equal(refreshed.value.result.assistantMessageId, refreshRace.winner.value.result.assistantMessageId);
    assert.deepEqual(refreshed.value.keys, []);
    assert.deepEqual(controller.counts(), { availabilityCalls: 2, generationCalls: 2 });
    await Promise.all(refreshRace.clients.map(closeClient));

    const reloaded = await service().getConversation(refreshConversation.conversationId);
    assert.equal(reloaded.recordDigest, refreshed.value.result.recordDigest);
    assert.equal(reloaded.auditEvents.filter((event) => event.eventType === "turn.execution_requested").length, 1);
    assert.equal(reloaded.idempotencyRecords.filter((record) => record.action === "execute_turn").length, 1);

    controller.resetHold();
    const distinctConversation = await createApproved("http-contention-distinct-keys");
    const distinctRace = await runRace(distinctConversation, controller, [SHARED_UUID, DISTINCT_UUID]);
    assert.equal(distinctRace.loser.error.status, 409);
    assert.equal(distinctRace.loser.error.code, "operation_conflict");
    assert.equal(new Set([
      distinctRace.loser.error.keys[0],
      distinctRace.winner.value.keys[0],
    ]).size, 2);
    assert.deepEqual(controller.counts(), { availabilityCalls: 3, generationCalls: 3 });

    const distinctRefresh = await distinctRace.loserClient.command("refresh");
    assert.equal(distinctRefresh.ok, true);
    assert.equal(distinctRefresh.value.result.retiredCount, 0);
    assert.equal(distinctRefresh.value.result.recordDigest, distinctRace.winner.value.result.recordDigest);
    assert.equal(distinctRefresh.value.result.assistantMessageId, distinctRace.winner.value.result.assistantMessageId);
    assert.deepEqual(distinctRefresh.value.keys, []);
    assert.deepEqual(controller.counts(), { availabilityCalls: 3, generationCalls: 3 });
    const boundedRetry = await distinctRace.loserClient.command("execute");
    assert.equal(boundedRetry.ok, false);
    assert.equal(boundedRetry.error.status, 409);
    assert.equal(boundedRetry.error.code, "revision_conflict");
    assert.equal(boundedRetry.error.keys.length, 2);
    assert.notEqual(boundedRetry.error.keys[0], boundedRetry.error.keys[1]);
    assert.deepEqual(controller.counts(), { availabilityCalls: 3, generationCalls: 3 });
    await Promise.all(distinctRace.clients.map(closeClient));

    controller.resetHold();
    const interruptedConversation = await createApproved("http-response-interrupted-after-commit");
    const interruptedClient = launchClient(interruptedConversation, controller);
    await interruptedClient.ready;
    const interruptedPromise = interruptedClient.command("execute-drop-response");
    await waitFor(
      () => controller.counts().generationCalls === 4,
      "the response-interruption fixture generation"
    );
    controller.release();
    const interrupted = await interruptedPromise;
    assert.equal(interrupted.ok, false);
    assert.equal(interrupted.error.name, "TypeError");
    assert.equal(interrupted.error.status, null);
    assert.deepEqual(interrupted.error.keys, [EXPECTED_KEY]);
    assert.deepEqual(controller.counts(), { availabilityCalls: 4, generationCalls: 4 });

    const recoveredRefresh = await interruptedClient.command("refresh");
    assert.equal(recoveredRefresh.ok, true);
    assert.equal(recoveredRefresh.value.result.retiredCount, 1);
    assert.notEqual(recoveredRefresh.value.result.assistantMessageId, null);
    assert.deepEqual(recoveredRefresh.value.keys, []);
    assert.deepEqual(controller.counts(), { availabilityCalls: 4, generationCalls: 4 });
    const recoveredConversation = await service().getConversation(interruptedConversation.conversationId);
    assert.equal(recoveredConversation.recordDigest, recoveredRefresh.value.result.recordDigest);
    assert.equal(recoveredConversation.auditEvents.filter((event) => event.eventType === "turn.execution_requested").length, 1);
    assert.equal(recoveredConversation.idempotencyRecords.filter((record) => record.action === "execute_turn").length, 1);
    await closeClient(interruptedClient);
  } finally {
    await Promise.all([...activeWorkers].map(async (child) => {
      if (child.connected) child.disconnect();
      if (!child.killed) child.kill();
    }));
    await cleanup.cleanupTestData();
    const segments = [".codexforge", "private-alpha-tests", SUFFIX];
    if (creatorNativeRootExists(segments)) {
      openCreatorNativeRoot(segments, "removable").removeRoot();
    }
  }
  assert.equal(fs.existsSync(root), false);
});
