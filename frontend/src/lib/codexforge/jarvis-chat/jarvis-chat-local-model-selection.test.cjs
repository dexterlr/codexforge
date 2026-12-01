/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
require("../../../../scripts/codexforge-brain-runtime.cjs");

const {
  JARVIS_ACTIVE_LOCAL_MODEL_SELECTION,
  PRIVATE_ALPHA_DEFAULT_LOCAL_MODEL_SELECTION,
  PRIVATE_ALPHA_LOCAL_MODEL_SELECTIONS,
} = require("../private-alpha/private-alpha-local-models.ts");
const {
  buildPrivateAlphaApprovalScope,
  buildPrivateAlphaRunRequest,
} = require("../private-alpha/private-alpha-validation.ts");
const {
  createPrivateAlphaOllamaClientForTesting,
} = require("../private-alpha/private-alpha-ollama.server.ts");
const {
  createPrivateAlphaProviderAdapterForModelKey,
} = require("../private-alpha/private-alpha-provider-runtime.server.ts");
const { CREATOR_MODEL_ENVELOPE } = require("../creator/creator-policy.ts");
const { createJarvisChatService } = require("./jarvis-chat-service.server.ts");
const {
  createJarvisChatLifecycleAdapterForStoreTesting,
} = require("./jarvis-chat-private-alpha-adapter.server.ts");
const {
  buildPrivateAlphaApprovalScopeHash,
  PrivateAlphaStoreError,
} = require("../private-alpha/private-alpha-store.server.ts");
const { fetchJarvisChatRuntimeStatus } = require("./jarvis-chat-api-client.ts");

const MODEL_120B = PRIVATE_ALPHA_LOCAL_MODEL_SELECTIONS[1];

function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

test("new Jarvis-family runs bind exact 120B while legacy and Creator stay on 20B", async () => {
  assert.deepEqual(JARVIS_ACTIVE_LOCAL_MODEL_SELECTION, MODEL_120B);
  assert.equal(MODEL_120B.runtimeModel, "gpt-oss:120b");
  assert.equal(MODEL_120B.installedDigest, "714d86958b6e870a9320e78126ac1ce3477727a1cd9bf7194b8ace0d84c62fd8");
  assert.equal(MODEL_120B.thinkLevel, "medium");
  assert.equal(PRIVATE_ALPHA_DEFAULT_LOCAL_MODEL_SELECTION.runtimeModel, "gpt-oss:20b");
  assert.equal(PRIVATE_ALPHA_DEFAULT_LOCAL_MODEL_SELECTION.thinkLevel, "low");
  assert.equal(CREATOR_MODEL_ENVELOPE.modelKey, "ollama-local::gpt-oss:20b");
  assert.equal(CREATOR_MODEL_ENVELOPE.runtimeModel, "gpt-oss:20b");

  const request = buildPrivateAlphaRunRequest({
    requestText: "Summarize this synthetic local-only request.",
    capability: "text",
    modelPreferenceLabel: MODEL_120B.runtimeModel,
    maximumOutputTokens: 4096,
    modelKey: MODEL_120B.modelKey,
  });
  assert.equal(request.modelKey, MODEL_120B.modelKey);
  assert.equal(request.modelPreferenceLabel, MODEL_120B.runtimeModel);
  assert.equal(request.dataBoundary, "local-machine");
  const scope = buildPrivateAlphaApprovalScope({
    runId: "0123456789abcdef01234567",
    request,
    normalizedRequestHash: "a".repeat(64),
  });
  assert.equal(scope.modelKey, MODEL_120B.modelKey);
  assert.equal(scope.modelPreferenceLabel, MODEL_120B.runtimeModel);

  const service = createJarvisChatService({
    persistence: {},
    lifecycle: {
      identity: MODEL_120B,
      async readKillSwitch() {
        return { killSwitchEngaged: false, killSwitchSources: [] };
      },
    },
  });
  const status = await service.getRuntimeStatus();
  assert.equal(status.modelKey, MODEL_120B.modelKey);
  assert.equal(status.runtimeModel, MODEL_120B.runtimeModel);
});

