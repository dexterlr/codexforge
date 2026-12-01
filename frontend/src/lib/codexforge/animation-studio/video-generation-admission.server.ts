import "server-only";
import { createStudioGenerationAdmission, type GenerationAdmissionClaim, type GenerationAdmissionInput, type GenerationAdmissionFinish, type GenerationAdmissionOutcome } from "./generation-admission.server";

export type VideoAdmissionConfig = {
  policyRoot: string;
  origin: string;
  /** Digest of the reviewed workflow AND its complete pinned model set. */
  workflowDigest: string;
  maximumJobs: 4 | 5;
  allowedProjectId: string | null;
};
export type StudioVideoClaim = GenerationAdmissionClaim<"studio-video-admission-v1">;
export class StudioVideoAdmissionError extends Error {
  constructor(readonly code: string) { super("The exact local-video allowance could not be verified. No automatic retry or renewal is permitted."); this.name = "StudioVideoAdmissionError"; }
}
const fail = (suffix: string): never => { throw new StudioVideoAdmissionError(`VIDEO_${suffix}`); };
const hash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
function exact(value: unknown, keys: string, suffix: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).sort().join() !== keys.split(",").sort().join()) fail(suffix);
}
function configuration(config: VideoAdmissionConfig): VideoAdmissionConfig {
  exact(config, "policyRoot,origin,workflowDigest,maximumJobs,allowedProjectId", "POLICY_INVALID");
  if (typeof config.policyRoot !== "string" || !hash(config.workflowDigest) || ![4, 5].includes(config.maximumJobs) || config.allowedProjectId !== null && (typeof config.allowedProjectId !== "string" || !/^project_[a-z0-9_]{1,120}$/u.test(config.allowedProjectId))) fail("POLICY_INVALID");
  let url: URL;
  try { url = new URL(config.origin); } catch { return fail("POLICY_INVALID"); }
  if (typeof config.origin !== "string" || url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.origin !== config.origin || url.pathname !== "/" || url.username + url.password + url.search + url.hash !== "" || !Number.isInteger(Number(url.port)) || Number(url.port) < 1024 || Number(url.port) > 65535) fail("POLICY_INVALID");
  return config;
}
function identity(input: GenerationAdmissionInput | GenerationAdmissionFinish) {
  if (!/^project_[a-z0-9_]{1,120}$/u.test(input.projectId) || !/^job_[a-z0-9_]{1,120}$/u.test(input.jobId) || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(input.promptId)) fail("CLAIM_BINDING");
}
const admission = createStudioGenerationAdmission<VideoAdmissionConfig, StudioVideoClaim["format"]>({
  kind: "video", policyFormat: "studio-video-policy-v1", claimFormat: "studio-video-admission-v1", terminalFormat: "studio-video-terminal-v1", maximumJobs: [4, 5],
  policyIdentity: config => ({ format: "studio-video-policy-v1", origin: config.origin, workflowDigest: config.workflowDigest, maximumJobs: config.maximumJobs, allowedProjectId: config.allowedProjectId }),
  fail,
});
export function studioVideoAdmissionStatus(config: VideoAdmissionConfig) { return admission.status(configuration(config)); }
export function acquireStudioVideoAdmission(config: VideoAdmissionConfig, input: GenerationAdmissionInput): StudioVideoClaim {
  configuration(config); exact(input, "projectId,jobId,proposalDigest,promptId,at", "CLAIM_BINDING"); identity(input);
  if (!hash(input.proposalDigest) || typeof input.at !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(input.at) || !Number.isFinite(Date.parse(input.at)) || new Date(input.at).toISOString() !== input.at) fail("CLAIM_BINDING");
  return admission.acquire(config, input);
}
export function finishStudioVideoAdmission(config: VideoAdmissionConfig, input: GenerationAdmissionFinish, outcome: GenerationAdmissionOutcome) {
  configuration(config); exact(input, "projectId,jobId,promptId,claimHash", "CLAIM_BINDING"); identity(input);
  if (!hash(input.claimHash) || !["COMPLETED", "FAILED", "CANCELLED"].includes(outcome)) fail("CLAIM_BINDING");
  return admission.finish(config, input, outcome);
}
