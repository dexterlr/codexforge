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

const SUFFIX = "jarvis-cross-process-execution";
const WORKER = path.resolve(
  __dirname,
  "../../../../scripts/codexforge-jarvis-chat-cross-process-execution-worker.cjs"
);

function fixtureIdentity() {
  return Object.freeze({
    providerId: "ollama-local",
    providerLabel: "Parent counted local fixture",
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
  async getAvailability() {
    throw new Error("Parent setup must not check provider availability.");
  },
  async generateApprovedText() {
    throw new Error("Parent setup must not generate provider output.");
  },
};

function service() {
  return createJarvisChatService({
    persistence: createJarvisChatPersistenceForTesting(SUFFIX),
    lifecycle: createJarvisChatLifecycleAdapterForTesting(SUFFIX, setupProvider),
  });
}

async function createApproved(marker, keyPrefix) {
  const instance = service();
  const created = await instance.createConversation(
    { message: `${marker}: answer this harmless local request once.` },
    `${keyPrefix}-create`
  );
  const binding = created.conversation.turns.at(-1).runBinding;
  assert.ok(binding);
  const approved = await instance.actOnConversation(created.conversation.conversationId, {
    action: "approve-turn",
    expectedRevision: created.conversation.revision,
    approvalScopeHash: binding.approvalScopeHash,
    acknowledgement: true,
  }, `${keyPrefix}-approve`);
  return approved.conversation;
}

function providerController() {
  let availabilityCalls = 0;
  let generationCalls = 0;
  let holdGeneration = true;
  const held = [];

  const respond = (child, message, value) => {
    child.send({ type: "provider-response", requestId: message.requestId, ok: true, value });
  };

  const handle = (child, message) => {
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
      const value = {
        outputText: message.requestIncludesCrashMarker
          ? "This externally completed output must not be replayed after owner exit."
          : "Both server workers recovered this one durable response.",
        doneReason: "stop",
        totalDurationNanoseconds: 1,
        loadDurationNanoseconds: 0,
        promptEvalCount: 1,
        evalCount: 1,
      };
      if (holdGeneration) held.push(() => respond(child, message, value));
      else respond(child, message, value);
      return true;
    }
    return false;
  };

  return {
    handle,
    releaseGeneration() {
      holdGeneration = false;
      held.splice(0).forEach((release) => release());
    },
    holdGeneration() {
      holdGeneration = true;
    },
    counts: () => ({ availabilityCalls, generationCalls }),
  };
}

function launchWorker(args, controller, expectCrash = false) {
  const child = fork(WORKER, args, {
    cwd: process.cwd(),
    silent: true,
  });
  let stdout = "";
  let stderr = "";
  let readyResolve;
  let resultResolve;
  let resultReject;
  let crashWindow = false;
  const ready = new Promise((resolve) => { readyResolve = resolve; });
  const result = new Promise((resolve, reject) => {
    resultResolve = resolve;
    resultReject = reject;
  });
  child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  child.on("message", (message) => {
    if (!message || typeof message !== "object") return;
    if (message.type === "ready") readyResolve();
    else if (message.type === "crash-window") crashWindow = true;
    else if (message.type === "result") resultResolve(message.result);
    else if (message.type === "error") {
      resultReject(Object.assign(new Error(message.error.message), message.error));
    } else {
      controller.handle(child, message);
    }
  });
  child.on("error", resultReject);
  child.on("exit", (code, signal) => {
    if (expectCrash && code === 73 && crashWindow) {
      resultResolve({ crashed: true, code });
    } else if (code !== 0 && !expectCrash) {
      resultReject(new Error(`Worker exited ${code ?? signal}. stdout=${stdout} stderr=${stderr}`));
    } else if (expectCrash && !(code === 73 && crashWindow)) {
      resultReject(new Error(`Crash worker exited unexpectedly ${code ?? signal}. stdout=${stdout} stderr=${stderr}`));
    }
  });
  return {
    child,
    ready,
    result,
    start() { child.send({ type: "start" }); },
  };
}

function executeArgs(conversation, key, mode = "normal") {
  const binding = conversation.turns.at(-1).runBinding;
  return [
    SUFFIX,
    "execute",
    conversation.conversationId,
    String(conversation.revision),
    binding.approvalScopeHash,
    key,
    mode,
  ];
}

async function waitFor(predicate, label) {
  const deadline = Date.now() + 10_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("independent server workers execute once and recover an exited owner without replay", async () => {
  const repositoryRoot = path.resolve(__dirname, "../../../..");
  const workingRoot = fs.realpathSync.native(process.cwd());
  const temporaryRoot = fs.realpathSync.native(os.tmpdir());
  assert.notEqual(workingRoot, repositoryRoot);
  assert.ok(
    workingRoot.startsWith(`${temporaryRoot}${path.sep}`) &&
      !fs.lstatSync(workingRoot).isSymbolicLink()
  );
  const root = path.resolve(process.cwd(), ".codexforge", "private-alpha-tests", SUFFIX);
  assert.equal(fs.existsSync(root), false);
  const cleanup = createJarvisChatPersistenceForTesting(SUFFIX);
  const controller = providerController();

  try {
    const approved = await createApproved("CROSS_PROCESS_SUCCESS", "cross-process-success");
    const executionKey = "cross-process-success-execute";
    const left = launchWorker(executeArgs(approved, executionKey), controller);
    const right = launchWorker(executeArgs(approved, executionKey), controller);
    await Promise.all([left.ready, right.ready]);
    left.start();
    right.start();
    const firstOutcomesPromise = Promise.allSettled([left.result, right.result]);
    await waitFor(() => controller.counts().generationCalls === 1, "the first shared provider request");
    await new Promise((resolve) => setTimeout(resolve, 40));
    controller.releaseGeneration();
    const firstOutcomes = await firstOutcomesPromise;
    assert.ok(firstOutcomes.some((entry) => entry.status === "fulfilled"));
    const finalResults = [];
    for (const outcome of firstOutcomes) {
      if (outcome.status === "fulfilled") {
        finalResults.push(outcome.value);
        continue;
      }
      assert.equal(outcome.reason?.status, 409);
      const retry = launchWorker(executeArgs(approved, executionKey), controller);
      await retry.ready;
      retry.start();
      finalResults.push(await retry.result);
    }
    const [leftResult, rightResult] = finalResults;
    assert.deepEqual(controller.counts(), { availabilityCalls: 1, generationCalls: 1 });
    assert.equal(leftResult.recordDigest, rightResult.recordDigest);
    assert.equal(leftResult.state, "ready");
    assert.equal(leftResult.assistantMessageId, rightResult.assistantMessageId);
    assert.equal(leftResult.assistantText, "Both server workers recovered this one durable response.");
    assert.ok(leftResult.replayed || rightResult.replayed);

    const reloadedSuccess = await service().getConversation(approved.conversationId);
    assert.equal(reloadedSuccess.recordDigest, leftResult.recordDigest);
    assert.equal(reloadedSuccess.auditEvents.filter((event) => event.eventType === "turn.execution_requested").length, 1);
    assert.equal(reloadedSuccess.idempotencyRecords.filter((record) => record.action === "execute_turn").length, 1);

    controller.holdGeneration();
    const crashApproved = await createApproved("CROSS_PROCESS_CRASH", "cross-process-crash");
    const crashKey = "cross-process-crash-execute";
    const crashWorker = launchWorker(
      executeArgs(crashApproved, crashKey, "crash-after-provider"),
      controller,
      true
    );
    await crashWorker.ready;
    crashWorker.start();
    await waitFor(() => controller.counts().generationCalls === 2, "the crash-window provider request");
    controller.releaseGeneration();
    const crashResult = await crashWorker.result;
    assert.deepEqual(crashResult, { crashed: true, code: 73 });
    assert.deepEqual(controller.counts(), { availabilityCalls: 2, generationCalls: 2 });

    const interrupted = await service().getConversation(crashApproved.conversationId);
    assert.equal(interrupted.state, "executing");
    assert.equal(interrupted.pendingOperation?.action, "execute_turn");
    assert.equal(interrupted.turns.at(-1).assistantMessage, null);

    const recovery = launchWorker([
      SUFFIX,
      "recover",
      crashApproved.conversationId,
      String(interrupted.revision),
      "-",
      "cross-process-crash-recover",
      "normal",
    ], controller);
    await recovery.ready;
    recovery.start();
    const recovered = await recovery.result;
    assert.equal(recovered.state, "failed");
    assert.equal(recovered.failureCode, "execution_interrupted");
    assert.equal(recovered.assistantMessageId, null);
    assert.equal(recovered.pendingOperation, null);
    assert.deepEqual(controller.counts(), { availabilityCalls: 2, generationCalls: 2 });

    const exactReplay = launchWorker(executeArgs(crashApproved, crashKey), controller);
    await exactReplay.ready;
    exactReplay.start();
    const replayed = await exactReplay.result;
    assert.equal(replayed.replayed, true);
    assert.equal(replayed.recordDigest, recovered.recordDigest);
    assert.equal(replayed.failureCode, "execution_interrupted");
    assert.deepEqual(controller.counts(), { availabilityCalls: 2, generationCalls: 2 });

    const reloadedFailure = await service().getConversation(crashApproved.conversationId);
    assert.equal(reloadedFailure.recordDigest, recovered.recordDigest);
    assert.equal(reloadedFailure.auditEvents.filter((event) => event.eventType === "turn.execution_requested").length, 1);
    assert.equal(reloadedFailure.auditEvents.filter((event) => event.eventType === "turn.reconciled").length, 1);
    assert.equal(reloadedFailure.idempotencyRecords.filter((record) => record.action === "execute_turn").length, 1);
    assert.equal(reloadedFailure.idempotencyRecords.filter((record) => record.action === "recover_turn").length, 1);
  } finally {
    await cleanup.cleanupTestData();
    const segments = [".codexforge", "private-alpha-tests", SUFFIX];
    if (creatorNativeRootExists(segments)) {
      openCreatorNativeRoot(segments, "removable").removeRoot();
    }
  }
  assert.equal(fs.existsSync(root), false);
});
