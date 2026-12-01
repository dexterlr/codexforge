"use strict";
/* eslint-disable @typescript-eslint/no-require-imports */

const path = require("node:path");
const Module = require("node:module");
const net = require("node:net");
const { webcrypto } = require("node:crypto");

const repoRoot = path.resolve(__dirname, "..");
require(path.join(repoRoot, "scripts", "codexforge-brain-runtime.cjs"));

const suffix = process.argv[2];
const conversationId = process.argv[3];
const expectedRevision = Number(process.argv[4]);
const approvalScopeHash = process.argv[5];
const sharedUuid = process.argv[6];

if (
  !/^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/u.test(suffix ?? "") ||
  !/^[a-f0-9]{24}$/u.test(conversationId ?? "") ||
  !Number.isSafeInteger(expectedRevision) ||
  expectedRevision < 1 ||
  !/^[a-f0-9]{64}$/u.test(approvalScopeHash ?? "") ||
  !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(sharedUuid ?? "")
) {
  throw new Error("HTTP client worker arguments are invalid.");
}

process.env.CODEXFORGE_JARVIS_CHAT_DETERMINISTIC_TEST_MODE = "1";
process.env.CODEXFORGE_JARVIS_CHAT_DETERMINISTIC_TEST_SUFFIX = suffix;
let uuidIssued = false;
Object.defineProperty(globalThis, "crypto", {
  value: Object.freeze({
    subtle: webcrypto.subtle,
    randomUUID: () => {
      if (!uuidIssued) {
        uuidIssued = true;
        return sharedUuid;
      }
      return `${sharedUuid.slice(0, -12)}ffffffffffff`;
    },
  }),
  configurable: true,
});

let providerSequence = 0;
const pendingProvider = new Map();
const pendingCommands = new Set();
let observedKeys = [];
let dropNextActionResponse = false;

function requestParent(type, payload = {}) {
  if (!process.send) throw new Error("HTTP client worker requires IPC.");
  const requestId = `${process.pid}-provider-${++providerSequence}`;
  return new Promise((resolve, reject) => {
    pendingProvider.set(requestId, { resolve, reject });
    process.send({ type, requestId, ...payload });
  });
}

function fixtureIdentity() {
  return Object.freeze({
    providerId: "ollama-local",
    providerLabel: "HTTP counted local fixture",
    modelId: "gpt-oss:20b",
    modelLabel: "gpt-oss:20b",
    modelKey: "ollama-local::gpt-oss:20b",
    locality: "local",
    dataBoundary: "local-machine",
    costClass: "local-no-provider-token-charge",
    approvedMaximumOutputTokens: 4096,
  });
}

const provider = {
  identity: fixtureIdentity(),
  getAvailability() {
    return requestParent("provider-availability");
  },
  generateApprovedText(input) {
    return requestParent("provider-generation", {
      model: input.model,
      maximumOutputTokens: input.maximumOutputTokens,
    });
  },
};

const {
  createJarvisChatLifecycleAdapterForTesting,
} = require(path.join(repoRoot, "src/lib/codexforge/jarvis-chat/jarvis-chat-private-alpha-adapter.server.ts"));
const {
  createJarvisChatPersistenceForTesting,
} = require(path.join(repoRoot, "src/lib/codexforge/jarvis-chat/jarvis-chat-persistence.server.ts"));
const {
  createJarvisChatService,
} = require(path.join(repoRoot, "src/lib/codexforge/jarvis-chat/jarvis-chat-service.server.ts"));
const routeService = createJarvisChatService({
  persistence: createJarvisChatPersistenceForTesting(suffix),
  lifecycle: createJarvisChatLifecycleAdapterForTesting(suffix, provider),
});

const runtimeModulePath = require.resolve(path.join(
  repoRoot,
  "src/lib/codexforge/jarvis-chat/jarvis-chat-runtime.server.ts"
));
const actionsRoutePath = require.resolve(path.join(
  repoRoot,
  "src/app/api/codexforge/jarvis-chat/conversations/[conversationId]/actions/route.ts"
));
const conversationRoutePath = require.resolve(path.join(
  repoRoot,
  "src/app/api/codexforge/jarvis-chat/conversations/[conversationId]/route.ts"
));
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "server-only") return {};
  const resolved = Module._resolveFilename(request, parent, isMain);
  if (resolved === runtimeModulePath) {
    return { getJarvisChatRuntimeService: () => routeService };
  }
  return originalLoad.apply(this, arguments);
};
let actionsRoute;
let conversationRoute;
try {
  actionsRoute = require(actionsRoutePath);
  conversationRoute = require(conversationRoutePath);
} finally {
  Module._load = originalLoad;
}

