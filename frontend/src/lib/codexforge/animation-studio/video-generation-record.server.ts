import "server-only";
import type { Asset, Job, JsonObject } from "./domain";
import { hashJarvisChatCanonicalJson as digest } from "../jarvis-chat/jarvis-chat-crypto";
import { VIDEO_ENGINE_ID, VIDEO_MODELS, VIDEO_WORKFLOW_DIGEST, buildVideoGenerationWorkflow, validateVideoGenerationProposal, videoGenerationProposalDigest } from "./video-generation-contract";
import { isGeneratedVideoDerivedAsset, isGeneratedVideoNativeAsset, localMediaTechnicalMetadata, STUDIO_VIDEO_DERIVED_ADAPTER, STUDIO_VIDEO_NATIVE_ADAPTER } from "./footage-contract";

export { STUDIO_VIDEO_DERIVED_ADAPTER, STUDIO_VIDEO_NATIVE_ADAPTER };
export const STUDIO_VIDEO_MAX_BYTES = 128 * 1024 * 1024;
export const STUDIO_VIDEO_ARTIFACT_MAX_BYTES = 262144;
export type StudioVideoPhase = "PREPARED" | "SUBMITTING" | "QUEUED" | "RUNNING" | "UNCERTAIN" | "COMPLETED" | "FAILED" | "CANCELLED";
export type StudioVideoExecution = {
  format: "studio-video-execution-v1"; proposalId: string; proposalDigest: string; artifactHash: string;
  preparedRevision: number; promptId: string; configDigest: string; phase: StudioVideoPhase;
  claimHash: string | null; engineJobId: string | null; observationDigest: string | null;
};
export class StudioVideoRecordError extends Error {
  constructor(readonly code: string, message = "The exact local-video operation could not be verified. No automatic retry is permitted.") { super(message); this.name = "StudioVideoRecordError"; }
}
export const videoRecordFail = (code: string): never => { throw new StudioVideoRecordError(code); };
const hash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const uuid = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value);
const same = (a: unknown, b: unknown) => digest(a) === digest(b);
const keys = (value: object, expected: string) => Object.keys(value).sort().join() === expected.split(",").sort().join();
export const isStudioVideoJob = (job: Job): boolean => Object.hasOwn(job.checkpoint ?? {}, "videoGeneration");
export const isStudioVideoAsset = (asset: Asset): boolean => isGeneratedVideoNativeAsset(asset) || isGeneratedVideoDerivedAsset(asset);
export function videoExecutionCheckpoint(value: StudioVideoExecution): JsonObject { return { videoGeneration: value as unknown as JsonObject }; }
export function readStudioVideoJob(job: Job): StudioVideoExecution {
  const v = job.checkpoint.videoGeneration as unknown as StudioVideoExecution;
  if (!keys(job.checkpoint, "videoGeneration") || !v || !keys(v, "format,proposalId,proposalDigest,artifactHash,preparedRevision,promptId,configDigest,phase,claimHash,engineJobId,observationDigest") || v.format !== "studio-video-execution-v1" || ![v.proposalId, v.proposalDigest, v.artifactHash, v.configDigest].every(hash) || !Number.isSafeInteger(v.preparedRevision) || v.preparedRevision < 1 || !uuid(v.promptId) || v.claimHash !== null && !hash(v.claimHash) || v.observationDigest !== null && !hash(v.observationDigest) || v.engineJobId !== null && v.engineJobId !== v.promptId) videoRecordFail("VIDEO_JOB_BINDING");
  const states: Record<StudioVideoPhase, Job["state"]> = { PREPARED: "QUEUED", SUBMITTING: "RUNNING", QUEUED: "WAITING_EXTERNAL", RUNNING: "WAITING_EXTERNAL", UNCERTAIN: "WAITING_EXTERNAL", COMPLETED: "SUCCEEDED", FAILED: "FAILED", CANCELLED: "CANCELLED" };
  if (!Object.hasOwn(states, v.phase) || job.state !== states[v.phase] || job.type !== "GENERATION" || !job.shotId || job.dependencies.length || job.inputs.length !== 1 || job.maxAttempts !== 1 || job.externalActions.length || job.requiredGates.length || job.costEstimate.minorUnits || job.actualCost.minorUnits || job.approvalSubjectHash !== v.proposalDigest || job.jobId !== `job_video_${v.proposalId.slice(0, 24)}`) videoRecordFail("VIDEO_JOB_BINDING");
  const unadmitted = v.phase === "PREPARED" || v.phase === "CANCELLED" && job.attempt === 0;
  if (unadmitted ? job.attempt !== 0 || job.dispatch !== null || v.claimHash !== null || v.engineJobId !== null : job.attempt !== 1 || !job.dispatch || !hash(v.claimHash)) videoRecordFail("VIDEO_JOB_AUTHORITY");
  if (v.phase === "COMPLETED" ? job.outputs.length !== 1 || job.outputs[0].version !== 2 || job.adapterMetadata?.adapterId !== STUDIO_VIDEO_DERIVED_ADAPTER || job.dispatch?.state !== "COMPLETED" : job.outputs.length !== 0 || job.adapterMetadata !== null) videoRecordFail("VIDEO_JOB_OUTPUT_BINDING");
  if (v.phase === "SUBMITTING" && (job.dispatch?.state !== "INTENT_RECORDED" || v.engineJobId !== null) || ["QUEUED", "RUNNING", "COMPLETED"].includes(v.phase) && v.engineJobId !== v.promptId || !unadmitted && !["SUBMITTING", "COMPLETED"].includes(v.phase) && job.dispatch?.state !== "ACKNOWLEDGED") videoRecordFail("VIDEO_JOB_AUTHORITY");
  return v;
}
export function validateStudioVideoAsset(asset: Asset): void {
  const p = asset.provenance, m = p.adapterMetadata, s = m?.settings;
  if (!m || !s || !isStudioVideoAsset(asset) || asset.assetType !== "VIDEO" || asset.approvalState !== "DRAFT" || asset.supersededBy !== null || m.provider !== "COMFYUI" || m.model !== VIDEO_MODELS[0].name || !uuid(m.providerJobId) || m.externalGenerationId !== m.providerJobId || !p.jobId?.startsWith("job_video_") || p.promptId !== "prompt_video_" + p.jobId.slice("job_video_".length) || p.cost.minorUnits !== 0 || p.approvalState !== "DRAFT" || p.contentHash !== asset.contentHash || p.referenceAssets.length !== 1) return videoRecordFail("VIDEO_ASSET_BINDING");
  const native = isGeneratedVideoNativeAsset(asset);
  if (!keys(s, "artifactHash,proposalDigest,engineId,workflowDigest,models,seed,shotId,sourceImage,sourceLabel,originalName,byteLength,contentType,storage,acquisition,nativeTechnical" + (native ? "" : ",technical,conversion")) || !hash(s.artifactHash) || !hash(s.proposalDigest) || s.engineId !== VIDEO_ENGINE_ID || s.workflowDigest !== VIDEO_WORKFLOW_DIGEST || !same(s.models, VIDEO_MODELS) || !Number.isSafeInteger(s.seed) || Number(s.seed) < 0 || Number(s.seed) > 4294967295 || typeof s.shotId !== "string" || !/^shot_[a-z0-9_]{1,120}$/u.test(s.shotId) || typeof s.sourceLabel !== "string" || !s.sourceLabel.trim() || s.sourceLabel.length > 256 || s.originalName !== (native ? "generated-native.mp4" : "generated-editorial.mp4") || !Number.isSafeInteger(s.byteLength) || Number(s.byteLength) < 1 || Number(s.byteLength) > STUDIO_VIDEO_MAX_BYTES || s.contentType !== "video/mp4" || s.storage !== "studio-footage-chunks-v1" || s.acquisition !== (native ? "NATIVE_LOCAL_IMAGE_TO_VIDEO" : "QUALIFIED_LOCAL_VIDEO_DERIVATIVE")) videoRecordFail("VIDEO_ASSET_BINDING");
  const source = s.sourceImage as JsonObject;
  if (!source || Array.isArray(source) || !keys(source, "assetId,version,sha256") || typeof source.assetId !== "string" || !/^asset_[a-z0-9_]{1,120}$/u.test(source.assetId) || !Number.isSafeInteger(source.version) || Number(source.version) < 1 || !hash(source.sha256) || !same(p.referenceAssets, [{ assetId: source.assetId, version: source.version }])) videoRecordFail("VIDEO_SOURCE_BINDING");
  if (!same(s.nativeTechnical, { width: 512, height: 512, frames: 81, fps: 24, duration: { numerator: 81, denominator: 24 }, audio: false }) || asset.assetId !== "asset_video_" + digest({ projectId: asset.projectId, jobId: p.jobId }).slice(0, 24)) videoRecordFail("VIDEO_NATIVE_BINDING");
  const nativeRef = { assetId: asset.assetId, version: 1 };
  if (native) {
    if (asset.version !== 1 || asset.lineage.length || !same(p.parentAssets, p.referenceAssets) || !same(asset.dependencies, p.referenceAssets)) videoRecordFail("VIDEO_NATIVE_BINDING");
  } else {
    if (asset.version !== 2 || !same(asset.lineage, [nativeRef]) || !same(p.parentAssets, [nativeRef]) || !same(asset.dependencies, [...p.referenceAssets, nativeRef])) videoRecordFail("VIDEO_DERIVATIVE_BINDING");
    const t = localMediaTechnicalMetadata(asset), c = s.conversion as JsonObject;
    if (t.mediaType !== "VIDEO" || t.width !== 512 || t.height !== 512 || t.sourceUnits !== 84 || t.duration.numerator !== 84 || t.duration.denominator !== 25 || !c || Array.isArray(c) || !keys(c, "format,nativeSha256,editorialSha256,nativeFrames,nativeFps,editorialFrames,editorialFps,width,height,audio,sourceMatrix,outputMatrix,primariesTransfer,method,proofDigest") || c.format !== "studio-video-editorial-conversion-v1" || !hash(c.nativeSha256) || c.editorialSha256 !== asset.contentHash || c.nativeFrames !== 81 || c.nativeFps !== 24 || c.editorialFrames !== 84 || c.editorialFps !== 25 || c.width !== 512 || c.height !== 512 || c.audio !== false || c.sourceMatrix !== "bt601-limited" || c.outputMatrix !== "bt709-limited" || c.primariesTransfer !== "SDR-BT709-assumption" || c.method !== "frame-resample-no-speed-relabel" || !hash(c.proofDigest)) videoRecordFail("VIDEO_CONVERSION_BINDING");
  }
}
/** Both retained versions resolve to one job; only v2 is its editorial output. */
export function validateStudioVideoOutputPair(job: Job, assets: readonly Asset[]): void {
  const e = readStudioVideoJob(job), own = assets.filter(a => a.provenance.jobId === job.jobId && isStudioVideoAsset(a));
  if (e.phase !== "COMPLETED") { if (own.length) videoRecordFail("VIDEO_OUTPUT_BINDING"); return; }
  const assetId = "asset_video_" + digest({ projectId: job.projectId, jobId: job.jobId }).slice(0, 24);
  const native = own.find(a => a.assetId === assetId && a.version === 1), editorial = own.find(a => a.assetId === assetId && a.version === 2);
  if (own.length !== 2 || !native || !editorial || !isGeneratedVideoNativeAsset(native) || !isGeneratedVideoDerivedAsset(editorial)) return videoRecordFail("VIDEO_OUTPUT_BINDING");
  for (const asset of [native, editorial]) {
    validateStudioVideoAsset(asset);
    const m = asset.provenance.adapterMetadata!, s = m.settings;
    if (asset.projectId !== job.projectId || s.shotId !== job.shotId || s.artifactHash !== e.artifactHash || s.proposalDigest !== e.proposalDigest || m.providerJobId !== e.promptId || !same(asset.provenance.referenceAssets, job.inputs)) videoRecordFail("VIDEO_OUTPUT_BINDING");
    const source = s.sourceImage as JsonObject;
    if (!assets.some(a => a.assetId === source.assetId && a.version === source.version && a.assetType === "IMAGE" && a.contentHash === source.sha256)) videoRecordFail("VIDEO_SOURCE_BINDING");
  }
  if (!same(job.outputs, [{ assetId, version: 2 }]) || !same(job.adapterMetadata, editorial.provenance.adapterMetadata) || (editorial.provenance.adapterMetadata!.settings.conversion as JsonObject).nativeSha256 !== native.contentHash || !same(native.provenance.adapterMetadata!.settings.sourceImage, editorial.provenance.adapterMetadata!.settings.sourceImage) || native.provenance.adapterMetadata!.settings.seed !== editorial.provenance.adapterMetadata!.settings.seed) videoRecordFail("VIDEO_OUTPUT_BINDING");
}
/** Validate the compact immutable source artifact whenever a persisted job is reopened. */
export function validateStudioVideoArtifact(job: Job, assets: readonly Asset[], value: unknown) {
  const e = readStudioVideoJob(job);
  if (!value || typeof value !== "object" || Array.isArray(value) || !keys(value, "format,proposal,workflow")) videoRecordFail("VIDEO_ARTIFACT_INVALID");
  const artifact = value as {format: unknown; proposal: unknown; workflow: unknown}, proposal = validateVideoGenerationProposal(artifact.proposal);
  if (artifact.format !== "studio-video-generation-source-v1" || digest(value) !== e.artifactHash || videoGenerationProposalDigest(proposal) !== e.proposalDigest || proposal.engineConfigDigest !== e.configDigest || proposal.projectId !== job.projectId || proposal.shotId !== job.shotId || !same(job.inputs, [{assetId: proposal.input.assetId, version: proposal.input.version}]) || !same(artifact.workflow, buildVideoGenerationWorkflow(proposal, e.promptId))) videoRecordFail("VIDEO_ARTIFACT_INVALID");
  if (!assets.some(a => a.assetId === proposal.input.assetId && a.version === proposal.input.version && a.assetType === "IMAGE" && a.contentHash === proposal.input.sha256)) videoRecordFail("VIDEO_SOURCE_BINDING");
  for (const asset of assets.filter(a => a.provenance.jobId === job.jobId && isStudioVideoAsset(a))) {
    const s = asset.provenance.adapterMetadata!.settings;
    if (!same(s.sourceImage, proposal.input) || s.seed !== proposal.settings.seed || s.workflowDigest !== proposal.workflowDigest || !same(s.models, proposal.models)) videoRecordFail("VIDEO_OUTPUT_BINDING");
  }
  return proposal;
}
