import "server-only";
import { imageRecordFail } from "./image-generation-record.server";
import type { ImageGenerationConfig } from "./image-generation-config.server";
import { createStudioGenerationAdmission, type GenerationAdmissionClaim, type GenerationAdmissionInput, type GenerationAdmissionFinish, type GenerationAdmissionOutcome } from "./generation-admission.server";

export type StudioImageClaim = GenerationAdmissionClaim<"studio-image-admission-v1">;
// Preserve all existing image policy, claim, terminal and hash semantics.
const admission = createStudioGenerationAdmission<ImageGenerationConfig, StudioImageClaim["format"]>({
  kind: "image", policyFormat: "studio-image-policy-v1", claimFormat: "studio-image-admission-v1", terminalFormat: "studio-image-terminal-v1", maximumJobs: [4, 10],
  policyIdentity: config => ({ format: "studio-image-policy-v1", origin: config.origin, modelSha256: config.modelSha256, maximumJobs: config.maximumJobs, allowedProjectId: config.allowedProjectId }),
  fail: suffix => imageRecordFail(`IMAGE_${suffix}`),
});
export function studioImageAdmissionStatus(config: ImageGenerationConfig) { return admission.status(config); }
export function acquireStudioImageAdmission(config: ImageGenerationConfig, input: GenerationAdmissionInput): StudioImageClaim { return admission.acquire(config, input); }
export function finishStudioImageAdmission(config: ImageGenerationConfig, input: GenerationAdmissionFinish, outcome: GenerationAdmissionOutcome) { return admission.finish(config, input, outcome); }
