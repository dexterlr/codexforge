import "server-only";
import { createHash } from "node:crypto";
import sharp from "sharp";
import * as boundary from "../../../../scripts/animation-studio-local-image.cjs";
import { hashJarvisChatCanonicalJson as digest } from "../jarvis-chat/jarvis-chat-crypto";
import { IMAGE_MAXIMUM_BYTES, IMAGE_SAVE_NODE, buildImageGenerationWorkflow, imageGenerationInputFilename, imageGenerationOutputPrefix,
  imageGenerationProposalDigest, validateImageGenerationPromptId, validateImageGenerationProposal, imageGenerationFailure, ImageGenerationError, type ImageGenerationProposal } from "./image-generation-contract";
import { validateImageGenerationConfiguration, type ImageGenerationConfig } from "./image-generation-config.server";

export type ImageGenerationPhase = "pending" | "running" | "succeeded" | "failed" | "not-found";
export type ImageGenerationOutputDescriptor = { filename: string; subfolder: ""; type: "output" };
export type ImageGenerationObservation = { promptId: string; phase: ImageGenerationPhase; output: ImageGenerationOutputDescriptor | null; errorCode: string | null };
export type ImageGenerationOutput = { mime: "image/png"; bytes: Buffer; sha256: string; width: 512; height: 512; promptId: string; proposalDigest: string };
export type ImageEngineWireRequest = { operation: "submit" | "upload" | "queue" | "history" | "delete" | "view" | "health" | "checkpoint"; promptId: string; body: string | Buffer | null; filename: string | null; signal: AbortSignal | undefined };
export type ImageEngineWireReply = { statusCode: number; body: Buffer; contentType: string; responseBytes: number };
export type ImageEngineRequest = (input: ImageEngineWireRequest) => Promise<ImageEngineWireReply>;
type OwnedImage = { proposal: ImageGenerationProposal; promptId: string };
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function invalid(message = "The local image engine returned an invalid or unbound response."): never { return imageGenerationFailure("IMAGE_ENGINE_RESPONSE_INVALID", message); }

