import { hashJarvisChatCanonicalJson as digest } from "../jarvis-chat/jarvis-chat-crypto";
import type { AssetRef, StudioId } from "./domain";

export const IMAGE_ENGINE_ID = "comfyui-0.6.0-core-sd15-v1" as const;
export const IMAGE_MODEL_NAME = "v1-5-pruned-emaonly-fp16.safetensors" as const;
export const IMAGE_MODEL_SHA256 = "e9476a13728cd75d8279f6ec8bad753a66a1957ca375a1464dc63b37db6e3916" as const;
export const IMAGE_TEMPLATES = ["studio-sd15-txt2img-v1", "studio-sd15-img2img-v1"] as const;
export const IMAGE_MAXIMUM_BYTES = 4 * 1024 * 1024;
export const IMAGE_SAVE_NODE = "8";
export interface ImageGenerationProposal {
  projectId: StudioId<"project">; shotId: StudioId<"shot">;
  templateId: typeof IMAGE_TEMPLATES[number]; engineId: typeof IMAGE_ENGINE_ID; engineConfigDigest: string; modelSha256: typeof IMAGE_MODEL_SHA256;
  prompt: string; negativePrompt: string;
  settings: { width: 512; height: 512; outputCount: 1; steps: number; cfg: number; denoise: number; sampler: "euler"; scheduler: "normal"; seed: number };
  input: (AssetRef & { sha256: string }) | null;
}
export type ImageGenerationWorkflow = Record<string, { class_type: string; inputs: Record<string, string | number | [string, number]> }>;
export class ImageGenerationError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "ImageGenerationError"; }
}
export function imageGenerationFailure(code: string, message: string): never { throw new ImageGenerationError(code, message); }
function exact(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).sort().join("|") !== keys.sort().join("|")) imageGenerationFailure("IMAGE_PLAN_INVALID", "The image proposal has unsupported fields.");
}
function validText(value: unknown, empty = false): value is string {
  return typeof value === "string" && (empty || value.trim().length > 0) && value.length <= 2048 && !/[\u0000-\u001f\u007f<>`]/u.test(value) && !/(?:[a-z]:[\\/]|\\\\|(?:https?|file):\/\/|(?:^|\s)\/(?:home|users|mnt|tmp|etc|var)\/)/iu.test(value);
}
export function validateImageGenerationPrompt(value: unknown, empty = false): string {
  if (!validText(value, empty)) imageGenerationFailure("IMAGE_PROMPT_INVALID", "Use a bounded plain-text image description, without paths, URLs or executable content.");
  return value;
}
export function validateImageGenerationPromptId(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value)) imageGenerationFailure("IMAGE_JOB_ID_INVALID", "The image operation has no valid preassigned identifier.");
  return value;
}
export function validateImageGenerationProposal(value: unknown): ImageGenerationProposal {
  exact(value, ["projectId", "shotId", "templateId", "engineId", "engineConfigDigest", "modelSha256", "prompt", "negativePrompt", "settings", "input"]);
  if (typeof value.projectId !== "string" || !/^project_[a-z0-9]+(?:_[a-z0-9]+)*$/u.test(value.projectId) || value.projectId.length > 128 || typeof value.shotId !== "string" || !/^shot_[a-z0-9]+(?:_[a-z0-9]+)*$/u.test(value.shotId) || value.shotId.length > 128) imageGenerationFailure("IMAGE_SCOPE_INVALID", "The image proposal needs a saved project and shot.");
  if (value.engineId !== IMAGE_ENGINE_ID || typeof value.engineConfigDigest !== "string" || !/^[a-f0-9]{64}$/u.test(value.engineConfigDigest) || value.modelSha256 !== IMAGE_MODEL_SHA256 || !IMAGE_TEMPLATES.includes(value.templateId as typeof IMAGE_TEMPLATES[number])) imageGenerationFailure("IMAGE_ENGINE_BINDING", "The image proposal does not match the reviewed installed engine, checkpoint and template.");
  validateImageGenerationPrompt(value.prompt); validateImageGenerationPrompt(value.negativePrompt, true);
  const s = value.settings;
  exact(s, ["width", "height", "outputCount", "steps", "cfg", "denoise", "sampler", "scheduler", "seed"]);
  if (s.width !== 512 || s.height !== 512 || s.outputCount !== 1 || s.sampler !== "euler" || s.scheduler !== "normal" || !Number.isSafeInteger(s.steps) || (s.steps as number) < 1 || (s.steps as number) > 30 || typeof s.cfg !== "number" || !Number.isFinite(s.cfg) || s.cfg < 1 || s.cfg > 15 || !Number.isSafeInteger(s.seed) || (s.seed as number) < 0 || (s.seed as number) > 4294967295 || typeof s.denoise !== "number" || !Number.isFinite(s.denoise)) imageGenerationFailure("IMAGE_SETTINGS_INVALID", "Only one bounded 512 by 512 image with reviewed sampling settings is supported.");
  if (value.templateId === IMAGE_TEMPLATES[0]) {
    if (value.input !== null || s.denoise !== 1) imageGenerationFailure("IMAGE_INPUT_BINDING", "Text-to-image cannot select an input image.");
  } else {
    exact(value.input, ["assetId", "version", "sha256"]);
    if (typeof value.input.assetId !== "string" || !/^asset_[a-z0-9]+(?:_[a-z0-9]+)*$/u.test(value.input.assetId) || value.input.assetId.length > 128 || !Number.isSafeInteger(value.input.version) || (value.input.version as number) < 1 || (value.input.version as number) > 100000 || typeof value.input.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(value.input.sha256) || s.denoise < 0.05 || s.denoise > 0.95) imageGenerationFailure("IMAGE_INPUT_BINDING", "Revision requires one exact saved image version and hash with bounded denoising.");
  }
  return JSON.parse(JSON.stringify(value)) as ImageGenerationProposal;
}
export function imageGenerationProposalDigest(value: ImageGenerationProposal): string { return digest(validateImageGenerationProposal(value)); }
export function imageGenerationInputFilename(promptId: string): string { return `studio-image-${validateImageGenerationPromptId(promptId)}-input.png`; }
export function imageGenerationOutputPrefix(promptId: string): string { return `studio-image-${validateImageGenerationPromptId(promptId)}`; }
/** The model supplies data, never graph classes, connections, tools or filenames. */
export function buildImageGenerationWorkflow(input: ImageGenerationProposal, promptId: string): ImageGenerationWorkflow {
  const p = validateImageGenerationProposal(input), s = p.settings; validateImageGenerationPromptId(promptId);
  const workflow: ImageGenerationWorkflow = {
    "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: IMAGE_MODEL_NAME } },
    "2": { class_type: "CLIPTextEncode", inputs: { text: p.prompt, clip: ["1", 1] } },
    "3": { class_type: "CLIPTextEncode", inputs: { text: p.negativePrompt, clip: ["1", 1] } },
    "4": p.input ? { class_type: "VAEEncode", inputs: { pixels: ["9", 0], vae: ["1", 2] } } : { class_type: "EmptyLatentImage", inputs: { width: 512, height: 512, batch_size: 1 } },
    "5": { class_type: "KSampler", inputs: { model: ["1", 0], seed: s.seed, steps: s.steps, cfg: s.cfg, sampler_name: "euler", scheduler: "normal", positive: ["2", 0], negative: ["3", 0], latent_image: ["4", 0], denoise: s.denoise } },
    "7": { class_type: "VAEDecode", inputs: { samples: ["5", 0], vae: ["1", 2] } },
    "8": { class_type: "SaveImage", inputs: { images: ["7", 0], filename_prefix: imageGenerationOutputPrefix(promptId) } },
  };
  if (p.input) workflow["9"] = { class_type: "LoadImage", inputs: { image: imageGenerationInputFilename(promptId) } };
  return workflow;
}