test("120B Ollama transport requires exact digest and emits exact model, think level, and output bound", async () => {
  const requests = [];
  const client = createPrivateAlphaOllamaClientForTesting({
    selection: MODEL_120B,
    fetchFn: async (url, init) => {
      requests.push({ url: String(url), init });
      if (String(url).endsWith("/api/tags")) {
        return jsonResponse({
          models: [{ model: MODEL_120B.runtimeModel, digest: MODEL_120B.installedDigest }],
        });
      }
      return jsonResponse({
        model: MODEL_120B.runtimeModel,
        done: true,
        done_reason: "stop",
        message: { role: "assistant", content: "Synthetic local result." },
      });
    },
  });
  assert.deepEqual(await client.getAvailability(), {
    providerAvailable: true,
    modelAvailable: true,
    errorCode: null,
    safeErrorMessage: null,
  });
  const generated = await client.generateApprovedText({
    approvedRequestText: "Synthetic local request.",
    model: MODEL_120B.runtimeModel,
    maximumOutputTokens: 4096,
  });
  assert.equal(generated.model, MODEL_120B.runtimeModel);
  assert.equal(requests.length, 2);
  const body = JSON.parse(requests[1].init.body);
  assert.equal(body.model, MODEL_120B.runtimeModel);
  assert.equal(body.think, "medium");
  assert.equal(body.options.num_predict, 4096);
  assert.equal(String(requests[1].url), "http://127.0.0.1:11434/api/chat");

  const wrongDigest = createPrivateAlphaOllamaClientForTesting({
    selection: MODEL_120B,
    fetchFn: async () => jsonResponse({
      models: [{ model: MODEL_120B.runtimeModel, digest: "0".repeat(64) }],
    }),
  });
  const unavailable = await wrongDigest.getAvailability();
  assert.equal(unavailable.providerAvailable, true);
  assert.equal(unavailable.modelAvailable, false);
  assert.equal(unavailable.errorCode, "ollama_model_missing");

  const adapter = createPrivateAlphaProviderAdapterForModelKey(
    MODEL_120B.modelKey,
    { ollamaClient: client }
  );
  assert.equal(adapter.identity.modelKey, MODEL_120B.modelKey);
  assert.equal(adapter.identity.modelId, MODEL_120B.runtimeModel);
});

test("legacy 20B Ollama transport keeps its historical low setting and tag-only availability behavior", async () => {
  const requests = [];
  const client = createPrivateAlphaOllamaClientForTesting({
    fetchFn: async (url, init) => {
      requests.push({ url: String(url), init });
      if (String(url).endsWith("/api/tags")) {
        return jsonResponse({ models: [{ name: "gpt-oss:20b" }] });
      }
      return jsonResponse({
        model: "gpt-oss:20b",
        done: true,
        message: { role: "assistant", content: "Legacy synthetic result." },
      });
    },
  });
  assert.equal((await client.getAvailability()).modelAvailable, true);
  await client.generateApprovedText({
    approvedRequestText: "Legacy synthetic request.",
    model: "gpt-oss:20b",
    maximumOutputTokens: 4096,
  });
  const body = JSON.parse(requests[1].init.body);
  assert.equal(body.model, "gpt-oss:20b");
  assert.equal(body.think, "low");
  assert.equal(body.options.num_predict, 4096);
});

