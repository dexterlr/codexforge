import "server-only";
import type { StudioId } from "./domain";
import { assertStudioReferenceImageRequest, OperatorHttpError, studioOperatorFailureResponse } from "./operator-http.server";
import { assertStudioCompatibilityImportAllowed } from "./readonly-compatibility-binding.server";
import { qualifyReferenceImage, REFERENCE_MAX_BYTES, ReferenceImageInputError } from "./reference-image-import.server";
import { validReferenceLabel } from "./reference-image-contract";
import { StudioStoreError, type StudioRepository } from "./store.server";

type Options = { enabled: boolean; openRepository: () => StudioRepository; listenerAddresses?: () => readonly string[] | null; now?: () => string };
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" };
let busy = false;
const reject = (status:number, code:string, text:string): never => { throw new OperatorHttpError(status, code, text); };
async function boundedBytes(request: Request): Promise<Buffer> {
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^[1-9]\d{0,7}$/u.test(declared) || Number(declared) > REFERENCE_MAX_BYTES))
    return reject(413, "reference_size", "Choose one nonempty PNG up to 4 MiB.");
  const reader = request.body?.getReader();
  if (!reader) return reject(400, "reference_empty", "Choose a PNG to import.");
  const data = Buffer.allocUnsafe(declared === null ? REFERENCE_MAX_BYTES : Number(declared));
  let n = 0, chunks = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, no) => { timer = setTimeout(() => no(new OperatorHttpError(408, "reference_timeout", "The image upload did not finish.")), 15_000); });
  try {
    for (;;) {
      const chunk = await Promise.race([reader.read(), timeout]);
      if (chunk.done) break;
      if (++chunks > 8192 || n + chunk.value.byteLength > data.length)
        return reject(413, "reference_size", "The image exceeds the bounded upload size or framing.");
      data.set(chunk.value, n); n += chunk.value.byteLength;
    }
    if (n < 1 || (declared !== null && n !== Number(declared))) return reject(400, "reference_size", "The image upload is incomplete.");
    return data.subarray(0, n);
  } finally {
    clearTimeout(timer);
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function createStudioReferenceImageHandler(options: Options) {
  return async (request: Request): Promise<Response> => {
    let owns = false; let repo: StudioRepository | undefined;
    try {
      if (!options.enabled) return reject(403, "operator_disabled", "Local Studio source import is disabled.");
      const url = assertStudioReferenceImageRequest(request, options.listenerAddresses?.());
      if (request.method !== "POST") return reject(405, "method_not_allowed", "Use an explicit image import.");
      if (request.headers.get("Content-Type") !== "image/png" || request.headers.has("Content-Encoding")) return reject(415, "reference_type", "Choose an uncompressed upload of one PNG file.");
      const projectId = url.searchParams.get("projectId"), label = url.searchParams.get("label") ?? "Imported reference";
      if ([...url.searchParams.keys()].some(k => k !== "projectId" && k !== "label") || url.searchParams.getAll("projectId").length !== 1 ||
          url.searchParams.getAll("label").length > 1 || !projectId || projectId.length > 128 || !/^project_[a-z0-9]+(?:_[a-z0-9]+)*$/u.test(projectId) || !validReferenceLabel(label))
        return reject(400, "reference_selection", "Choose one saved project and a short image label without paths.");
      assertStudioCompatibilityImportAllowed();
      if (busy) return reject(409, "reference_busy", "Another reference import is in progress.");
      owns = busy = true;
      repo = options.openRepository(); repo.loadManifest(projectId as StudioId<"project">);
      const input = await qualifyReferenceImage(await boundedBytes(request));
      if (request.signal.aborted) return reject(408, "reference_cancelled", "The image upload was cancelled.");
      const receipt = repo.importReferenceImage(projectId as StudioId<"project">, label, input, options.now?.() ?? new Date().toISOString());
      return Response.json({ ok: true, ...receipt }, { headers });
    } catch (error) {
      if (error instanceof ReferenceImageInputError) return studioOperatorFailureResponse(new OperatorHttpError(415, "reference_png", error.message));
      if (error instanceof StudioStoreError && error.code === "REFERENCE_PICKER_FULL") return studioOperatorFailureResponse(new OperatorHttpError(409, "reference_picker_full", error.message));
      return studioOperatorFailureResponse(error);
    } finally {
      try { repo?.close(); } finally { if (owns) busy = false; }
    }
  };
}
