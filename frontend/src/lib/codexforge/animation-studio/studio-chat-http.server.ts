import "server-only";
import { assertStudioChatRequest, OperatorHttpError, studioOperatorFailureResponse } from "./operator-http.server";
import { assertStudioId } from "./workspace";
import type { StudioId } from "./domain";
import { StudioChatError, STUDIO_CHAT_EDIT_HEADER, STUDIO_CHAT_EDIT_BODY_BYTES, validateStudioChatAction, type StudioChatAction, type StudioChatSceneSelection } from "./studio-chat-contract";
import { ScenePlanError } from "./scene-plan-contract";
import { BlenderBoundaryError } from "./blender-source-config.server";
import { parseStudioJson } from "./store.server";
const invalid = (): never => { throw new OperatorHttpError(400, "invalid_chat_request", "Use the bounded project conversation controls and exact saved selection."); };
const response = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" } });
async function body(request: Request): Promise<StudioChatAction> {
  if (!["application/json", "application/json; charset=utf-8"].includes(request.headers.get("Content-Type")?.toLowerCase() ?? "")) throw new OperatorHttpError(415, "content_type_required", "Conversation commands require bounded UTF-8 JSON.");
  const marker = request.headers.get(STUDIO_CHAT_EDIT_HEADER);
  if (marker !== null && marker !== "edit-scene" && marker !== "create-scene-draft") invalid();
  const maximum = marker !== null ? STUDIO_CHAT_EDIT_BODY_BYTES : 16384;
  const length = request.headers.get("Content-Length");
  if (length !== null && (!/^(?:0|[1-9]\d*)$/u.test(length) || Number(length) > maximum) || !request.body) invalid();
  const reader = request.body!.getReader(), chunks: Uint8Array[] = []; let bytes = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { void reader.cancel().catch(() => undefined); reject(new OperatorHttpError(408, "chat_body_timeout", "The conversation request body timed out.")); }, 5000); });
  try {
    while (true) { const part = await Promise.race([reader.read(), timeout]); if (part.done) break; bytes += part.value.length; if (bytes > maximum) { void reader.cancel().catch(() => undefined); invalid(); } chunks.push(part.value); }
    const input = validateStudioChatAction(parseStudioJson(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))));
    if (marker !== null && input.action !== marker) invalid();
    return input;
  } finally { clearTimeout(timer); reader.releaseLock(); }
}
export function createStudioChatHandler(options: {
  enabled: boolean; listeners?: () => readonly string[] | null;
  read: (scope: { projectId: StudioId<"project">; shotId: StudioId<"shot"> }) => Promise<unknown>;
  prepareSceneDraft?: (scope: { projectId: StudioId<"project">; shotId: StudioId<"shot"> }, scene: StudioChatSceneSelection) => unknown | Promise<unknown>;
  execute: (input: StudioChatAction, key: string, signal?: AbortSignal) => Promise<unknown>;
}) {
  return async (request: Request): Promise<Response> => {
    try {
      if (!options.enabled) throw new OperatorHttpError(503, "studio_disabled", "The local Studio operator is disabled.");
      if (!["GET", "POST"].includes(request.method)) throw new OperatorHttpError(405, "method_not_allowed", "Use explicit conversation reads and commands.");
      const url = assertStudioChatRequest(request, options.listeners?.());
      if (request.method === "GET") {
        const query = [...url.searchParams.keys()].sort().join(), manual = query === "headingRecordId,layoutVersion,projectId,shotId";
        if (request.body !== null || request.headers.has("Transfer-Encoding") || request.headers.has("Content-Length") && request.headers.get("Content-Length") !== "0" || query !== "projectId,shotId" && !manual) invalid();
        const projectId = url.searchParams.get("projectId"), shotId = url.searchParams.get("shotId");
        try { assertStudioId(projectId, "project"); assertStudioId(shotId, "shot"); } catch { invalid(); }
        if (manual) {
          const layoutVersion = url.searchParams.get("layoutVersion") ?? "", headingRecordId = url.searchParams.get("headingRecordId") ?? "";
          if (!/^[1-9]\d{0,2}$/u.test(layoutVersion) || Number(layoutVersion) > 256 || !/^[a-f0-9]{64}$/u.test(headingRecordId)) invalid();
          if (!options.prepareSceneDraft) throw new StudioChatError("CHAT_SCENE_EDIT_UNAVAILABLE", "Operator-authored draft preparation is not enabled.");
          return response({ ok: true, result: await options.prepareSceneDraft({ projectId: projectId as StudioId<"project">, shotId: shotId as StudioId<"shot"> }, { layoutVersion: Number(layoutVersion), headingRecordId }) });
        }
        return response({ ok: true, result: await options.read({ projectId: projectId as StudioId<"project">, shotId: shotId as StudioId<"shot"> }) });
      }
      if (url.search) invalid();
      const key = request.headers.get("Idempotency-Key"); if (!key || !/^[a-zA-Z0-9_-]{8,128}$/u.test(key)) invalid();
      const input = await body(request); if (request.signal.aborted) invalid();
      return response({ ok: true, result: await options.execute(input, key!, request.signal) });
    } catch (error) {
      if (error instanceof StudioChatError || error instanceof BlenderBoundaryError || error instanceof ScenePlanError) return response({ ok: false, error: { code: error.code, message: error.message } }, 409);
      return studioOperatorFailureResponse(error);
    }
  };
}
