import type { Asset, AssetRef, Job, JsonObject, StudioId } from "./domain";
import { cloneStudioJson } from "./validation";
import { assertStudioId } from "./workspace";

export const PHOTOSHOP_SOURCE_ADAPTER = "studio-photoshop-native-source-v1";
export const PHOTOSHOP_TEXT_ADAPTER = "STUDIO_PHOTOSHOP_TEXT_LAYER_V1";
export const PHOTOSHOP_PREVIEW_ADAPTER = "studio-photoshop-preview-v1";
export const PHOTOSHOP_LIMITS = { psdBytes: 16 * 1024 ** 2, pngBytes: 8 * 1024 ** 2, layers: 32, text: 100, dimension: 4096, jobs: 32 } as const;
export type PhotoshopCanvas = { width: number; height: number; mode: "RGB"; bitsPerChannel: 8 };
export type PhotoshopLayer = { layerId: number; path: string[]; name: string; kind: "TEXT" | "GROUP" | "OTHER"; text: string | null; visible: boolean; locked: boolean; protectedDigest: string };
export type PhotoshopInspection = { format: "studio-photoshop-inspection-v1"; psdSha256: string; psdBytes: number; photoshopVersion: string; canvas: PhotoshopCanvas; supported: true; unsupported: []; layers: PhotoshopLayer[]; backgroundPixelsSha256: string; semanticDigest: string };
export type PhotoshopTarget = { layerId: number; path: string[]; name: string; originalText: string };
export type PhotoshopTextProposal = {
  format: "studio-photoshop-text-proposal-v1"; projectId: StudioId<"project">; shotId: StudioId<"shot">; source: AssetRef;
  descriptorHash: string; psdSha256: string; inspectionDigest: string; target: PhotoshopTarget; replacementText: string;
  adapterVersion: typeof PHOTOSHOP_TEXT_ADAPTER; photoshop: { path: string; sha256: string; version: string }; scriptSha256: string; workerSha256: string; ownerSha256: string;
};
export type PhotoshopVerification = {
  format: "studio-photoshop-text-verification-v1"; sourceSha256: string; outputSha256: string; outputBytes: number;
  pngSha256: string; pngBytes: number; canvas: PhotoshopCanvas; beforeSemanticDigest: string; afterSemanticDigest: string;
  backgroundPixelsSha256: string; changedLayerId: number; originalText: string; replacementText: string; reopened: true; onlyIntendedChange: true;
};
export type PhotoshopSourceDescriptor = {
  format: "studio-photoshop-source-v1" | "studio-photoshop-source-revision-v1"; catalogueId: string; label: string;
  source: { originalPath: string; relativeName: string; byteLength: number; sha256: string }; inspection: PhotoshopInspection;
  revision?: { parent: AssetRef; jobId: StudioId<"job">; proposalDigest: string; originalSha256: string; nativeStorage: { format: "studio-footage-chunks-v1"; indexPath: string }; verification: PhotoshopVerification };
};
export type PhotoshopReview = { decision: "ACCEPT" | "REJECT" | "KEEP_BOTH"; note: string; at: string };
export const PHOTOSHOP_PRE_EXECUTION_REJECTION_CODES = ["PHOTOSHOP_SOURCE_CHANGED", "PHOTOSHOP_SOURCE_STALE", "PHOTOSHOP_APPROVAL_STALE"] as const;
export type PhotoshopPreExecutionRejection = {
  format: "studio-photoshop-pre-execution-rejection-v1";
  code: typeof PHOTOSHOP_PRE_EXECUTION_REJECTION_CODES[number]; requestKeySha256: string; requestDigest: string; at: string;
};
export type PhotoshopExecution = {
  format: "studio-photoshop-text-execution-v1"; proposal: PhotoshopTextProposal; proposalDigest: string; preparedRevision: number;
  phase: "PREPARED" | "RUNNING" | "COMPLETED" | "FAILED" | "INTERRUPTED" | "REJECTED";
  process: { pid: number; identity: string; executableSha256: string; startedAt: string } | null;
  verification: PhotoshopVerification | null; source: AssetRef | null; preview: AssetRef | null; review: PhotoshopReview | null;
  /** Present only on terminal pre-execution rejection; older records stay unchanged. */
  rejection?: PhotoshopPreExecutionRejection;
};
export class PhotoshopContractError extends Error { constructor(readonly code: string, message = "The exact Photoshop source, layer or saved operation does not match.") { super(message); this.name = "PhotoshopContractError"; } }
export const photoshopFail = (code = "PHOTOSHOP_INVALID", message?: string): never => { throw new PhotoshopContractError(code, message); };
export function photoshopObject(input: unknown): Record<string, unknown> { const v = cloneStudioJson(input); if (!v || typeof v !== "object" || Array.isArray(v)) return photoshopFail(); return v; }
export function photoshopExact(v: Record<string, unknown>, keys: string): void { if (Object.keys(v).sort().join() !== keys.split(",").sort().join()) photoshopFail(); }
export function photoshopHash(v: unknown): string { if (typeof v !== "string" || !/^[a-f0-9]{64}$/u.test(v)) return photoshopFail(); return v; }
export function photoshopInteger(v: unknown, min = 1, max = 1_000_000): number { if (!Number.isSafeInteger(v) || Number(v) < min || Number(v) > max) return photoshopFail(); return Number(v); }
function text(v: unknown, max: number, multiline = false, empty = false): string { if (typeof v !== "string" || (!empty && !v.trim()) || v.length > max || (multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u : /[\u0000-\u001f\u007f]/u).test(v)) return photoshopFail(); return v; }
export function photoshopTime(v: unknown): string { if (typeof v !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(v) || !Number.isFinite(Date.parse(v)) || new Date(v).toISOString() !== v) return photoshopFail(); return v; }
export function validatePhotoshopPreExecutionRejection(input: unknown): PhotoshopPreExecutionRejection {
  const v = photoshopObject(input); photoshopExact(v, "format,code,requestKeySha256,requestDigest,at");
  if (v.format !== "studio-photoshop-pre-execution-rejection-v1" || !PHOTOSHOP_PRE_EXECUTION_REJECTION_CODES.includes(v.code as PhotoshopPreExecutionRejection["code"])) photoshopFail("PHOTOSHOP_REJECTION_INVALID");
  photoshopHash(v.requestKeySha256); photoshopHash(v.requestDigest); photoshopTime(v.at); return v as unknown as PhotoshopPreExecutionRejection;
}
function ref(v: unknown): AssetRef { const o = photoshopObject(v); photoshopExact(o, "assetId,version"); assertStudioId(o.assetId, "asset"); photoshopInteger(o.version); return o as unknown as AssetRef; }
function localPath(v: unknown, extension: string): string { const p = text(v, 1024); if (!/^[a-z]:[\\/]/iu.test(p) || /[<>"|?*]/u.test(p) || p.slice(2).includes(":") || p.split(/[\\/]/u).slice(1).some(s => !s || s === "." || s === ".." || /[. ]$/u.test(s)) || !p.toLowerCase().endsWith(extension)) return photoshopFail(); return p; }
function layerPath(v: unknown): string[] { if (!Array.isArray(v) || !v.length || v.length > 16) return photoshopFail(); return v.map(x => text(x, 128)); }
export function validatePhotoshopCanvas(input: unknown): PhotoshopCanvas { const v = photoshopObject(input); photoshopExact(v, "width,height,mode,bitsPerChannel"); photoshopInteger(v.width, 1, PHOTOSHOP_LIMITS.dimension); photoshopInteger(v.height, 1, PHOTOSHOP_LIMITS.dimension); if (v.mode !== "RGB" || v.bitsPerChannel !== 8) photoshopFail(); return v as unknown as PhotoshopCanvas; }
export function photoshopSemanticValue(i: PhotoshopInspection) { return { canvas: i.canvas, layers: i.layers, backgroundPixelsSha256: i.backgroundPixelsSha256 }; }
export function validatePhotoshopInspection(input: unknown): PhotoshopInspection {
  const v = photoshopObject(input); photoshopExact(v, "format,psdSha256,psdBytes,photoshopVersion,canvas,supported,unsupported,layers,backgroundPixelsSha256,semanticDigest");
  if (v.format !== "studio-photoshop-inspection-v1" || v.supported !== true || !Array.isArray(v.unsupported) || v.unsupported.length || !Array.isArray(v.layers) || !v.layers.length || v.layers.length > PHOTOSHOP_LIMITS.layers) photoshopFail();
  photoshopHash(v.psdSha256); photoshopInteger(v.psdBytes, 26, PHOTOSHOP_LIMITS.psdBytes); text(v.photoshopVersion, 80); validatePhotoshopCanvas(v.canvas); photoshopHash(v.backgroundPixelsSha256); photoshopHash(v.semanticDigest);
  const ids = new Set<number>();
  for (const item of v.layers as unknown[]) { const l = photoshopObject(item); photoshopExact(l, "layerId,path,name,kind,text,visible,locked,protectedDigest"); const id = photoshopInteger(l.layerId, 1, 2_147_483_647); if (ids.has(id)) photoshopFail(); ids.add(id); layerPath(l.path); text(l.name, 128); if (!["TEXT", "GROUP", "OTHER"].includes(String(l.kind)) || typeof l.visible !== "boolean" || typeof l.locked !== "boolean") photoshopFail(); if (l.kind === "TEXT") text(l.text, PHOTOSHOP_LIMITS.text, false, true); else if (l.text !== null) photoshopFail(); photoshopHash(l.protectedDigest); }
  return v as unknown as PhotoshopInspection;
}
export function validatePhotoshopTextProposal(input: unknown): PhotoshopTextProposal {
  const v = photoshopObject(input); photoshopExact(v, "format,projectId,shotId,source,descriptorHash,psdSha256,inspectionDigest,target,replacementText,adapterVersion,photoshop,scriptSha256,workerSha256,ownerSha256");
  if (v.format !== "studio-photoshop-text-proposal-v1" || v.adapterVersion !== PHOTOSHOP_TEXT_ADAPTER) photoshopFail(); assertStudioId(v.projectId, "project"); assertStudioId(v.shotId, "shot"); ref(v.source); for (const h of [v.descriptorHash, v.psdSha256, v.inspectionDigest, v.scriptSha256, v.workerSha256, v.ownerSha256]) photoshopHash(h);
  const t = photoshopObject(v.target); photoshopExact(t, "layerId,path,name,originalText"); photoshopInteger(t.layerId, 1, 2_147_483_647); layerPath(t.path); text(t.name, 128); text(t.originalText, PHOTOSHOP_LIMITS.text, false, true); text(v.replacementText, PHOTOSHOP_LIMITS.text); if (v.replacementText === t.originalText) photoshopFail("PHOTOSHOP_NO_CHANGE");
  const tool = photoshopObject(v.photoshop); photoshopExact(tool, "path,sha256,version"); localPath(tool.path, ".exe"); photoshopHash(tool.sha256); text(tool.version, 80);
  return v as unknown as PhotoshopTextProposal;
}
export function validatePhotoshopVerification(input: unknown, proposal?: PhotoshopTextProposal): PhotoshopVerification {
  const v = photoshopObject(input); photoshopExact(v, "format,sourceSha256,outputSha256,outputBytes,pngSha256,pngBytes,canvas,beforeSemanticDigest,afterSemanticDigest,backgroundPixelsSha256,changedLayerId,originalText,replacementText,reopened,onlyIntendedChange");
  if (v.format !== "studio-photoshop-text-verification-v1" || v.reopened !== true || v.onlyIntendedChange !== true || v.sourceSha256 === v.outputSha256) photoshopFail("PHOTOSHOP_VERIFICATION_FAILED"); for (const h of [v.sourceSha256,v.outputSha256,v.pngSha256,v.beforeSemanticDigest,v.afterSemanticDigest,v.backgroundPixelsSha256]) photoshopHash(h);
  photoshopInteger(v.outputBytes, 26, PHOTOSHOP_LIMITS.psdBytes); photoshopInteger(v.pngBytes, 57, PHOTOSHOP_LIMITS.pngBytes); validatePhotoshopCanvas(v.canvas); photoshopInteger(v.changedLayerId, 1, 2_147_483_647); text(v.originalText, PHOTOSHOP_LIMITS.text, false, true); text(v.replacementText, PHOTOSHOP_LIMITS.text);
  if (proposal && (v.sourceSha256 !== proposal.psdSha256 || v.changedLayerId !== proposal.target.layerId || v.originalText !== proposal.target.originalText || v.replacementText !== proposal.replacementText)) photoshopFail("PHOTOSHOP_VERIFICATION_FAILED");
  return v as unknown as PhotoshopVerification;
}
export function validatePhotoshopSourceDescriptor(input: unknown): PhotoshopSourceDescriptor {
  const v = photoshopObject(input), derived = v.format === "studio-photoshop-source-revision-v1"; photoshopExact(v, "format,catalogueId,label,source,inspection" + (derived ? ",revision" : ""));
  if (!derived && v.format !== "studio-photoshop-source-v1") photoshopFail(); if (typeof v.catalogueId !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/u.test(v.catalogueId)) photoshopFail(); text(v.label, 256);
  const s = photoshopObject(v.source); photoshopExact(s, "originalPath,relativeName,byteLength,sha256"); localPath(s.originalPath, ".psd"); if (!/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,127}\.psd$/u.test(text(s.relativeName, 132))) photoshopFail(); photoshopHash(s.sha256); photoshopInteger(s.byteLength, 26, PHOTOSHOP_LIMITS.psdBytes);
  const i = validatePhotoshopInspection(v.inspection); if (i.psdSha256 !== s.sha256 || i.psdBytes !== s.byteLength) photoshopFail();
  if (derived) { const r = photoshopObject(v.revision); photoshopExact(r, "parent,jobId,proposalDigest,originalSha256,nativeStorage,verification"); ref(r.parent); assertStudioId(r.jobId, "job"); photoshopHash(r.proposalDigest); photoshopHash(r.originalSha256); const n = photoshopObject(r.nativeStorage); photoshopExact(n, "format,indexPath"); if (n.format !== "studio-footage-chunks-v1" || typeof n.indexPath !== "string" || !/^studio\/projects\/project_[a-z0-9]+(?:_[a-z0-9]+)*\/generation\/native-photoshop\/[a-f0-9]{64}\.psd\.json$/u.test(n.indexPath)) photoshopFail(); const p = validatePhotoshopVerification(r.verification); if (p.outputSha256 !== s.sha256 || p.outputBytes !== s.byteLength || p.afterSemanticDigest !== i.semanticDigest || p.backgroundPixelsSha256 !== i.backgroundPixelsSha256) photoshopFail(); }
  return v as unknown as PhotoshopSourceDescriptor;
}
export function validatePhotoshopReview(input: unknown): PhotoshopReview { const v = photoshopObject(input); photoshopExact(v, "decision,note,at"); if (!["ACCEPT", "REJECT", "KEEP_BOTH"].includes(String(v.decision))) photoshopFail(); text(v.note, 1024, true, true); photoshopTime(v.at); return v as unknown as PhotoshopReview; }
export function isPhotoshopSourceAsset(a: Asset): boolean { return a.provenance.adapterMetadata?.adapterId === PHOTOSHOP_SOURCE_ADAPTER; }
export function isPhotoshopPreviewAsset(a: Asset): boolean { return a.provenance.adapterMetadata?.adapterId === PHOTOSHOP_PREVIEW_ADAPTER; }
export function isPhotoshopEditJob(j: Job): boolean { return Object.hasOwn(j.checkpoint, "photoshopEdit"); }
export function photoshopCheckpoint(e: PhotoshopExecution): JsonObject { return cloneStudioJson({ photoshopEdit: e }) as JsonObject; }
/** Client-safe shape validation invoked by the shared Asset validator. These
 * adapters describe native editing, never model/prompt-generated content. */
export function validatePhotoshopAssetShape(a: Asset): void {
  const p = a.provenance, m = p.adapterMetadata;
  if (!m || ![PHOTOSHOP_SOURCE_ADAPTER, PHOTOSHOP_PREVIEW_ADAPTER].includes(m.adapterId) || m.provider !== null || m.model !== null || m.providerJobId !== null || m.externalGenerationId !== null || p.promptId !== null || p.negativePrompt !== null || p.referenceAssets.length || p.cost.minorUnits !== 0 || a.dependencies.length || a.supersededBy !== null || a.lineage.length !== p.parentAssets.length || a.lineage.some((r,i) => r.assetId !== p.parentAssets[i].assetId || r.version !== p.parentAssets[i].version)) return photoshopFail("PHOTOSHOP_ASSET_BINDING");
  const s = photoshopObject(m.settings);
  if (m.adapterId === PHOTOSHOP_SOURCE_ADAPTER) {
    photoshopExact(s, "format,catalogueId,shotId,descriptorHash,psdSha256"); assertStudioId(s.shotId,"shot"); photoshopHash(s.psdSha256);
    if (a.assetType !== "DOCUMENT" || s.descriptorHash !== a.contentHash || typeof s.catalogueId !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/u.test(s.catalogueId)) photoshopFail("PHOTOSHOP_ASSET_BINDING");
    if (s.format === "studio-photoshop-source-v1") { if (a.version !== 1 || a.lineage.length || p.jobId !== null) photoshopFail("PHOTOSHOP_ASSET_BINDING"); }
    else if (s.format !== "studio-photoshop-source-revision-v1" || a.lineage.length !== 1 || a.lineage[0].assetId !== a.assetId || a.lineage[0].version !== a.version - 1 || p.jobId === null) photoshopFail("PHOTOSHOP_ASSET_BINDING");
  } else {
    photoshopExact(s,"format,shotId,width,height,byteLength,sourceLabel,proposalDigest"); assertStudioId(s.shotId,"shot"); photoshopHash(s.proposalDigest); photoshopInteger(s.width,1,PHOTOSHOP_LIMITS.dimension); photoshopInteger(s.height,1,PHOTOSHOP_LIMITS.dimension); photoshopInteger(s.byteLength,57,PHOTOSHOP_LIMITS.pngBytes);
    if (a.assetType !== "IMAGE" || s.format !== "studio-photoshop-preview-v1" || !/^asset_photoshop_preview_[a-f0-9]{24}$/u.test(a.assetId) || a.version !== 1 || a.lineage.length !== 1 || p.jobId === null || typeof s.sourceLabel !== "string" || !s.sourceLabel || s.sourceLabel.length > 256) photoshopFail("PHOTOSHOP_PREVIEW_BINDING");
  }
}