/** Full bounded decode, not signature-only acceptance; rejects animation/truncation and wrong dimensions. */
export async function qualifyImageGenerationPng(input: Buffer): Promise<{ bytes: Buffer; sha256: string; width: 512; height: 512; mime: "image/png" }> {
  if (!Buffer.isBuffer(input) || input.length < 33 || input.length > IMAGE_MAXIMUM_BYTES || input.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") imageGenerationFailure("IMAGE_OUTPUT_INVALID", "The image is not a bounded PNG.");
  // Walk the container before libvips: no animation, appended payload or broken framing.
  let offset = 8, ended = false, first = true;
  while (offset < input.length) {
    if (offset + 12 > input.length) imageGenerationFailure("IMAGE_OUTPUT_INVALID", "The PNG is truncated.");
    const length = input.readUInt32BE(offset), type = input.toString("ascii", offset + 4, offset + 8);
    if (length > IMAGE_MAXIMUM_BYTES || offset + 12 + length > input.length || !/^[A-Za-z]{4}$/u.test(type) || (first && (type !== "IHDR" || length !== 13)) || type === "acTL" || type === "fcTL" || type === "fdAT") imageGenerationFailure("IMAGE_OUTPUT_INVALID", "The PNG container is unsupported.");
    if (first && (input.readUInt32BE(16) !== 512 || input.readUInt32BE(20) !== 512)) imageGenerationFailure("IMAGE_OUTPUT_DIMENSIONS", "Only one 512 by 512 image is admitted.");
    first = false; offset += length + 12;
    if (type === "IEND") { if (length !== 0 || offset !== input.length) imageGenerationFailure("IMAGE_OUTPUT_INVALID", "The PNG has appended or invalid content."); ended = true; break; }
  }
  if (!ended) imageGenerationFailure("IMAGE_OUTPUT_INVALID", "The PNG has no complete image end.");
  try {
    const image = sharp(input, { limitInputPixels: 512 * 512, failOn: "warning", sequentialRead: true });
    const metadata = await image.metadata();
    if (metadata.format !== "png" || metadata.width !== 512 || metadata.height !== 512 || (metadata.pages ?? 1) !== 1) imageGenerationFailure("IMAGE_OUTPUT_DIMENSIONS", "Only one decoded 512 by 512 image is admitted.");
    const decoded = await image.removeAlpha().raw().toBuffer({ resolveWithObject: true });
    if (decoded.info.width !== 512 || decoded.info.height !== 512 || decoded.info.channels !== 3 || decoded.data.length !== 512 * 512 * 3) imageGenerationFailure("IMAGE_OUTPUT_INVALID", "The PNG did not fully decode.");
  } catch (error) { if (error instanceof ImageGenerationError) throw error; imageGenerationFailure("IMAGE_OUTPUT_INVALID", "The PNG did not fully decode."); }
  return { bytes: Buffer.from(input), sha256: sha256(input), width: 512, height: 512, mime: "image/png" };
}

export function createImageGenerationEngine(inputConfiguration: ImageGenerationConfig, options: { request?: ImageEngineRequest } = {}) {
  const config = validateImageGenerationConfiguration(inputConfiguration);
  const capability = (process as unknown as Record<symbol, { configuration: ImageGenerationConfig; request: ImageEngineRequest } | undefined>)[boundary.CAPABILITY];
  const wire: ImageEngineRequest = options.request ?? (capability?.configuration.identityDigest === config.identityDigest ? capability.request : async () => imageGenerationFailure("IMAGE_ENGINE_DISABLED", "The exact local image transport capability is unavailable. No request was made."));
  const localDispatches = new Set<string>();
  function owned(input: OwnedImage) {
    const proposal = validateImageGenerationProposal(input.proposal); validateImageGenerationPromptId(input.promptId);
    if (config.allowedProjectId !== null && proposal.projectId !== config.allowedProjectId || proposal.engineId !== config.engineId || proposal.engineConfigDigest !== config.identityDigest || proposal.modelSha256 !== config.modelSha256) imageGenerationFailure("IMAGE_ENGINE_BINDING", "The approved image does not match this engine or project policy.");
    return { proposal, promptId: input.promptId, graph: buildImageGenerationWorkflow(proposal, input.promptId) };
  }
  async function request(operation: ImageEngineWireRequest["operation"], promptId: string, body: string | Buffer | null = null, filename: string | null = null): Promise<ImageEngineWireReply> {
    const args = { operation, promptId, body, filename, signal: undefined }; boundary.validateWireRequest(args);
    let reply: ImageEngineWireReply;
    try { reply = await wire(args); }
    catch (error) { if (error instanceof ImageGenerationError) throw error; imageGenerationFailure("IMAGE_ENGINE_UNCERTAIN", "The local engine request did not complete. The same job must be reconciled; no retry was made."); }
    const maximum = operation === "view" ? IMAGE_MAXIMUM_BYTES : 262144;
    if (reply.statusCode !== 200 || !Buffer.isBuffer(reply.body) || reply.body.length > maximum || reply.responseBytes !== reply.body.length) invalid();
    return reply;
  }
  async function json(operation: ImageEngineWireRequest["operation"], promptId: string, body: string | Buffer | null = null): Promise<Record<string, unknown>> {
    const reply = await request(operation, promptId, body); if (!/^application\/json(?:;|$)/iu.test(reply.contentType)) invalid();
    try { const value: unknown = JSON.parse(reply.body.toString("utf8")); if (!object(value)) return invalid(); return value; } catch { return invalid(); }
  }
  function boundQueueItem(value: unknown, expected: ReturnType<typeof owned>): boolean {
    if (!Array.isArray(value) || value[1] !== expected.promptId) return false;
    if (value.length < 3 || !object(value[2]) || digest(value[2]) !== digest(expected.graph)) invalid("The engine job identifier is associated with a different workflow.");
    return true;
  }
  async function verifyEngine(id: string) {
    const health = await json("health", id), system = health.system;
    if (!object(system) || system.comfyui_version !== config.engineVersion || !Array.isArray(system.argv) || system.argv.some(arg => typeof arg !== "string") || system.argv.length > 64 || digest(system.argv) !== config.engineArgumentsSha256) imageGenerationFailure("IMAGE_ENGINE_BINDING", "The local engine version or owned launch identity changed.");
    const argv = system.argv as string[];
    const flag = (name: string, value?: string) => argv.filter(arg => arg === name).length === 1 && (value === undefined || argv[argv.indexOf(name) + 1] === value);
    if (argv[0] !== config.engineEntrypoint.path || !flag("--listen", "127.0.0.1") || !flag("--port", new URL(config.origin).port) || !flag("--base-directory", config.workRoot) || !flag("--disable-all-custom-nodes") || !flag("--disable-api-nodes") || !flag("--disable-auto-launch") || argv.includes("--whitelist-custom-nodes") || argv.includes("--enable-manager")) imageGenerationFailure("IMAGE_ENGINE_BINDING", "The endpoint is not the reviewed isolated local engine.");
  }
  function parseHistory(history: Record<string, unknown>, expected: ReturnType<typeof owned>): ImageGenerationObservation | null {
    const id = expected.promptId, record = history[id];
    if (record !== undefined) {
      if (!object(record) || !boundQueueItem(record.prompt, expected) || !object(record.status)) return invalid();
      if (record.status.status_str === "error") return { promptId: id, phase: "failed", output: null, errorCode: "IMAGE_ENGINE_EXECUTION_FAILED" };
      if (record.status.completed !== true || record.status.status_str !== "success" || !object(record.outputs)) return invalid();
      const outputKeys = Object.keys(record.outputs);
      if (outputKeys.length !== 1 || outputKeys[0] !== IMAGE_SAVE_NODE || !object(record.outputs[IMAGE_SAVE_NODE])) return invalid("The engine history does not contain exactly the owned SaveImage output.");
      const result = record.outputs[IMAGE_SAVE_NODE];
      if (!Array.isArray(result.images) || result.images.length !== 1 || !object(result.images[0])) return invalid();
      const image = result.images[0];
      if (Object.keys(image).sort().join("|") !== "filename|subfolder|type" || typeof image.filename !== "string" || !new RegExp(`^${imageGenerationOutputPrefix(id)}_[0-9]{5,9}_\\.png$`, "u").test(image.filename) || image.subfolder !== "" || image.type !== "output") return invalid("The output filename or folder does not belong to this image job.");
      return { promptId: id, phase: "succeeded", output: { filename: image.filename, subfolder: "", type: "output" }, errorCode: null };
    }
    if (Object.keys(history).length !== 0) return invalid();
    return null;
  }
  async function observe(input: OwnedImage): Promise<ImageGenerationObservation> {
    const expected = owned(input), id = expected.promptId;
    await verifyEngine(id);
    const result = parseHistory(await json("history", id), expected); if (result) return result;
    const queue = await json("queue", id);
    if (!Array.isArray(queue.queue_running) || !Array.isArray(queue.queue_pending) || queue.queue_running.length + queue.queue_pending.length > 256) return invalid();
    const running = queue.queue_running.filter(item => boundQueueItem(item, expected)), pending = queue.queue_pending.filter(item => boundQueueItem(item, expected));
    if (running.length + pending.length > 1) return invalid("The engine returned duplicate records for one image job.");
    // Close the completion race between the history read and queue read without submission.
    if (!running.length && !pending.length) {
      const again = parseHistory(await json("history", id), expected); if (again) return again;
    }
    return { promptId: id, phase: running.length ? "running" : pending.length ? "pending" : "not-found", output: null, errorCode: null };
  }
  return {
    async submit(input: OwnedImage & { inputPng?: Buffer }): Promise<{ promptId: string; phase: "pending" }> {
      const expected = owned(input), id = expected.promptId;
      if (localDispatches.has(id)) imageGenerationFailure("IMAGE_ALREADY_DISPATCHED", "This instance already attempted that image job. Reconcile it; do not resubmit.");
      // The caller must already have durably consumed the one-use claim and finite allowance.
      localDispatches.add(id);
      const before = await observe(expected);
      if (before.phase !== "not-found") imageGenerationFailure("IMAGE_ALREADY_DISPATCHED", "The engine already knows that image job. No second submission was made.");
      const checkpoint = await json("checkpoint", id), loader = checkpoint.CheckpointLoaderSimple;
      if (!object(loader) || !object(loader.input) || !object(loader.input.required) || !Array.isArray(loader.input.required.ckpt_name) || !Array.isArray(loader.input.required.ckpt_name[0]) || !loader.input.required.ckpt_name[0].includes(config.modelName)) imageGenerationFailure("IMAGE_ENGINE_BINDING", "The reviewed checkpoint is unavailable in this engine.");
      if (expected.proposal.input) {
        if (!input.inputPng) imageGenerationFailure("IMAGE_INPUT_BINDING", "The approved source image bytes are unavailable.");
        const image = await qualifyImageGenerationPng(input.inputPng);
        if (image.sha256 !== expected.proposal.input.sha256) imageGenerationFailure("IMAGE_INPUT_BINDING", "The selected image bytes changed after review.");
        const upload = await json("upload", id, image.bytes);
        if (upload.name !== imageGenerationInputFilename(id) || upload.subfolder !== "" || upload.type !== "input" || Object.keys(upload).sort().join("|") !== "name|subfolder|type") invalid("The upload response did not preserve the owned image name.");
      } else if (input.inputPng !== undefined) imageGenerationFailure("IMAGE_INPUT_BINDING", "Text-to-image cannot upload a source image.");
      const body = JSON.stringify({ prompt_id: id, client_id: id, prompt: expected.graph });
      const accepted = await json("submit", id, body);
      if (accepted.prompt_id !== id || !object(accepted.node_errors) || Object.keys(accepted.node_errors).length !== 0) imageGenerationFailure("IMAGE_SUBMIT_UNCERTAIN", "The engine acknowledgement did not match the preassigned job. Reconcile that exact job; do not resubmit.");
      return { promptId: id, phase: "pending" };
    },
    observe,
    async cancelPending(input: OwnedImage): Promise<{ cancelled: boolean; phase: ImageGenerationPhase }> {
      const expected = owned(input), before = await observe(expected);
      if (before.phase !== "pending") return { cancelled: false, phase: before.phase };
      // Only the exact pending ID is deleted. A running job is never globally interrupted.
      // Installed ComfyUI 0.6.0 returns an empty 200, not a JSON envelope.
      const deletion = await request("delete", expected.promptId);
      if (deletion.body.length !== 0) invalid();
      const after = await observe(expected);
      return { cancelled: after.phase === "not-found", phase: after.phase };
    },
    async readOutput(input: OwnedImage): Promise<ImageGenerationOutput> {
      const expected = owned(input), observation = await observe(expected);
      if (observation.phase !== "succeeded" || !observation.output) imageGenerationFailure("IMAGE_RESULT_NOT_READY", "The engine has no successful, owned image output yet.");
      const reply = await request("view", expected.promptId, null, observation.output.filename);
      if (!/^image\/png(?:;|$)/iu.test(reply.contentType)) imageGenerationFailure("IMAGE_OUTPUT_INVALID", "The engine output is not PNG.");
      return { ...await qualifyImageGenerationPng(reply.body), promptId: expected.promptId, proposalDigest: imageGenerationProposalDigest(expected.proposal) };
    },
  };
}
