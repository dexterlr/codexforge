/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const SUFFIX = "brain-routing-lifecycle";
const CHILD_ENV = "CODEXFORGE_JARVIS_BRAIN_ROUTING_NATIVE_CHILD";

function createDisposableNativeWorkingRoot() {
  const repositoryRoot = path.resolve(__dirname, "../../../..");
  const temporaryRoot = fs.realpathSync.native(os.tmpdir());
  const workingRoot = fs.mkdtempSync(
    path.join(temporaryRoot, "codexforge-jarvis-brain-routing-")
  );
  const resolvedWorkingRoot = fs.realpathSync.native(workingRoot);
  assert.ok(
    resolvedWorkingRoot.startsWith(`${temporaryRoot}${path.sep}`),
    "Brain routing lifecycle storage must be a child of TEMP"
  );
  assert.equal(
    fs.lstatSync(resolvedWorkingRoot).isSymbolicLink(),
    false,
    "Brain routing lifecycle storage must not be a reparse-point alias"
  );

  const sourceAddon = path.join(
    repositoryRoot,
    "build",
    "Release",
    "codexforge_creator_filesystem.node"
  );
  const sourceStat = fs.lstatSync(sourceAddon);
  assert.equal(sourceStat.isFile(), true, "the audited native filesystem addon is required");
  assert.equal(sourceStat.isSymbolicLink(), false, "the native addon source must not be an alias");
  const releaseDirectory = path.join(resolvedWorkingRoot, "build", "Release");
  fs.mkdirSync(releaseDirectory, { recursive: true });
  fs.copyFileSync(
    sourceAddon,
    path.join(releaseDirectory, "codexforge_creator_filesystem.node"),
    fs.constants.COPYFILE_EXCL
  );
  return resolvedWorkingRoot;
}

function removeDisposableNativeWorkingRoot(workingRoot) {
  const removableRoot = fs.realpathSync.native(workingRoot);
  const temporaryRoot = fs.realpathSync.native(os.tmpdir());
  assert.ok(removableRoot.startsWith(`${temporaryRoot}${path.sep}`));
  assert.equal(fs.lstatSync(removableRoot).isSymbolicLink(), false);
  fs.rmSync(removableRoot, { recursive: true, force: false });
}

