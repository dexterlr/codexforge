import "server-only";
import type { StudioId } from "./domain";
import { assertStudioId } from "./workspace";
import { assertStudioPhotoshopRequest, OperatorHttpError, studioOperatorFailureResponse } from "./operator-http.server";
import { parseStudioJson } from "./store.server";
import { PhotoshopContractError } from "./photoshop-contract";
import { PhotoshopAdapterError } from "./photoshop-adapter.server";

type Common = { projectId: StudioId<"project">; shotId: StudioId<"shot">; requestedAt: string };
type Source = { assetId: StudioId<"asset">; version: number };
export type PhotoshopAction = Common & (
  { action: "register"; expectedProjectRevision: number; sourceId: string }
  | ({ action: "inspect" } & Source)
  | ({ action: "prepare"; expectedProjectRevision: number; inspectionDigest: string; layerId: number; replacementText: string } & Source)
  | { action: "apply"; jobId: StudioId<"job">; proposalDigest: string; approved: true }
  | { action: "review"; jobId: StudioId<"job">; proposalDigest: string; decision: "ACCEPT" | "REJECT" | "KEEP_BOTH"; note: string }
);
/** Raised only after proving that this exact apply request has not been admitted. */
export class PhotoshopPreAdmissionRejection extends Error {
  constructor(readonly code: string, message: string, readonly disposition: {
    format: "studio-photoshop-pre-admission-rejection-v1";
    requestKeySha256: string; projectId: string; shotId: string; jobId: string;
    proposalDigest: string; source: Source; nativeStarted: false;
  }) { super(message); this.name = "PhotoshopPreAdmissionRejection"; }
}
const invalid = (): never => { throw new OperatorHttpError(400, "invalid_photoshop_request", "Use the exact saved Photoshop source, text layer and supported review controls. Arbitrary paths and scripts are not accepted."); };
function record(value: unknown): Record<string, unknown> { if (!value || typeof value !== "object" || Array.isArray(value)) return invalid(); return value as Record<string, unknown>; }
function id(value: unknown, kind: "project" | "shot" | "asset" | "job") { try { assertStudioId(value, kind); } catch { invalid(); } }
function positive(value: unknown) { if (!Number.isSafeInteger(value) || Number(value) < 1 || Number(value) > 1_000_000) invalid(); }
function hash(value: unknown) { if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)) invalid(); }
function text(value: unknown, empty = false) { if (typeof value !== "string" || (!empty && !value.trim()) || value.length > (empty ? 512 : 100) || (empty ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u : /[\u0000-\u001f\u007f]/u).test(value)) invalid(); }
function requestKey(value: unknown) { if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{8,128}$/u.test(value)) invalid(); }
export function validatePhotoshopAction(value: unknown): PhotoshopAction {
  const v = record(value); id(v.projectId, "project"); id(v.shotId, "shot");
  if (typeof v.requestedAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(v.requestedAt) || !Number.isFinite(Date.parse(v.requestedAt)) || new Date(v.requestedAt).toISOString() !== v.requestedAt) invalid();
  let fields = "action,projectId,shotId,requestedAt";
  if (v.action === "register") {
    fields += ",expectedProjectRevision,sourceId"; positive(v.expectedProjectRevision);
    if (typeof v.sourceId !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/u.test(v.sourceId)) invalid();
  } else if (v.action === "inspect" || v.action === "prepare") {
    fields += ",assetId,version"; id(v.assetId, "asset"); positive(v.version);
    if (v.action === "prepare") { fields += ",expectedProjectRevision,inspectionDigest,layerId,replacementText"; positive(v.expectedProjectRevision); hash(v.inspectionDigest); positive(v.layerId); text(v.replacementText); }
  } else if (v.action === "apply" || v.action === "review") {
    fields += ",jobId,proposalDigest"; id(v.jobId, "job"); hash(v.proposalDigest);
    if (v.action === "apply") { fields += ",approved"; if (v.approved !== true) invalid(); }
    else { fields += ",decision,note"; if (!["ACCEPT", "REJECT", "KEEP_BOTH"].includes(String(v.decision))) invalid(); text(v.note, true); }
  } else invalid();
  if (Object.keys(v).sort().join() !== fields.split(",").sort().join()) invalid();
  return v as PhotoshopAction;
}
async function readBody(request: Request) {
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json" || request.headers.has("Transfer-Encoding")) invalid();
  const length = request.headers.get("Content-Length");
  if (length !== null && (!/^(?:0|[1-9]\d*)$/u.test(length) || Number(length) > 32768)) invalid();
  if (!request.body) return invalid();
  const reader = request.body.getReader(), chunks: Uint8Array[] = []; let bytes = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { void reader.cancel().catch(() => undefined); reject(new OperatorHttpError(408, "body_timeout", "The bounded Photoshop request timed out.")); }, 5000); });
  try {
    while (true) { const part = await Promise.race([reader.read(), timeout]); if (part.done) break; bytes += part.value.length; if (bytes > 32768) { void reader.cancel().catch(() => undefined); return invalid(); } chunks.push(part.value); }
    try { return validatePhotoshopAction(parseStudioJson(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)))); } catch (error) { if (error instanceof OperatorHttpError) throw error; return invalid(); }
  } finally { clearTimeout(timer); reader.releaseLock(); }
}
const response = (value: unknown, status = 200) => Response.json(value, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" } });
export function createStudioPhotoshopHandler(options: {
  enabled: boolean; listeners?: () => readonly string[] | null;
  inspect: (projectId: StudioId<"project">, shotId: StudioId<"shot">, requestKey?: string) => unknown | Promise<unknown>;
  execute: (action: PhotoshopAction, key: string, signal?: AbortSignal) => unknown | Promise<unknown>;
}) {
  return async (request: Request): Promise<Response> => {
    try {
      if (!options.enabled) throw new OperatorHttpError(503, "studio_disabled", "The local Studio operator is disabled.");
      if (!["GET", "POST"].includes(request.method)) throw new OperatorHttpError(405, "method_not_allowed", "Use explicit Photoshop reads and actions.");
      const url = assertStudioPhotoshopRequest(request, options.listeners?.());
      if (request.method === "GET") {
        const fields = [...url.searchParams.keys()].sort().join();
        if (request.body !== null || request.headers.has("Transfer-Encoding") || (request.headers.has("Content-Length") && request.headers.get("Content-Length") !== "0") || !["projectId,shotId", "projectId,requestKey,shotId"].includes(fields)) invalid();
        const projectId = url.searchParams.get("projectId"), shotId = url.searchParams.get("shotId"), key = url.searchParams.get("requestKey");
        id(projectId, "project"); id(shotId, "shot"); if (key !== null) requestKey(key);
        return response({ ok: true, result: await options.inspect(projectId as StudioId<"project">, shotId as StudioId<"shot">, key ?? undefined) });
      }
      if (url.search) invalid();
      const key = request.headers.get("Idempotency-Key"); requestKey(key);
      const action = await readBody(request); if (request.signal.aborted) invalid();
      return response({ ok: true, result: await options.execute(action, key!, request.signal) });
    } catch (error) {
      if (error instanceof PhotoshopPreAdmissionRejection) return response({ ok: false, error: { code: error.code, message: error.message }, disposition: error.disposition }, 409);
      if (error instanceof PhotoshopContractError || error instanceof PhotoshopAdapterError) return response({ ok: false, error: { code: error.code, message: error.message } }, 409);
      return studioOperatorFailureResponse(error);
    }
  };
}