test("browser validator accepts exact 120B status and rejects mixed model substitution", async () => {
  const originalFetch = global.fetch;
  const base = {
    ok: true,
    result: {
      providerKey: "ollama-local",
      modelKey: MODEL_120B.modelKey,
      runtimeModel: MODEL_120B.runtimeModel,
      dataBoundary: "local-machine",
      maximumOutputTokens: 4096,
      costClass: "local-no-provider-token-charge",
      approvalMode: "manual-approval-then-separate-execution",
      streaming: "unavailable",
      memory: "current-conversation-or-none",
      killSwitchEngaged: false,
      executionPermittedByPolicy: true,
      providerAvailability: "not-checked",
    },
  };
  try {
    global.fetch = async () => jsonResponse(base);
    const accepted = await fetchJarvisChatRuntimeStatus();
    assert.equal(accepted.modelKey, MODEL_120B.modelKey);

    global.fetch = async () =>
      jsonResponse({
        ...base,
        result: { ...base.result, runtimeModel: "gpt-oss:20b" },
      });
    await assert.rejects(
      fetchJarvisChatRuntimeStatus(),
      /runtime status was malformed/u
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test("active 120B lifecycle executes an already-approved persisted 20B run without rebinding or substitution", async () => {
  const ownership = {
    kind: "chat",
    protocolVersion: 1,
    conversationId: "1".repeat(24),
    turnId: "2".repeat(24),
    bindingId: "3".repeat(32),
  };
  const request = buildPrivateAlphaRunRequest({
    requestText: "Synthetic legacy approved request.",
    capability: "text",
    modelPreferenceLabel: PRIVATE_ALPHA_DEFAULT_LOCAL_MODEL_SELECTION.runtimeModel,
    maximumOutputTokens: 4096,
    modelKey: PRIVATE_ALPHA_DEFAULT_LOCAL_MODEL_SELECTION.modelKey,
  });
  const scope = buildPrivateAlphaApprovalScope({
    runId: "4".repeat(24),
    request,
    normalizedRequestHash: createHash("sha256")
      .update(request.normalizedRequestText)
      .digest("hex"),
  });
  const approvalScopeHash = buildPrivateAlphaApprovalScopeHash(scope);
  const approvedRun = {
    runId: scope.runId,
    state: "approved",
    revision: 2,
    ownership,
    request,
    approvalScope: scope,
    approvalScopeHash,
    approval: { approvalScopeHash },
    execution: null,
  };
  let providerStarts = 0;
  let executeCalls = 0;
  const store = {
    async getChatRun(runId, expectedOwnership) {
      assert.equal(runId, approvedRun.runId);
      assert.deepEqual(expectedOwnership, ownership);
      return approvedRun;
    },
    async executeChatRun(runId, input, key, expectedOwnership, admitProviderStart) {
      executeCalls += 1;
      assert.equal(runId, approvedRun.runId);
      assert.equal(input.approvalScopeHash, approvalScopeHash);
      assert.match(key, /execute-v1$/u);
      assert.deepEqual(expectedOwnership, ownership);
      assert.equal(await admitProviderStart(), true);
      providerStarts += 1;
      return {
        run: {
          ...approvedRun,
          state: "succeeded",
          revision: 4,
          execution: {
            provider: "ollama-local",
            model: "gpt-oss:20b",
            outputText: "Legacy result.",
            previousRevision: 2,
          },
        },
        replayed: false,
        responseStatus: 200,
        errorCode: null,
        safeErrorMessage: null,
      };
    },
  };
  const lifecycle = createJarvisChatLifecycleAdapterForStoreTesting({
    store,
    activeSelection: MODEL_120B,
  });
  const result = await lifecycle.executeRun({
    conversationId: ownership.conversationId,
    turnId: ownership.turnId,
    ownershipBindingId: ownership.bindingId,
    runId: approvedRun.runId,
    expectedRunRevision: 2,
    approvalScopeHash,
    requestEnvelopeDigest: createHash("sha256")
      .update(request.normalizedRequestText)
      .digest("hex"),
    admitProviderStart: async () => true,
  });
  assert.equal(result.outputText, "Legacy result.");
  assert.equal(result.run.execution.model, "gpt-oss:20b");
  assert.equal(executeCalls, 1);
  assert.equal(providerStarts, 1);
  assert.equal(lifecycle.identity.modelKey, MODEL_120B.modelKey);
});

test("interrupted binding recovery finds the exact persisted 20B selection after the 120B activation", async () => {
  const ownership = {
    kind: "chat",
    protocolVersion: 1,
    conversationId: "5".repeat(24),
    turnId: "6".repeat(24),
    bindingId: "7".repeat(32),
  };
  const request = buildPrivateAlphaRunRequest({
    requestText: "Synthetic interrupted legacy binding.",
    capability: "text",
    modelPreferenceLabel: "gpt-oss:20b",
    maximumOutputTokens: 4096,
    modelKey: "ollama-local::gpt-oss:20b",
  });
  const scope = buildPrivateAlphaApprovalScope({
    runId: "8".repeat(24),
    request,
    normalizedRequestHash: createHash("sha256")
      .update(request.normalizedRequestText)
      .digest("hex"),
  });
  const persisted = {
    runId: scope.runId,
    state: "awaiting_approval",
    revision: 1,
    ownership,
    request,
    approvalScope: scope,
    approvalScopeHash: buildPrivateAlphaApprovalScopeHash(scope),
    approval: null,
    execution: null,
  };
  const attemptedModels = [];
  const lifecycle = createJarvisChatLifecycleAdapterForStoreTesting({
    activeSelection: MODEL_120B,
    store: {
      async bindChatRun(body, key, expectedOwnership, createIfMissing) {
        attemptedModels.push(body.modelKey);
        assert.equal(createIfMissing, false);
        assert.match(key, /bind-v1$/u);
        assert.deepEqual(expectedOwnership, ownership);
        if (body.modelKey === MODEL_120B.modelKey) {
          throw new PrivateAlphaStoreError(409, "Synthetic exact binding conflict.");
        }
        return { run: persisted, replayed: true, responseStatus: 200 };
      },
    },
  });
  const recovered = await lifecycle.recoverBoundRun({
    conversationId: ownership.conversationId,
    turnId: ownership.turnId,
    ownershipBindingId: ownership.bindingId,
    instruction: request.normalizedRequestText,
  });
  assert.equal(recovered.runId, persisted.runId);
  assert.deepEqual(attemptedModels, [
    "ollama-local::gpt-oss:120b",
    "ollama-local::gpt-oss:20b",
  ]);
});
