import "server-only";
import type { Asset, Job, JsonObject } from "./domain";
import { hashJarvisChatCanonicalJson as digest } from "../jarvis-chat/jarvis-chat-crypto";
import { IMAGE_ENGINE_ID,IMAGE_MODEL_NAME,IMAGE_MODEL_SHA256 } from "./image-generation-contract";

export const STUDIO_IMAGE_ADAPTER = "studio-comfyui-image-v1";
export const STUDIO_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const STUDIO_IMAGE_ARTIFACT_MAX_BYTES = 262144;
export type StudioImagePhase = "PREPARED" | "SUBMITTING" | "QUEUED" | "RUNNING" | "UNCERTAIN" | "COMPLETED" | "FAILED" | "CANCELLED";
export type StudioImageExecution = {
  format: "studio-image-execution-v1"; proposalId: string; proposalDigest: string; artifactHash: string;
  preparedRevision: number; promptId: string; configDigest: string; phase: StudioImagePhase;
  claimHash: string | null; engineJobId: string | null; observationDigest: string | null;
};
export class StudioImageRecordError extends Error {
  constructor(readonly code: string, message = "The exact local-image operation could not be verified. No automatic retry is permitted.") { super(message); this.name = "StudioImageRecordError"; }
}
export const imageRecordFail = (code: string): never => { throw new StudioImageRecordError(code); };
const hash = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v);
export const isStudioImageJob = (job: Job): boolean => Object.hasOwn(job.checkpoint ?? {}, "imageGeneration");
export const isStudioImageAsset = (asset: Asset): boolean => asset.provenance.adapterMetadata?.adapterId === STUDIO_IMAGE_ADAPTER;
export function imageExecutionCheckpoint(value: StudioImageExecution): JsonObject { return { imageGeneration: value as unknown as JsonObject }; }
export function readStudioImageJob(job: Job): StudioImageExecution {
  const v = job.checkpoint.imageGeneration as unknown as StudioImageExecution;
  if (Object.keys(job.checkpoint).join() !== "imageGeneration" || !v || Object.keys(v).sort().join() !== "artifactHash,claimHash,configDigest,engineJobId,format,observationDigest,phase,preparedRevision,promptId,proposalDigest,proposalId" || v.format !== "studio-image-execution-v1" || ![v.proposalId,v.proposalDigest,v.artifactHash,v.configDigest].every(hash) || !Number.isSafeInteger(v.preparedRevision) || v.preparedRevision < 1 || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(v.promptId) || v.claimHash !== null && !hash(v.claimHash) || v.observationDigest !== null && !hash(v.observationDigest) || v.engineJobId !== null && v.engineJobId !== v.promptId) imageRecordFail("IMAGE_JOB_BINDING");
  const states: Record<StudioImagePhase, Job["state"]> = { PREPARED:"QUEUED",SUBMITTING:"RUNNING",QUEUED:"WAITING_EXTERNAL",RUNNING:"WAITING_EXTERNAL",UNCERTAIN:"WAITING_EXTERNAL",COMPLETED:"SUCCEEDED",FAILED:"FAILED",CANCELLED:"CANCELLED" };
  if (!Object.hasOwn(states,v.phase) || job.state !== states[v.phase] || job.type !== "GENERATION" || !job.shotId || job.dependencies.length || job.inputs.length>1 || job.maxAttempts !== 1 || job.externalActions.length || job.requiredGates.length || job.costEstimate.minorUnits || job.actualCost.minorUnits || job.approvalSubjectHash !== v.proposalDigest || job.jobId!==`job_image_${v.proposalId.slice(0,24)}`) imageRecordFail("IMAGE_JOB_BINDING");
  const unadmitted = v.phase === "PREPARED" || v.phase === "CANCELLED" && job.attempt === 0;
  if (unadmitted ? job.attempt !== 0 || job.dispatch !== null || v.claimHash !== null || v.engineJobId !== null : job.attempt !== 1 || !job.dispatch || !hash(v.claimHash)) imageRecordFail("IMAGE_JOB_AUTHORITY");
  if (v.phase === "COMPLETED" ? job.outputs.length !== 1 || job.adapterMetadata?.adapterId !== STUDIO_IMAGE_ADAPTER || job.dispatch?.state !== "COMPLETED" : job.outputs.length !== 0 || job.adapterMetadata !== null) imageRecordFail("IMAGE_JOB_OUTPUT_BINDING");
  if(v.phase==="SUBMITTING"&&(job.dispatch?.state!=="INTENT_RECORDED"||v.engineJobId!==null)||["QUEUED","RUNNING","COMPLETED"].includes(v.phase)&&v.engineJobId!==v.promptId||!unadmitted&&!["SUBMITTING","COMPLETED"].includes(v.phase)&&job.dispatch?.state!=="ACKNOWLEDGED")imageRecordFail("IMAGE_JOB_AUTHORITY");
  return v;
}
export function validateStudioImageAsset(asset: Asset): void {
  const p = asset.provenance, m = p.adapterMetadata, s = m?.settings;
  if(!m||!s)return imageRecordFail("IMAGE_ASSET_BINDING");
  if (!isStudioImageAsset(asset) || asset.assetType !== "IMAGE" || asset.approvalState !== "DRAFT" || asset.supersededBy !== null || !m || m.provider !== "COMFYUI" || !m.model || !m.providerJobId || m.externalGenerationId !== m.providerJobId || !p.jobId || !p.promptId || p.cost.minorUnits !== 0 || p.approvalState !== "DRAFT" || p.contentHash !== asset.contentHash || digest(p.referenceAssets) !== digest(p.parentAssets) || digest(asset.dependencies) !== digest(p.parentAssets) || asset.version !== 1 || asset.lineage.length || !s) imageRecordFail("IMAGE_ASSET_BINDING");
  if (Object.keys(s).sort().join() !== "artifactHash,byteLength,contentType,engineId,height,modelSha256,proposalDigest,seed,shotId,sourceLabel,width" || s.contentType !== "image/png" || !Number.isSafeInteger(s.byteLength) || Number(s.byteLength)<1 || Number(s.byteLength)>STUDIO_IMAGE_MAX_BYTES || s.width !== 512 || s.height !== 512 || !hash(s.artifactHash) || !hash(s.proposalDigest) || s.modelSha256!==IMAGE_MODEL_SHA256 || m.model!==IMAGE_MODEL_NAME || !Number.isSafeInteger(s.seed) || s.engineId!==IMAGE_ENGINE_ID || typeof s.sourceLabel !== "string" || s.sourceLabel.length > 256 || typeof s.shotId !== "string" || !/^shot_[a-z0-9_]{1,120}$/u.test(s.shotId) || p.parentAssets.length>1 || asset.assetId!=="asset_image_"+digest({projectId:asset.projectId,jobId:p.jobId}).slice(0,24) || !p.jobId?.startsWith("job_image_") || p.promptId!=="prompt_image_"+p.jobId.slice("job_image_".length)) imageRecordFail("IMAGE_ASSET_BINDING");
}