if (process.env[CHILD_ENV] !== "1") {
  test("opted-in Brain decisions freeze once, survive retry, and preserve exact result provenance", () => {
    const disposableWorkingRoot = createDisposableNativeWorkingRoot();
    try {
      const testDataRoot = path.join(
        disposableWorkingRoot,
        ".codexforge",
        "private-alpha-tests",
        SUFFIX
      );
      assert.equal(fs.existsSync(testDataRoot), false, "the create-new test root must begin absent");
      const childEnvironment = { ...process.env, [CHILD_ENV]: "1" };
      delete childEnvironment.NODE_TEST_CONTEXT;
      const child = spawnSync(process.execPath, ["--test", __filename], {
        cwd: disposableWorkingRoot,
        encoding: "utf8",
        env: childEnvironment,
        timeout: 30_000,
        windowsHide: true,
      });
      assert.equal(
        child.status,
        0,
        `TEMP Brain lifecycle child failed. stdout=${child.stdout} stderr=${child.stderr}`
      );
      assert.match(child.stdout, /\bpass 1\b/u, "the TEMP child must execute the lifecycle test");
    } finally {
      removeDisposableNativeWorkingRoot(disposableWorkingRoot);
    }
  });
} else {
require("../../../../scripts/codexforge-brain-runtime.cjs");

const { createJarvisChatService } = require("./jarvis-chat-service.server.ts");
const {
  createJarvisChatPersistenceForTesting,
} = require("./jarvis-chat-persistence.server.ts");
const {
  readJarvisChatModelRequest,
} = require("./jarvis-chat-envelope.server.ts");
const {
  fetchJarvisChatConversation,
} = require("./jarvis-chat-api-client.ts");
const { JarvisChatPolicyError } = require("./jarvis-chat-policy.ts");

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

function lifecycleFixture() {
  const runs = new Map();
  let bindCalls = 0;
  let approveCalls = 0;
  let executeCalls = 0;
  return {
    counts: () => ({ bindCalls, approveCalls, executeCalls }),
    lifecycle: {
      identity: {
        modelKey: "ollama-local::gpt-oss:120b",
        runtimeModel: "gpt-oss:120b",
        installedDigest: "714d86958b6e870a9320e78126ac1ce3477727a1cd9bf7194b8ace0d84c62fd8",
        maximumOutputTokens: 4096,
        thinkLevel: "medium",
      },
      async bindRun(input) {
        bindCalls += 1;
        const run = {
          runId: hash(`run:${input.conversationId}:${input.turnId}`).slice(0, 24),
          revision: 1,
          approvalScopeHash: hash(`scope:${input.ownershipBindingId}:${input.instruction}`),
          request: {
            modelKey: "ollama-local::gpt-oss:120b",
            modelPreferenceLabel: "gpt-oss:120b",
          },
        };
        runs.set(run.runId, run);
        return run;
      },
      async recoverBoundRun(input) {
        return [...runs.values()].find((run) =>
          run.runId === hash(`run:${input.conversationId}:${input.turnId}`).slice(0, 24)
        ) ?? null;
      },
      async getRun(input) {
        return runs.get(input.runId);
      },
      async approveRun(input) {
        approveCalls += 1;
        const run = runs.get(input.runId);
        assert.equal(run.revision, input.expectedRunRevision);
        assert.equal(run.approvalScopeHash, input.approvalScopeHash);
        const approved = { ...run, revision: run.revision + 1, state: "approved" };
        runs.set(run.runId, approved);
        return approved;
      },
      async executeRun(input) {
        executeCalls += 1;
        const run = runs.get(input.runId);
        assert.equal(run.revision, input.expectedRunRevision);
        assert.equal(await input.admitProviderStart(), true);
        const completed = {
          ...run,
          revision: run.revision + 1,
          state: "succeeded",
        };
        runs.set(run.runId, completed);
        return {
          run: completed,
          outputText: `Synthetic 120B response ${executeCalls}.`,
          replayed: false,
          responseStatus: 200,
          errorCode: null,
          safeErrorMessage: null,
        };
      },
      async cancelRun() {
        throw new Error("Brain routing fixture does not cancel runs.");
      },
      async reconcileRun(input) {
        return runs.get(input.runId);
      },
      async readKillSwitch() {
        return { killSwitchEngaged: false, killSwitchSources: [] };
      },
    },
  };
}

function brainFixture() {
  const decisions = new Map();
  const attempts = new Map();
  const calls = [];
  let uniqueTurns = 0;
  return {
    calls,
    uniqueTurns: () => uniqueTurns,
    async route(input) {
      calls.push({ ...input });
      if (decisions.has(input.turnKey)) return decisions.get(input.turnKey);
      const attempt = (attempts.get(input.turnKey) ?? 0) + 1;
      attempts.set(input.turnKey, attempt);
      if (input.question.includes("explicit recovery") && attempt === 1) {
        throw new JarvisChatPolicyError(
          409,
          "brain_consultation_pending",
          "Synthetic consultation is still active."
        );
      }
      uniqueTurns += 1;
      let decision;
      if (input.question.includes("remembered answer")) {
        decision = {
          route: "memory",
          reason: "A grounded project fact directly answers this question.",
          answer: "The verified project answer is Thursday.",
          guidance: "",
          teacherModel: null,
          inputTokens: 0,
          outputTokens: 0,
        };
      } else if (input.question.includes("teacher method")) {
        decision = {
          route: "teacher",
          reason: "A bounded teacher consultation supplied a reusable check.",
          answer: null,
          guidance: "Check the boundary with an independent invariant before answering.",
          teacherModel: "synthetic-chatgpt-teacher",
          inputTokens: 41,
          outputTokens: 17,
        };
      } else {
        decision = {
          route: "local",
          reason: input.localOnly ? "This source must stay local." : "Local guidance is sufficient.",
          answer: null,
          guidance: "Use the verified Thursday correction and state any unknown explicitly.",
          teacherModel: null,
          inputTokens: 0,
          outputTokens: 0,
        };
      }
      decisions.set(input.turnKey, decision);
      return decision;
    },
  };
}

async function approveAndExecute(service, conversation, prefix) {
  const binding = conversation.turns.at(-1).runBinding;
  assert.ok(binding);
  const approved = await service.actOnConversation(conversation.conversationId, {
    action: "approve-turn",
    expectedRevision: conversation.revision,
    approvalScopeHash: binding.approvalScopeHash,
    acknowledgement: true,
  }, `${prefix}-approve-key`);
  return service.actOnConversation(conversation.conversationId, {
    action: "execute-turn",
    expectedRevision: approved.conversation.revision,
    approvalScopeHash: approved.conversation.turns.at(-1).runBinding.approvalScopeHash,
    acknowledgement: true,
  }, `${prefix}-execute-key`);
}

test("opted-in Brain decisions freeze once, survive retry, and preserve exact result provenance", async () => {
  const disposableWorkingRoot = fs.realpathSync.native(process.cwd());
  const temporaryRoot = fs.realpathSync.native(os.tmpdir());
  assert.ok(disposableWorkingRoot.startsWith(`${temporaryRoot}${path.sep}`));
  assert.equal(fs.lstatSync(disposableWorkingRoot).isSymbolicLink(), false);
  const testDataRoot = path.join(
    disposableWorkingRoot,
    ".codexforge",
    "private-alpha-tests",
    SUFFIX
  );
  assert.equal(fs.existsSync(testDataRoot), false, "the create-new test root must begin absent");
  const nativePersistence = createJarvisChatPersistenceForTesting(SUFFIX);
  let failNextDecisionPublication = false;
  const persistence = {
    ...nativePersistence,
    async commitConversation(input) {
      const previous = input.expected.turns.at(-1)?.brainRouting;
      const next = input.next.turns.at(-1)?.brainRouting;
      if (
        failNextDecisionPublication &&
        previous?.decision === null &&
        next?.decision !== null
      ) {
        failNextDecisionPublication = false;
        throw new Error("synthetic decision publication interruption");
      }
      return nativePersistence.commitConversation(input);
    },
  };
  const lifecycle = lifecycleFixture();
  const brain = brainFixture();
  let clock = Date.parse("2026-12-01T09:00:00.000Z");
  const service = createJarvisChatService({
    persistence,
    lifecycle: lifecycle.lifecycle,
    brainRouter: brain.route,
    now: () => clock++,
  });

  try {
    const createInput = {
      message: "What is the remembered answer for this project?",
      brainMode: "on",
    };
    const created = await service.createConversation(
      createInput,
      "brain-memory-create-key"
    );
    const memoryTurn = created.conversation.turns[0];
    assert.equal(created.conversation.state, "ready");
    assert.equal(memoryTurn.state, "succeeded");
    assert.equal(memoryTurn.userMessage.text, createInput.message);
    assert.equal(memoryTurn.assistantMessage.text, "The verified project answer is Thursday.");
    assert.equal(memoryTurn.runBinding, null);
    assert.equal(memoryTurn.brainRouting.decision.route, "memory");
    assert.equal(memoryTurn.brainRouting.resultOrigin, "brain-memory");
    assert.deepEqual(lifecycle.counts(), { bindCalls: 0, approveCalls: 0, executeCalls: 0 });

    const memoryReplay = await service.createConversation(
      createInput,
      "brain-memory-create-key"
    );
    assert.equal(memoryReplay.replayed, true);
    assert.equal(memoryReplay.conversation.recordDigest, created.conversation.recordDigest);
    assert.equal(brain.calls.length, 1);

    const localInput = {
      action: "append-turn",
      expectedRevision: memoryReplay.conversation.revision,
      message: "Apply the local method to the corrected plan.",
      contextMode: "conversation",
      brainMode: "local-only",
    };
    failNextDecisionPublication = true;
    await assert.rejects(
      service.actOnConversation(
        created.conversation.conversationId,
        localInput,
        "brain-local-append-key"
      ),
      /synthetic decision publication interruption/u
    );
    const local = await service.actOnConversation(
      created.conversation.conversationId,
      localInput,
      "brain-local-append-key"
    );
    const localTurn = local.conversation.turns.at(-1);
    assert.equal(localTurn.brainRouting.decision.route, "local");
    assert.equal(localTurn.brainRouting.mode, "local-only");
    assert.equal(brain.calls.at(-2).localOnly, true);
    assert.equal(brain.calls.at(-1).localOnly, true);
    assert.equal(localTurn.brainRouting.resultOrigin, null);
    assert.equal(brain.calls.at(-1).turnKey, brain.calls.at(-2).turnKey);
    assert.equal(brain.calls.at(-2).recovering, undefined);
    assert.equal(brain.calls.at(-1).recovering, true);
    assert.equal(brain.uniqueTurns(), 2);
    const localRequest = readJarvisChatModelRequest(localTurn.envelope.providerVisibleRequest);
    assert.equal(localRequest.messages.at(-1).content, localInput.message);
    assert.ok(localRequest.messages.some((entry) =>
      entry.role === "assistant" && entry.content.startsWith("BRAIN_REFERENCE_JSON\n")
    ));
    const localCompleted = await approveAndExecute(service, local.conversation, "brain-local");
    assert.equal(
      localCompleted.conversation.turns.at(-1).brainRouting.resultOrigin,
      "ollama-local"
    );
    assert.equal(
      localCompleted.conversation.turns.at(-1).runBinding.modelKey,
      "ollama-local::gpt-oss:120b"
    );

    const teacherInput = {
      action: "append-turn",
      expectedRevision: localCompleted.conversation.revision,
      message: "Use the teacher method on this boundary question.",
      contextMode: "conversation",
      brainMode: "on",
    };
    const teacher = await service.actOnConversation(
      created.conversation.conversationId,
      teacherInput,
      "brain-teacher-append-key"
    );
    const teacherTurn = teacher.conversation.turns.at(-1);
    assert.equal(brain.calls.at(-1).localOnly, undefined, "one private turn must not change the following turn");
    assert.equal(teacherTurn.userMessage.text, teacherInput.message);
    assert.equal(teacherTurn.brainRouting.decision.teacherModel, "synthetic-chatgpt-teacher");
    assert.equal(teacherTurn.brainRouting.decision.inputTokens, 41);
    assert.equal(teacherTurn.brainRouting.decision.outputTokens, 17);
    const teacherRequest = readJarvisChatModelRequest(teacherTurn.envelope.providerVisibleRequest);
    assert.equal(teacherRequest.messages.at(-1).content, teacherInput.message);
    const teacherCompleted = await approveAndExecute(service, teacher.conversation, "brain-teacher");
    assert.equal(
      teacherCompleted.conversation.turns.at(-1).brainRouting.resultOrigin,
      "brain-teacher-guided-local"
    );

    const ordinaryInput = {
      action: "append-turn",
      expectedRevision: teacherCompleted.conversation.revision,
      message: "Continue through the historical ordinary local path.",
      contextMode: "conversation",
    };
    const ordinary = await service.actOnConversation(
      created.conversation.conversationId,
      ordinaryInput,
      "brain-off-append-key"
    );
    assert.equal(ordinary.conversation.turns.at(-1).brainRouting, undefined);
    const ordinaryCompleted = await approveAndExecute(service, ordinary.conversation, "brain-off");
    assert.equal(brain.uniqueTurns(), 3, "missing brainMode must preserve the old path");

    const recoveryInput = {
      action: "append-turn",
      expectedRevision: ordinaryCompleted.conversation.revision,
      message: "Use explicit recovery for this local route.",
      contextMode: "conversation",
      brainMode: "local-only",
    };
    await assert.rejects(
      service.actOnConversation(
        created.conversation.conversationId,
        recoveryInput,
        "brain-recovery-append-key"
      ),
      (error) => error?.code === "brain_consultation_pending"
    );
    const interrupted = await service.getConversation(created.conversation.conversationId);
    assert.equal(interrupted.state, "binding");
    assert.equal(interrupted.turns.at(-1).brainRouting.decision, null);
    assert.equal(interrupted.turns.at(-1).brainRouting.mode, "local-only");
    const recovered = await service.actOnConversation(
      created.conversation.conversationId,
      { action: "recover-turn", expectedRevision: interrupted.revision },
      "brain-recovery-action-key"
    );
    assert.equal(brain.calls.at(-1).recovering, true);
    assert.equal(brain.calls.at(-1).localOnly, true);
    assert.equal(recovered.conversation.turns.at(-1).brainRouting.decision.route, "local");
    const recoveryCompleted = await approveAndExecute(
      service,
      recovered.conversation,
      "brain-recovery"
    );

    const gmailInput = {
      action: "append-turn",
      expectedRevision: recoveryCompleted.conversation.revision,
      message: "Summarize this restricted source with local guidance.",
      contextMode: "conversation",
      brainMode: "on",
      gmailSource: {
        mailboxKey: "a".repeat(64),
        id: "synthetic-message-id",
        fingerprint: "b".repeat(64),
      },
    };
    const gmail = await service.actOnConversation(
      created.conversation.conversationId,
      gmailInput,
      "brain-gmail-append-key"
    );
    assert.equal(brain.calls.at(-1).localOnly, true);
    assert.equal(gmail.conversation.turns.at(-1).brainRouting.decision.route, "local");

    const reopened = await service.getConversation(created.conversation.conversationId);
    assert.equal(reopened.turns[0].brainRouting.resultOrigin, "brain-memory");
    assert.equal(reopened.turns[1].brainRouting.resultOrigin, "ollama-local");
    assert.equal(reopened.turns[2].brainRouting.resultOrigin, "brain-teacher-guided-local");
    assert.equal(reopened.turns[3].brainRouting, undefined);
    assert.equal(reopened.turns[4].brainRouting.resultOrigin, "ollama-local");
    assert.deepEqual(lifecycle.counts(), { bindCalls: 5, approveCalls: 4, executeCalls: 4 });

    const privateInput = { ...createInput, brainMode: "local-only" };
    const privateKey = "brain-local-only-create-key";
    const privateResult = await service.createConversation(privateInput, privateKey);
    assert.equal(brain.calls.at(-1).localOnly, true);
    assert.equal(privateResult.conversation.turns[0].brainRouting.mode, "local-only");
    assert.equal(privateResult.conversation.turns[0].brainRouting.decision.route, "memory");
    await assert.rejects(service.createConversation(createInput, privateKey), { code: "idempotency_conflict" });
    assert.equal((await service.createConversation(privateInput, privateKey)).replayed, true);

    const originalFetch = global.fetch;
    try {
      global.fetch = async () => new Response(JSON.stringify({ ok: true, result: reopened }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
      const browserRead = await fetchJarvisChatConversation(reopened.conversationId);
      assert.equal(browserRead.turns[1].brainRouting.mode, "local-only");
      assert.equal(browserRead.turns[2].brainRouting.decision.teacherModel, "synthetic-chatgpt-teacher");

      const crossed = JSON.parse(JSON.stringify(reopened));
      crossed.turns[2].brainRouting.resultOrigin = "brain-memory";
      global.fetch = async () => new Response(JSON.stringify({ ok: true, result: crossed }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
      await assert.rejects(
        fetchJarvisChatConversation(reopened.conversationId),
        /crossed its Brain route provenance/u
      );
      crossed.turns[2].brainRouting.resultOrigin = "brain-teacher-guided-local";
      crossed.turns[2].brainRouting.mode = "local-only";
      await assert.rejects(
        fetchJarvisChatConversation(reopened.conversationId),
        /crossed its Brain route provenance/u
      );
    } finally {
      global.fetch = originalFetch;
    }
  } finally {
    await nativePersistence.cleanupTestData();
  }
});
}