const origin = "http://127.0.0.1:3197";
const authority = "127.0.0.1:3197";
const listener = net.createServer();
listener.address = () => ({ address: "127.0.0.1", family: "IPv4", port: 3197 });
const originalGetActiveHandles = process._getActiveHandles;
process._getActiveHandles = () => [listener];

globalThis.fetch = async (target, init = {}) => {
  const url = new URL(String(target), origin);
  const headers = new Headers(init.headers);
  headers.set("Host", authority);
  headers.set("Origin", origin);
  headers.set("Sec-Fetch-Site", "same-origin");
  const key = headers.get("Idempotency-Key");
  if (key) observedKeys.push(key);
  const request = new Request(url, { ...init, headers });
  if (url.pathname.endsWith("/actions")) {
    const response = await actionsRoute.POST(request, { params: Promise.resolve({ conversationId }) });
    if (dropNextActionResponse) {
      dropNextActionResponse = false;
      throw new TypeError("The committed Jarvis chat response was interrupted by the fixture transport.");
    }
    return response;
  }
  if (url.pathname.endsWith(`/${conversationId}`) && (init.method ?? "GET") === "GET") {
    return conversationRoute.GET(request, { params: Promise.resolve({ conversationId }) });
  }
  throw new Error(`HTTP client worker received unexpected target ${url.pathname}.`);
};

const client = require(path.join(
  repoRoot,
  "src/lib/codexforge/jarvis-chat/jarvis-chat-api-client.ts"
));
const executeInput = {
  action: "execute-turn",
  expectedRevision,
  approvalScopeHash,
  acknowledgement: true,
};

function conversationResult(result) {
  const conversation = result.conversation;
  const turn = conversation.turns.at(-1);
  return {
    replayed: result.replayed,
    responseStatus: result.responseStatus,
    conversationId: conversation.conversationId,
    revision: conversation.revision,
    recordDigest: conversation.recordDigest,
    state: conversation.state,
    assistantMessageId: turn.assistantMessage?.messageId ?? null,
    assistantText: turn.assistantMessage?.text ?? null,
  };
}

async function runCommand(message) {
  const keysBefore = observedKeys.length;
  if (message.command === "execute") {
    const result = await client.actOnJarvisChatConversation(conversationId, executeInput);
    return { operation: "execute", result: conversationResult(result), keys: observedKeys.slice(keysBefore) };
  }
  if (message.command === "execute-drop-response") {
    dropNextActionResponse = true;
    const result = await client.actOnJarvisChatConversation(conversationId, executeInput);
    return { operation: "execute-drop-response", result: conversationResult(result), keys: observedKeys.slice(keysBefore) };
  }
  if (message.command === "refresh") {
    const conversation = await client.fetchJarvisChatConversation(conversationId);
    const reconciliation = await client.reconcileJarvisChatRetainedMutations(conversation);
    return {
      operation: "refresh",
      result: {
        conversationId: conversation.conversationId,
        revision: conversation.revision,
        recordDigest: conversation.recordDigest,
        state: conversation.state,
        assistantMessageId: conversation.turns.at(-1).assistantMessage?.messageId ?? null,
        retiredCount: reconciliation.retiredCount,
        retiredSignatures: reconciliation.retiredSignatures,
      },
      keys: observedKeys.slice(keysBefore),
    };
  }
  throw new Error("HTTP client worker command is invalid.");
}

process.on("message", (message) => {
  if (!message || typeof message !== "object") return;
  if (message.type === "provider-response" && typeof message.requestId === "string") {
    const waiting = pendingProvider.get(message.requestId);
    if (!waiting) return;
    pendingProvider.delete(message.requestId);
    if (message.ok) waiting.resolve(message.value);
    else waiting.reject(new Error("Parent fixture provider failed safely."));
    return;
  }
  if (message.type !== "command" || typeof message.commandId !== "string") return;
  if (message.command === "shutdown") {
    process._getActiveHandles = originalGetActiveHandles;
    process.send?.({ type: "command-result", commandId: message.commandId, ok: true }, () => process.disconnect());
    return;
  }
  if (pendingCommands.has(message.commandId)) return;
  pendingCommands.add(message.commandId);
  void runCommand(message).then(
    (value) => process.send?.({ type: "command-result", commandId: message.commandId, ok: true, value }),
    (error) => process.send?.({
      type: "command-result",
      commandId: message.commandId,
      ok: false,
      error: {
        name: error?.name ?? "Error",
        status: error?.status ?? null,
        code: error?.code ?? null,
        message: error?.message ?? String(error),
        keys: observedKeys,
      },
    })
  ).finally(() => pendingCommands.delete(message.commandId));
});

process.send?.({ type: "ready", pid: process.pid });
