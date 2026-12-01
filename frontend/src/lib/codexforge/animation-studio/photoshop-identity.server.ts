import "server-only";
import { hashJarvisChatCanonicalJson as digest } from "../jarvis-chat/jarvis-chat-crypto";
import type { Asset, Job } from "./domain";
import { resolveAssetPath, assertStudioId } from "./workspace";
import { PHOTOSHOP_PREVIEW_ADAPTER, PHOTOSHOP_SOURCE_ADAPTER, PHOTOSHOP_TEXT_ADAPTER, PHOTOSHOP_LIMITS, photoshopExact, photoshopFail, photoshopHash, photoshopInteger, photoshopObject, photoshopSemanticValue, photoshopTime, validatePhotoshopInspection, validatePhotoshopReview, validatePhotoshopTextProposal, validatePhotoshopVerification, validatePhotoshopPreExecutionRejection, type PhotoshopExecution, type PhotoshopInspection, type PhotoshopTextProposal } from "./photoshop-contract";

const same = (a: unknown, b: unknown) => digest(a) === digest(b);
export function assertPhotoshopInspectionIdentity(value: unknown): PhotoshopInspection { const i = validatePhotoshopInspection(value); if (digest(photoshopSemanticValue(i)) !== i.semanticDigest) photoshopFail("PHOTOSHOP_INSPECTION_IDENTITY"); return i; }
export function assertPhotoshopProposalInspection(p: PhotoshopTextProposal, inspection: PhotoshopInspection): void {
  const i = assertPhotoshopInspectionIdentity(inspection), target = i.layers.find(l => l.layerId === p.target.layerId);
  if (digest(i) !== p.inspectionDigest || i.psdSha256 !== p.psdSha256 || i.photoshopVersion !== p.photoshop.version || !target || target.kind !== "TEXT" || target.locked || !target.visible || !same(target.path, p.target.path) || target.name !== p.target.name || target.text !== p.target.originalText) photoshopFail("PHOTOSHOP_SOURCE_STALE");
}
/** This verifies the qualified snapshot, not arbitrary unknown Photoshop properties. */
export function assertPhotoshopOnlyTextChanged(before: PhotoshopInspection, after: PhotoshopInspection, p: PhotoshopTextProposal): void {
  assertPhotoshopProposalInspection(p, before); assertPhotoshopInspectionIdentity(after);
  const expected = { ...photoshopSemanticValue(before), layers: before.layers.map(l => l.layerId === p.target.layerId ? { ...l, text: p.replacementText } : l) };
  if (!same(expected, photoshopSemanticValue(after)) || after.photoshopVersion !== before.photoshopVersion || after.psdSha256 === before.psdSha256) photoshopFail("PHOTOSHOP_UNEXPECTED_CHANGE");
}
export function validatePhotoshopSourceAsset(asset: Asset): void {
  const m = asset.provenance.adapterMetadata, s = photoshopObject(m?.settings);
  photoshopExact(s, "format,catalogueId,shotId,descriptorHash,psdSha256"); assertStudioId(s.shotId, "shot"); photoshopHash(s.psdSha256);
  if (asset.assetType !== "DOCUMENT" || m?.adapterId !== PHOTOSHOP_SOURCE_ADAPTER || m.provider !== null || m.model !== null || m.providerJobId !== null || m.externalGenerationId !== null || !["studio-photoshop-source-v1", "studio-photoshop-source-revision-v1"].includes(String(s.format)) || typeof s.catalogueId !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/u.test(s.catalogueId) || s.descriptorHash !== asset.contentHash || asset.provenance.contentHash !== asset.contentHash || asset.sourcePath !== resolveAssetPath(asset.projectId, asset, "DOCUMENT", asset.contentHash) || asset.provenance.cost.minorUnits !== 0 || asset.dependencies.length || asset.supersededBy !== null || !same(asset.lineage, asset.provenance.parentAssets)) photoshopFail("PHOTOSHOP_ASSET_BINDING");
  if (s.format === "studio-photoshop-source-v1" ? asset.version !== 1 || asset.lineage.length !== 0 || asset.provenance.jobId !== null : asset.lineage.length !== 1 || asset.lineage[0].assetId !== asset.assetId || asset.lineage[0].version !== asset.version - 1 || !asset.provenance.jobId) photoshopFail("PHOTOSHOP_ASSET_BINDING");
}
export function validatePhotoshopPreviewAsset(asset: Asset): void {
  const m = asset.provenance.adapterMetadata, s = photoshopObject(m?.settings); photoshopExact(s, "format,shotId,width,height,byteLength,sourceLabel,proposalDigest"); assertStudioId(s.shotId, "shot"); photoshopHash(s.proposalDigest); photoshopInteger(s.width, 1, PHOTOSHOP_LIMITS.dimension); photoshopInteger(s.height, 1, PHOTOSHOP_LIMITS.dimension); photoshopInteger(s.byteLength, 57, PHOTOSHOP_LIMITS.pngBytes);
  if (asset.assetType !== "IMAGE" || !/^asset_photoshop_preview_[a-f0-9]{24}$/u.test(asset.assetId) || asset.version !== 1 || m?.adapterId !== PHOTOSHOP_PREVIEW_ADAPTER || m.provider !== null || m.model !== null || m.providerJobId !== null || m.externalGenerationId !== null || s.format !== "studio-photoshop-preview-v1" || typeof s.sourceLabel !== "string" || !s.sourceLabel || s.sourceLabel.length > 256 || asset.provenance.contentHash !== asset.contentHash || asset.sourcePath !== resolveAssetPath(asset.projectId, asset, "IMAGE", asset.contentHash) || asset.provenance.cost.minorUnits !== 0 || !asset.provenance.jobId || asset.lineage.length !== 1 || !same(asset.lineage, asset.provenance.parentAssets) || asset.dependencies.length || asset.supersededBy !== null) photoshopFail("PHOTOSHOP_PREVIEW_BINDING");
}
export function readPhotoshopEditJob(job: Job): PhotoshopExecution {
  const c = photoshopObject(job.checkpoint); photoshopExact(c, "photoshopEdit"); const e = photoshopObject(c.photoshopEdit); photoshopExact(e, "format,proposal,proposalDigest,preparedRevision,phase,process,verification,source,preview,review" + (e.phase === "REJECTED" ? ",rejection" : ""));
  const p = validatePhotoshopTextProposal(e.proposal), states = { PREPARED: "QUEUED", RUNNING: "RUNNING", COMPLETED: "SUCCEEDED", FAILED: "FAILED", INTERRUPTED: "FAILED", REJECTED: "CANCELLED" };
  if (e.format !== "studio-photoshop-text-execution-v1" || job.type !== "EDIT" || job.maxAttempts !== 1 || job.externalActions.length || job.dependencies.length || job.requiredGates.length || job.costEstimate.minorUnits || job.actualCost.minorUnits || job.projectId !== p.projectId || job.shotId !== p.shotId || !same(job.inputs, [p.source]) || e.proposalDigest !== digest(p) || job.approvalSubjectHash !== e.proposalDigest || !Object.hasOwn(states, String(e.phase)) || job.state !== states[e.phase as keyof typeof states]) photoshopFail("PHOTOSHOP_JOB_BINDING");
  photoshopInteger(e.preparedRevision);
  if (e.phase === "PREPARED" || e.phase === "REJECTED") {
    if (job.attempt !== 0 || job.dispatch !== null || e.process !== null || job.startedAt !== null) photoshopFail("PHOTOSHOP_JOB_BINDING");
    if (e.phase === "PREPARED" && job.finishedAt !== null) photoshopFail("PHOTOSHOP_JOB_BINDING");
    if (e.phase === "REJECTED") { const r = validatePhotoshopPreExecutionRejection(e.rejection); if (job.finishedAt !== r.at || r.at < job.createdAt || job.error?.code !== r.code || job.error.retryable !== false) photoshopFail("PHOTOSHOP_REJECTION_BINDING"); }
  } else if (job.attempt !== 1 || job.dispatch === null || job.startedAt === null) photoshopFail("PHOTOSHOP_JOB_BINDING");
  if (e.process !== null) { const q = photoshopObject(e.process); photoshopExact(q, "pid,identity,executableSha256,startedAt"); photoshopInteger(q.pid, 1, 2_147_483_647); photoshopTime(q.startedAt); if (typeof q.identity !== "string" || !q.identity || q.identity.length > 256 || q.executableSha256 !== p.photoshop.sha256 || job.startedAt === null || String(q.startedAt) < job.startedAt || job.finishedAt !== null && String(q.startedAt) > job.finishedAt) photoshopFail("PHOTOSHOP_JOB_BINDING"); }
  if (e.phase === "COMPLETED") {
    const v = validatePhotoshopVerification(e.verification, p), source = photoshopObject(e.source), preview = photoshopObject(e.preview); photoshopExact(source, "assetId,version"); photoshopExact(preview, "assetId,version"); assertStudioId(source.assetId, "asset"); assertStudioId(preview.assetId, "asset");
    if (source.assetId !== p.source.assetId || source.version !== p.source.version + 1 || preview.version !== 1 || !same(job.outputs, [source, preview]) || !e.process || job.finishedAt === null || job.dispatch?.state !== "COMPLETED" || job.adapterMetadata?.adapterId !== PHOTOSHOP_TEXT_ADAPTER || job.adapterMetadata.settings.proposalDigest !== e.proposalDigest || job.adapterMetadata.settings.psdSha256 !== v.outputSha256 || job.adapterMetadata.settings.pngSha256 !== v.pngSha256) return photoshopFail("PHOTOSHOP_JOB_BINDING");
    if (e.review !== null) { const r = validatePhotoshopReview(e.review); if (r.at < job.finishedAt) photoshopFail("PHOTOSHOP_REVIEW_BINDING"); }
  } else if (job.outputs.length || e.source !== null || e.preview !== null || e.verification !== null || e.review !== null || job.adapterMetadata !== null || e.phase === "RUNNING" && (job.dispatch?.state !== "INTENT_RECORDED" || job.finishedAt !== null) || ["FAILED", "INTERRUPTED"].includes(String(e.phase)) && (job.dispatch?.state !== "ACKNOWLEDGED" || job.finishedAt === null)) photoshopFail("PHOTOSHOP_JOB_BINDING");
  return e as unknown as PhotoshopExecution;
}
export function validatePhotoshopOutputPair(job: Job, assets: readonly Asset[]): void {
  const e = readPhotoshopEditJob(job); if (e.phase !== "COMPLETED" || !e.source || !e.preview || !e.verification) photoshopFail("PHOTOSHOP_OUTPUT_INCOMPLETE");
  const source = assets.find(a => a.assetId === e.source!.assetId && a.version === e.source!.version), preview = assets.find(a => a.assetId === e.preview!.assetId && a.version === e.preview!.version);
  if (!source || !preview) photoshopFail("PHOTOSHOP_OUTPUT_INCOMPLETE"); validatePhotoshopSourceAsset(source!); validatePhotoshopPreviewAsset(preview!);
  if (source!.projectId !== job.projectId || preview!.projectId !== job.projectId || source!.provenance.jobId !== job.jobId || preview!.provenance.jobId !== job.jobId || source!.provenance.adapterMetadata!.settings.psdSha256 !== e.verification!.outputSha256 || preview!.contentHash !== e.verification!.pngSha256 || preview!.provenance.adapterMetadata!.settings.proposalDigest !== e.proposalDigest || !same(source!.lineage, [e.proposal.source]) || !same(preview!.lineage, [e.source]) || preview!.provenance.adapterMetadata!.settings.width !== e.verification!.canvas.width || preview!.provenance.adapterMetadata!.settings.height !== e.verification!.canvas.height || preview!.provenance.adapterMetadata!.settings.byteLength !== e.verification!.pngBytes) photoshopFail("PHOTOSHOP_OUTPUT_BINDING");
}
export function assertPhotoshopJobTransition(before: Job, after: Job): void {
  const a = readPhotoshopEditJob(before), b = readPhotoshopEditJob(after);
  if (a.phase === "COMPLETED" && a.review === null && b.phase === "COMPLETED" && b.review !== null) { const expected = { ...after, checkpoint: { photoshopEdit: { ...b, review: null } } }; if (!same(before, expected)) photoshopFail("PHOTOSHOP_HISTORY_CHANGED"); }
  else if (a.phase === "PREPARED" && b.phase === "REJECTED") { const { rejection: omitted, ...withoutRejection } = b; void omitted; const expected = { ...after, state: "QUEUED", finishedAt: null, error: null, checkpoint: { photoshopEdit: { ...withoutRejection, phase: "PREPARED" } } }; if (!same(before, expected)) photoshopFail("PHOTOSHOP_HISTORY_CHANGED"); }
  else if (["COMPLETED", "FAILED", "INTERRUPTED", "REJECTED"].includes(a.phase) && !same(before, after)) photoshopFail("PHOTOSHOP_HISTORY_CHANGED");
}
