"use strict";
/* eslint-disable @typescript-eslint/no-require-imports */

const path = require("node:path");

const repoRoot = path.resolve(__dirname, "..");
require(path.join(repoRoot, "scripts", "codexforge-brain-runtime.cjs"));

const suffix = process.argv[2];
const action = process.argv[3];
const conversationId = process.argv[4];
const expectedRevision = Number(process.argv[5]);
const approvalScopeHash = process.argv[6];
const idempotencyKey = process.argv[7];
const mode = process.argv[8] ?? "normal";

if (
  !/^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/u.test(suffix ?? "") ||
  !["execute", "recover"].includes(action) ||
  !/^[a-f0-9]{24}$/u.test(conversationId ?? "") ||
  !Number.isSafeInteger(expectedRevision) ||
  expectedRevision < 1 ||
  (action === "execute" && !/^[a-f0-9]{64}$/u.test(approvalScopeHash ?? "")) ||
  !idempotencyKey ||
  !["normal", "crash-after-provider"].includes(mode)
) {
  throw new Error("Cross-process Jarvis worker arguments are invalid.");
}

let requestSequence = 0;
const pending = new Map();

function requestParent(type, payload = {}) {
  if (!process.send) throw new Error("Cross-process Jarvis worker requires IPC.");
  const requestId = `${process.pid}-${++requestSequence}`;
  return new Promise((resolve, reject) => {
    pending.set(requestId, { resolve, reject, type });
    process.send({ type, requestId, ...payload });
  });
}

process.on("message", (message) => {
  if (!message || typeof message !== "object") return;
  if (message.type === "start") {
    void run();
    return;
  }
  if (message.type !== "provider-response" || typeof message.requestId !== "string") return;
  const waiting = pending.get(message.requestId);
  if (!waiting) return;
  pending.delete(message.requestId);
  if (message.ok) waiting.resolve(message.value);
  else waiting.reject(new Error("Parent fixture provider failed safely."));
});

function fixtureIdentity() {
  return Object.freeze({
    providerId: "ollama-local",
    providerLabel: "Cross-process counted local fixture",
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
  async getAvailability() {
    return requestParent("provider-availability");
  },
  async generateApprovedText(input) {
    const value = await requestParent("provider-generation", {
      model: input.model,
      maximumOutputTokens: input.maximumOutputTokens,
      requestIncludesCrashMarker: input.approvedRequestText.includes("CROSS_PROCESS_CRASH"),
    });
    if (mode === "crash-after-provider") {
      process.send?.({ type: "crash-window", pid: process.pid });
      process.exit(73);
    }
    return value;
  },
};

function service() {
  const {
    createJarvisChatLifecycleAdapterForTesting,
  } = require(path.join(repoRoot, "src/lib/codexforge/jarvis-chat/jarvis-chat-private-alpha-adapter.server.ts"));
  const {
    createJarvisChatPersistenceForTesting,
  } = require(path.join(repoRoot, "src/lib/codexforge/jarvis-chat/jarvis-chat-persistence.server.ts"));
  const {
    createJarvisChatService,
  } = require(path.join(repoRoot, "src/lib/codexforge/jarvis-chat/jarvis-chat-service.server.ts"));
  return createJarvisChatService({
    persistence: createJarvisChatPersistenceForTesting(suffix),
    lifecycle: createJarvisChatLifecycleAdapterForTesting(suffix, provider),
  });
}

function finish(message) {
  if (!process.send) return;
  process.send(message, () => process.disconnect());
}

async function run() {
  try {
    const instance = service();
    const input = action === "execute"
      ? {
          action: "execute-turn",
          expectedRevision,
          approvalScopeHash,
          acknowledgement: true,
        }
      : {
          action: "recover-turn",
          expectedRevision,
        };
    const result = await instance.actOnConversation(
      conversationId,
      input,
      idempotencyKey
    );
    if (!("conversation" in result)) throw new Error("Worker received a deletion result.");
    const turn = result.conversation.turns.at(-1);
    finish({
      type: "result",
      result: {
        replayed: result.replayed,
        responseStatus: result.responseStatus,
        conversationId: result.conversation.conversationId,
        revision: result.conversation.revision,
        recordDigest: result.conversation.recordDigest,
        state: result.conversation.state,
        pendingOperation: result.conversation.pendingOperation?.action ?? null,
        assistantMessageId: turn.assistantMessage?.messageId ?? null,
        assistantText: turn.assistantMessage?.text ?? null,
        failureCode: turn.failureCode,
      },
    });
  } catch (error) {
    finish({
      type: "error",
      error: {
        name: error?.name ?? "Error",
        code: error?.code ?? null,
        status: error?.status ?? null,
        message: error?.message ?? String(error),
      },
    });
  }
}

process.send?.({ type: "ready", pid: process.pid });
