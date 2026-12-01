import "server-only";
import { createHash } from "node:crypto";
import type { AssetRef, StudioId } from "./domain";
import type { StudioAssetReader } from "./store.server";
import { assertStudioId } from "./workspace";
import { PHOTOSHOP_LIMITS } from "./photoshop-contract";
import { assertStudioPhotoshopOutputRequest, OperatorHttpError, studioOperatorFailureResponse } from "./operator-http.server";

type Repository = { openPhotoshopPreview(projectId: StudioId<"project">, ref: AssetRef): StudioAssetReader; close(): void };
const headers = { "Cache-Control": "private, no-store", "Content-Security-Policy": "default-src 'none'; sandbox", "Cross-Origin-Resource-Policy": "same-origin", "X-Content-Type-Options": "nosniff" };
const invalid = (): never => { throw new OperatorHttpError(400, "invalid_photoshop_preview", "Use the exact saved Photoshop preview identity."); };
/** Only canonical, validated PNG outputs; never a path or an arbitrary file reader. */
export function createStudioPhotoshopOutputHandler(options: { enabled: boolean; openRepository(): Repository; listeners?: () => readonly string[] | null }) {
  return async (request: Request): Promise<Response> => {
    let repository: Repository | undefined, reader: StudioAssetReader | undefined;
    try {
      if (!options.enabled) throw new OperatorHttpError(503, "studio_disabled", "The local Studio operator is disabled.");
      if (request.method !== "GET" && request.method !== "HEAD") throw new OperatorHttpError(405, "method_not_allowed", "Only saved preview reads are supported.");
      const url = assertStudioPhotoshopOutputRequest(request, options.listeners?.());
      if (request.body !== null || request.headers.has("Transfer-Encoding") || request.headers.has("Range") || (request.headers.has("Content-Length") && request.headers.get("Content-Length") !== "0") || [...url.searchParams.keys()].sort().join() !== "assetId,contentHash,projectId,version") invalid();
      const projectId = url.searchParams.get("projectId"), assetId = url.searchParams.get("assetId"), version = url.searchParams.get("version"), hash = url.searchParams.get("contentHash");
      try { assertStudioId(projectId, "project"); assertStudioId(assetId, "asset"); } catch { invalid(); }
      if (!version || !/^[1-9]\d{0,5}$/u.test(version) || !hash || !/^[a-f0-9]{64}$/u.test(hash)) invalid();
      repository = options.openRepository();
      reader = repository.openPhotoshopPreview(projectId as StudioId<"project">, { assetId: assetId as StudioId<"asset">, version: Number(version) });
      if (reader.contentHash !== hash || reader.byteLength < 8 || reader.byteLength > PHOTOSHOP_LIMITS.pngBytes) throw new Error("preview identity mismatch");
      // Bounded complete read verifies content before sending any bytes.
      const bytes = reader.read(0, reader.byteLength);
      if (bytes.length !== reader.byteLength || createHash("sha256").update(bytes).digest("hex") !== hash || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error("preview content mismatch");
      if (request.signal.aborted) throw new Error("preview request aborted");
      return new Response(request.method === "HEAD" ? null : new Uint8Array(bytes), { status: 200, headers: { ...headers, "Content-Type": "image/png", "Content-Length": String(bytes.length), "Content-Disposition": `inline; filename="studio-photoshop-preview-v${version}.png"`, ETag: `"sha256-${hash}"` } });
    } catch (error) {
      if (error instanceof OperatorHttpError) return studioOperatorFailureResponse(error);
      return Response.json({ ok: false, error: { code: "photoshop_preview_unavailable", message: "The exact saved preview is unavailable or failed its integrity check." } }, { status: 409, headers });
    } finally { try { reader?.close(); } finally { repository?.close(); } }
  };
}
