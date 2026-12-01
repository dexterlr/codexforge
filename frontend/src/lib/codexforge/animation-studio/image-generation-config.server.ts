import "server-only";
import * as boundary from "../../../../scripts/animation-studio-local-image.cjs";
import { IMAGE_ENGINE_ID, IMAGE_MODEL_NAME, IMAGE_MODEL_SHA256, ImageGenerationError } from "./image-generation-contract";

export interface ImageGenerationConfig {
  readonly schemaVersion: 1; readonly enabled: true; readonly origin: string;
  readonly engineId: typeof IMAGE_ENGINE_ID; readonly engineVersion: "0.6.0";
  readonly engineEntrypoint: Readonly<{ path: string; sha256: string }>; readonly engineArgumentsSha256: string;
  readonly modelName: typeof IMAGE_MODEL_NAME; readonly modelSha256: typeof IMAGE_MODEL_SHA256;
  readonly modelPath: string; readonly workRoot: string; readonly policyRoot: string;
  readonly allowedProjectId: string | null; readonly maximumJobs: 4 | 10; readonly requestTimeoutMs: number; readonly identityDigest: string;
}
export type ImageGenerationConfiguration = ImageGenerationConfig;
export function readImageGenerationConfiguration(environment: NodeJS.ProcessEnv = process.env): ImageGenerationConfig {
  const filename = environment.CODEXFORGE_STUDIO_IMAGE_CONFIG_PATH, sha256 = environment.CODEXFORGE_STUDIO_IMAGE_CONFIG_SHA256;
  if (!filename || !sha256) throw new ImageGenerationError("IMAGE_ENGINE_DISABLED", "Local image generation is not enabled in this Studio runtime.");
  try { return boundary.readConfigurationFile(filename, sha256) as ImageGenerationConfig; }
  catch { throw new ImageGenerationError("IMAGE_CONFIGURATION_INVALID", "The pinned local image configuration, model or work directories did not verify."); }
}
export function validateImageGenerationConfiguration(value: ImageGenerationConfig): ImageGenerationConfig {
  try { return boundary.validateConfiguration(value) as ImageGenerationConfig; }
  catch { throw new ImageGenerationError("IMAGE_CONFIGURATION_INVALID", "The local image configuration is outside the reviewed boundary."); }
}
/** No endpoint, filesystem path, control handle or raw configuration escapes to chat. */
export function imageGenerationAvailability(environment: NodeJS.ProcessEnv = process.env): { available: boolean; reason: string; engineId: string | null; modelLabel: string | null; maximumJobs: number } {
  try {
    const config = readImageGenerationConfiguration(environment);
    const capability = (process as unknown as Record<symbol, { configuration: ImageGenerationConfig } | undefined>)[boundary.CAPABILITY];
    if (!capability || capability.configuration.identityDigest !== config.identityDigest) throw new Error("Unavailable exact capability");
    return { available: true, reason: `Configured for one reviewed 512 by 512 image per approved job; ${config.maximumJobs} admitted jobs total. Engine connection is checked on explicit submission, not by this configuration status.`, engineId: config.engineId, modelLabel: "Stable Diffusion 1.5", maximumJobs: config.maximumJobs };
  } catch { return { available: false, reason: "Local image generation is unavailable; no request was made.", engineId: null, modelLabel: null, maximumJobs: 0 }; }
}
