import { hashJarvisChatCanonicalJson as digest } from "../jarvis-chat/jarvis-chat-crypto";
import type { AssetRef, StudioId } from "./domain";

export const VIDEO_ENGINE_ID = "comfyui-0.6.0-core-wan22-ti2v5b-v1" as const;
export const VIDEO_TEMPLATE_ID = "studio-wan22-i2v-v1" as const;
export const VIDEO_WORKFLOW_DIGEST = "a6b5d81177a571729f20b47ff7a5405af755de4c63ca2d8b9e79c89f391aca9b" as const;
export const VIDEO_MAXIMUM_BYTES = 128 * 1024 * 1024;
export const VIDEO_SAVE_NODE = "12";
export const VIDEO_MODELS = [
  { role: "diffusion", name: "wan2.2_ti2v_5B_fp16.safetensors", bytes: 9999658848, sha256: "456f901338bd9eadbded3828b819109a9b68e8a525ca5cf8d0049a69fcfeca1e" },
  { role: "textEncoder", name: "umt5_xxl_fp8_e4m3fn_scaled.safetensors", bytes: 6735906897, sha256: "c3355d30191f1f066b26d93fba017ae9809dce6c627dda5f6a66eaa651204f68" },
  { role: "vae", name: "wan2.2_vae.safetensors", bytes: 1409400960, sha256: "e40321bd36b9709991dae2530eb4ac303dd168276980d3e9bc4b6e2b75fed156" },
] as const;
export const VIDEO_SETTINGS = { width: 512, height: 512, frames: 81, fps: 24, outputCount: 1, audio: false, steps: 20, cfg: 5, denoise: 1, sampler: "uni_pc", scheduler: "simple", modelSamplingShift: 8 } as const;
export interface VideoGenerationProposal {
  projectId: StudioId<"project">; shotId: StudioId<"shot">;
  templateId: typeof VIDEO_TEMPLATE_ID; engineId: typeof VIDEO_ENGINE_ID; engineConfigDigest: string;
  workflowDigest: typeof VIDEO_WORKFLOW_DIGEST; models: typeof VIDEO_MODELS;
  prompt: string; negativePrompt: string; cameraInstruction: string;
  settings: typeof VIDEO_SETTINGS & { seed: number };
  input: AssetRef & { sha256: string };
}
export type VideoGenerationWorkflow = Record<string, { class_type: string; inputs: Record<string, string | number | [string, number]> }>;
export class VideoGenerationError extends Error { constructor(readonly code: string, message: string) { super(message); this.name = "VideoGenerationError"; } }
export function videoGenerationFailure(code: string, message: string): never { throw new VideoGenerationError(code, message); }
function exact(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).sort().join("|") !== keys.sort().join("|")) videoGenerationFailure("VIDEO_PLAN_INVALID", "The video proposal has unsupported fields.");
}
export function validateVideoGenerationPrompt(value: unknown, empty = false): string {
  if (typeof value !== "string" || (!empty && !value.trim()) || value.length > 1024 || /[\u0000-\u001f\u007f<>`]/u.test(value) || /(?:[a-z]:[\\/]|\\\\|(?:https?|file):\/\/|(?:^|\s)\/(?:home|users|mnt|tmp|etc|var)\/)/iu.test(value)) videoGenerationFailure("VIDEO_PROMPT_INVALID", "Use a bounded plain-text motion description without paths, URLs or executable content.");
  return value;
}
export function validateVideoGenerationPromptId(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value)) videoGenerationFailure("VIDEO_JOB_ID_INVALID", "The video operation needs its preassigned identifier.");
  return value;
}
export function validateVideoGenerationProposal(value: unknown): VideoGenerationProposal {
  exact(value, ["projectId", "shotId", "templateId", "engineId", "engineConfigDigest", "workflowDigest", "models", "prompt", "negativePrompt", "cameraInstruction", "settings", "input"]);
  for (const kind of ["project", "shot"] as const) { const id = value[`${kind}Id`]; if (typeof id !== "string" || id.length > 128 || !new RegExp(`^${kind}_[a-z0-9]+(?:_[a-z0-9]+)*$`, "u").test(id)) videoGenerationFailure("VIDEO_SCOPE_INVALID", "Select a saved project and shot."); }
  if (value.templateId !== VIDEO_TEMPLATE_ID || value.engineId !== VIDEO_ENGINE_ID || value.workflowDigest !== VIDEO_WORKFLOW_DIGEST || digest(value.models) !== digest(VIDEO_MODELS) || typeof value.engineConfigDigest !== "string" || !/^[a-f0-9]{64}$/u.test(value.engineConfigDigest)) videoGenerationFailure("VIDEO_ENGINE_BINDING", "The video proposal does not match the reviewed workflow and complete model set.");
  validateVideoGenerationPrompt(value.prompt); validateVideoGenerationPrompt(value.negativePrompt, true); validateVideoGenerationPrompt(value.cameraInstruction);
  exact(value.settings, [...Object.keys(VIDEO_SETTINGS), "seed"]);
  for (const [key, expected] of Object.entries(VIDEO_SETTINGS)) if (value.settings[key] !== expected) videoGenerationFailure("VIDEO_SETTINGS_INVALID", "Only the reviewed silent 512-square, 81-frame, 24 fps workflow is supported.");
  if (!Number.isSafeInteger(value.settings.seed) || (value.settings.seed as number) < 0 || (value.settings.seed as number) > 4294967295) videoGenerationFailure("VIDEO_SETTINGS_INVALID", "Use a uint32 seed.");
  exact(value.input, ["assetId", "version", "sha256"]);
  if (typeof value.input.assetId !== "string" || value.input.assetId.length > 128 || !/^asset_[a-z0-9]+(?:_[a-z0-9]+)*$/u.test(value.input.assetId) || !Number.isSafeInteger(value.input.version) || (value.input.version as number) < 1 || (value.input.version as number) > 100000 || typeof value.input.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(value.input.sha256)) videoGenerationFailure("VIDEO_INPUT_BINDING", "Select one exact saved PNG version and content identity.");
  return JSON.parse(JSON.stringify(value)) as VideoGenerationProposal;
}
export function videoGenerationProposalDigest(value: VideoGenerationProposal): string { return digest(validateVideoGenerationProposal(value)); }
export function videoGenerationInputFilename(id: string): string { return `studio-video-${validateVideoGenerationPromptId(id)}-input.png`; }
export function videoGenerationOutputPrefix(id: string): string { return `studio-video-${validateVideoGenerationPromptId(id)}`; }
/** Only typed prompt data and seed vary; graph classes, files and connections are fixed. */
export function buildVideoGenerationWorkflow(input: VideoGenerationProposal, promptId: string): VideoGenerationWorkflow {
  const p = validateVideoGenerationProposal(input); validateVideoGenerationPromptId(promptId);
  return {
    "1": { class_type: "UNETLoader", inputs: { unet_name: VIDEO_MODELS[0].name, weight_dtype: "default" } },
    "2": { class_type: "CLIPLoader", inputs: { clip_name: VIDEO_MODELS[1].name, type: "wan", device: "default" } },
    "3": { class_type: "VAELoader", inputs: { vae_name: VIDEO_MODELS[2].name } },
    "4": { class_type: "CLIPTextEncode", inputs: { text: `${p.prompt} ${p.cameraInstruction}`, clip: ["2", 0] } },
    "5": { class_type: "CLIPTextEncode", inputs: { text: p.negativePrompt, clip: ["2", 0] } },
    "6": { class_type: "LoadImage", inputs: { image: videoGenerationInputFilename(promptId) } },
    "7": { class_type: "Wan22ImageToVideoLatent", inputs: { vae: ["3", 0], width: 512, height: 512, length: 81, batch_size: 1, start_image: ["6", 0] } },
    "8": { class_type: "ModelSamplingSD3", inputs: { model: ["1", 0], shift: 8 } },
    "9": { class_type: "KSampler", inputs: { model: ["8", 0], positive: ["4", 0], negative: ["5", 0], latent_image: ["7", 0], seed: p.settings.seed, steps: 20, cfg: 5, sampler_name: "uni_pc", scheduler: "simple", denoise: 1 } },
    "10": { class_type: "VAEDecode", inputs: { samples: ["9", 0], vae: ["3", 0] } },
    "11": { class_type: "CreateVideo", inputs: { images: ["10", 0], fps: 24 } },
    "12": { class_type: "SaveVideo", inputs: { video: ["11", 0], filename_prefix: videoGenerationOutputPrefix(promptId), format: "mp4", codec: "h264" } },
  };
}
