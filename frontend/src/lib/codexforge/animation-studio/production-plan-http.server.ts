import "server-only";
import { assertStudioProductionPlanRequest, OperatorHttpError, studioOperatorFailureResponse } from "./operator-http.server";
import { parseStudioJson } from "./store.server";
import { assertStudioId } from "./workspace";
import type { StudioId } from "./domain";
import { ProductionPlanError, validateProductionPlanAction, type ProductionPlanAction } from "./production-plan-contract";

const invalid = (): never => { throw new OperatorHttpError(400, "invalid_plan_request", "Use the exact saved project and bounded script-planning controls."); };
const response = (value: unknown, status = 200) => Response.json(value, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" } });
async function body(request: Request): Promise<ProductionPlanAction> {
  if (!["application/json", "application/json; charset=utf-8"].includes(request.headers.get("Content-Type")?.toLowerCase() ?? "")) throw new OperatorHttpError(415, "plan_content_type", "Script planning requires bounded UTF-8 JSON.");
  const length = request.headers.get("Content-Length");
  if (length !== null && (!/^(?:0|[1-9]\d*)$/u.test(length) || Number(length) > 32768) || !request.body) invalid();
  const reader = request.body!.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => { void reader.cancel().catch(() => undefined); reject(new OperatorHttpError(408, "plan_body_timeout", "The script-planning request body timed out.")); }, 5000); });
  try {
    while (true) { const item = await Promise.race([reader.read(), deadline]); if (item.done) break; size += item.value.length; if (size > 32768) { void reader.cancel().catch(() => undefined); invalid(); } chunks.push(item.value); }
    if (length !== null && Number(length) !== size) invalid();
    return validateProductionPlanAction(parseStudioJson(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))));
  } finally { clearTimeout(timer); reader.releaseLock(); }
}
export function createProductionPlanHandler(options: {
  enabled: boolean; listeners?: () => readonly string[] | null;
  read: (projectId: StudioId<"project">) => Promise<unknown>;
  execute: (input: ProductionPlanAction, key: string, signal?: AbortSignal) => Promise<unknown>;
}) {
  return async (request: Request): Promise<Response> => {
    try {
      if (!options.enabled) throw new OperatorHttpError(503, "studio_disabled", "Studio planning is not enabled in this runtime.");
      if (!["GET", "POST"].includes(request.method)) throw new OperatorHttpError(405, "method_not_allowed", "Only explicit plan reads and document actions are supported.");
      const url = assertStudioProductionPlanRequest(request, options.listeners?.());
      if (request.method === "GET") {
        if ([...url.searchParams.keys()].join() !== "projectId" || url.searchParams.getAll("projectId").length !== 1 || request.body !== null || request.headers.has("Transfer-Encoding") || request.headers.has("Content-Length") && request.headers.get("Content-Length") !== "0") invalid();
        const projectId = url.searchParams.get("projectId");
        try { assertStudioId(projectId, "project"); } catch { invalid(); }
        return response({ ok: true, result: await options.read(projectId as StudioId<"project">) });
      }
      if (url.search) invalid();
      const key = request.headers.get("Idempotency-Key");
      if (!key || !/^[a-zA-Z0-9_-]{8,128}$/u.test(key)) invalid();
      return response({ ok: true, result: await options.execute(await body(request), key!, request.signal) });
    } catch (error) {
      if (error instanceof ProductionPlanError) return response({ ok: false, error: { code: error.code, message: error.message } }, 409);
      return studioOperatorFailureResponse(error);
    }
  };
}
