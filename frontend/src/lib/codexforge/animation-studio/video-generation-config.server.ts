import "server-only";
import * as boundary from "../../../../scripts/animation-studio-local-video.cjs";
import { VIDEO_ENGINE_ID, VIDEO_WORKFLOW_DIGEST, VIDEO_MODELS, VideoGenerationError } from "./video-generation-contract";
export interface VideoGenerationConfig {
  readonly schemaVersion: 1; readonly enabled: true; readonly origin: string;
  readonly engineId: typeof VIDEO_ENGINE_ID; readonly engineVersion: "0.6.0";
  readonly engineEntrypoint: Readonly<{ path: string; sha256: string }>; readonly engineArgumentsSha256: string;
  readonly workflowDigest: typeof VIDEO_WORKFLOW_DIGEST;
  readonly models: ReadonlyArray<typeof VIDEO_MODELS[number] & { readonly path: string }>;
  readonly workRoot: string; readonly policyRoot: string; readonly allowedProjectId: string | null;
  readonly maximumJobs: 4 | 5; readonly requestTimeoutMs: number; readonly identityDigest: string;
}
export function readVideoGenerationConfiguration(environment: NodeJS.ProcessEnv = process.env): VideoGenerationConfig {
  const file = environment.CODEXFORGE_STUDIO_VIDEO_CONFIG_PATH, hash = environment.CODEXFORGE_STUDIO_VIDEO_CONFIG_SHA256;
  if (!file || !hash) throw new VideoGenerationError("VIDEO_ENGINE_DISABLED", "Local video generation is not enabled in this Studio runtime.");
  try { return boundary.readConfigurationFile(file, hash) as VideoGenerationConfig; }
  catch { throw new VideoGenerationError("VIDEO_CONFIGURATION_INVALID", "The pinned local video configuration, complete model set or work directories did not verify."); }
}
export function validateVideoGenerationConfiguration(value: VideoGenerationConfig): VideoGenerationConfig {
  try { return boundary.validateConfiguration(value) as VideoGenerationConfig; }
  catch { throw new VideoGenerationError("VIDEO_CONFIGURATION_INVALID", "The video configuration is outside the reviewed boundary."); }
}
export function videoGenerationAvailability(environment: NodeJS.ProcessEnv = process.env): { available: boolean; reason: string; engineId: string | null; modelLabel: string | null; maximumJobs: number } {
  try {
    const config = readVideoGenerationConfiguration(environment);
    const capability = (process as unknown as Record<symbol, { configuration: VideoGenerationConfig } | undefined>)[boundary.CAPABILITY];
    if (capability?.configuration.identityDigest !== config.identityDigest) throw new Error("Unavailable exact capability");
    return { available: true, reason: `One reviewed silent 512-square clip per explicit approval; ${config.maximumJobs} admitted jobs total. Motion and subject preservation need review. Engine connectivity is checked on submission, not by this configuration status.`, engineId: config.engineId, modelLabel: "Wan 2.2 TI2V-5B", maximumJobs: config.maximumJobs };
  } catch { return { available: false, reason: "Local video generation is unavailable; no request was made.", engineId: null, modelLabel: null, maximumJobs: 0 }; }
}
