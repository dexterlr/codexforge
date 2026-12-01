import "server-only";
import { createHash } from "node:crypto";
import { qualifyImageGenerationPng } from "./image-generation-engine.server";
import * as boundary from "../../../../scripts/animation-studio-local-video.cjs";
import { hashJarvisChatCanonicalJson as digest } from "../jarvis-chat/jarvis-chat-crypto";
import { VIDEO_MAXIMUM_BYTES, VIDEO_SAVE_NODE, buildVideoGenerationWorkflow, videoGenerationInputFilename, videoGenerationOutputPrefix,
  videoGenerationProposalDigest, validateVideoGenerationPromptId, validateVideoGenerationProposal, videoGenerationFailure, VideoGenerationError, type VideoGenerationProposal } from "./video-generation-contract";
import { validateVideoGenerationConfiguration, type VideoGenerationConfig } from "./video-generation-config.server";

export type VideoGenerationPhase = "pending" | "running" | "succeeded" | "failed" | "not-found";
export type VideoGenerationOutputDescriptor = { filename: string; subfolder: ""; type: "output" };
export type VideoGenerationObservation = { promptId: string; phase: VideoGenerationPhase; output: VideoGenerationOutputDescriptor | null; errorCode: string | null };
export type VideoGenerationOutput = { mime: "video/mp4"; bytes: Buffer; sha256: string; promptId: string; proposalDigest: string; graphDigest: string };
export type VideoEngineWireRequest = { operation: "submit" | "upload" | "queue" | "history" | "delete" | "view" | "health" | "checkpoint" | "textEncoder" | "vae"; promptId: string; body: string | Buffer | null; filename: string | null; signal: AbortSignal | undefined };
export type VideoEngineWireReply = { statusCode: number; body: Buffer; contentType: string; responseBytes: number };
export type VideoEngineRequest = (input: VideoEngineWireRequest) => Promise<VideoEngineWireReply>;
type OwnedVideo = { proposal: VideoGenerationProposal; promptId: string };
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function invalid(message = "The local video engine returned an invalid or unbound response."): never { return videoGenerationFailure("VIDEO_ENGINE_RESPONSE_INVALID", message); }

export function createVideoGenerationEngine(inputConfiguration: VideoGenerationConfig, options: { request?: VideoEngineRequest } = {}) {
  const config = validateVideoGenerationConfiguration(inputConfiguration);
  const capability = (process as unknown as Record<symbol, { configuration: VideoGenerationConfig; request: VideoEngineRequest } | undefined>)[boundary.CAPABILITY];
  const wire: VideoEngineRequest = options.request ?? (capability?.configuration.identityDigest === config.identityDigest ? capability.request : async () => videoGenerationFailure("VIDEO_ENGINE_DISABLED", "The exact local video transport capability is unavailable. No request was made."));
  const localDispatches = new Set<string>();
  function owned(input: OwnedVideo) {
    const proposal = validateVideoGenerationProposal(input.proposal); validateVideoGenerationPromptId(input.promptId);
    if (config.allowedProjectId !== null && proposal.projectId !== config.allowedProjectId || proposal.engineId !== config.engineId || proposal.engineConfigDigest !== config.identityDigest || proposal.workflowDigest !== config.workflowDigest) videoGenerationFailure("VIDEO_ENGINE_BINDING", "The approved video does not match this engine or project policy.");
    return { proposal, promptId: input.promptId, graph: buildVideoGenerationWorkflow(proposal, input.promptId) };
  }
  async function request(operation: VideoEngineWireRequest["operation"], promptId: string, body: string | Buffer | null = null, filename: string | null = null): Promise<VideoEngineWireReply> {
    const args = { operation, promptId, body, filename, signal: undefined }; boundary.validateWireRequest(args);
    let reply: VideoEngineWireReply;
    try { reply = await wire(args); }
    catch (error) { if (error instanceof VideoGenerationError) throw error; videoGenerationFailure("VIDEO_ENGINE_UNCERTAIN", "The local engine request did not complete. The same job must be reconciled; no retry was made."); }
    const maximum = operation === "view" ? VIDEO_MAXIMUM_BYTES : 1048576;
    if (reply.statusCode !== 200 || !Buffer.isBuffer(reply.body) || reply.body.length > maximum || reply.responseBytes !== reply.body.length) invalid();
    return reply;
  }
  async function json(operation: VideoEngineWireRequest["operation"], promptId: string, body: string | Buffer | null = null): Promise<Record<string, unknown>> {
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
    if (!object(system) || system.comfyui_version !== config.engineVersion || !Array.isArray(system.argv) || system.argv.some(arg => typeof arg !== "string") || system.argv.length > 64 || digest(system.argv) !== config.engineArgumentsSha256) videoGenerationFailure("VIDEO_ENGINE_BINDING", "The local engine version or owned launch identity changed.");
    const argv = system.argv as string[];
    const flag = (name: string, value?: string) => argv.filter(arg => arg === name).length === 1 && (value === undefined || argv[argv.indexOf(name) + 1] === value);
    if (argv[0] !== config.engineEntrypoint.path || !flag("--listen", "127.0.0.1") || !flag("--port", new URL(config.origin).port) || !flag("--base-directory", config.workRoot) || !flag("--disable-all-custom-nodes") || !flag("--disable-api-nodes") || !flag("--disable-auto-launch") || !flag("--cuda-device", "1") || argv.includes("--whitelist-custom-nodes") || argv.includes("--enable-manager")) videoGenerationFailure("VIDEO_ENGINE_BINDING", "The endpoint is not the reviewed isolated local engine.");
  }
  function parseHistory(history: Record<string, unknown>, expected: ReturnType<typeof owned>): VideoGenerationObservation | null {
    const id = expected.promptId, record = history[id];
    if (record !== undefined) {
      if (!object(record) || !boundQueueItem(record.prompt, expected) || !object(record.status)) return invalid();
      if (record.status.status_str === "error") return { promptId: id, phase: "failed", output: null, errorCode: "VIDEO_ENGINE_EXECUTION_FAILED" };
      if (record.status.completed !== true || record.status.status_str !== "success" || !object(record.outputs)) return invalid();
      const outputKeys = Object.keys(record.outputs);
      if (outputKeys.length !== 1 || outputKeys[0] !== VIDEO_SAVE_NODE || !object(record.outputs[VIDEO_SAVE_NODE])) return invalid("The engine history does not contain exactly the owned SaveVideo output.");
      const result = record.outputs[VIDEO_SAVE_NODE];
      if (Object.keys(result).sort().join("|") !== "animated|images" || !Array.isArray(result.animated) || result.animated.length !== 1 || result.animated[0] !== true) return invalid();
      if (!Array.isArray(result.images) || result.images.length !== 1 || !object(result.images[0])) return invalid();
      const image = result.images[0];
      if (Object.keys(image).sort().join("|") !== "filename|subfolder|type" || typeof image.filename !== "string" || !new RegExp(`^${videoGenerationOutputPrefix(id)}_[0-9]{5,9}_\\.mp4$`, "u").test(image.filename) || image.subfolder !== "" || image.type !== "output") return invalid("The output filename or folder does not belong to this video job.");
      return { promptId: id, phase: "succeeded", output: { filename: image.filename, subfolder: "", type: "output" }, errorCode: null };
    }
    if (Object.keys(history).length !== 0) return invalid();
    return null;
  }
  async function observe(input: OwnedVideo): Promise<VideoGenerationObservation> {
    const expected = owned(input), id = expected.promptId;
    await verifyEngine(id);
    const result = parseHistory(await json("history", id), expected); if (result) return result;
    const queue = await json("queue", id);
    if (!Array.isArray(queue.queue_running) || !Array.isArray(queue.queue_pending) || queue.queue_running.length + queue.queue_pending.length > 256) return invalid();
    const running = queue.queue_running.filter(item => boundQueueItem(item, expected)), pending = queue.queue_pending.filter(item => boundQueueItem(item, expected));
    if (running.length + pending.length > 1) return invalid("The engine returned duplicate records for one video job.");
    // Close the completion race between the history read and queue read without submission.
    if (!running.length && !pending.length) {
      const again = parseHistory(await json("history", id), expected); if (again) return again;
    }
    return { promptId: id, phase: running.length ? "running" : pending.length ? "pending" : "not-found", output: null, errorCode: null };
  }
  return {
    async submit(input: OwnedVideo & { inputPng: Buffer }): Promise<{ promptId: string; phase: "pending" }> {
      const expected = owned(input), id = expected.promptId;
      if (localDispatches.has(id)) videoGenerationFailure("VIDEO_ALREADY_DISPATCHED", "This instance already attempted that video job. Reconcile it; do not resubmit.");
      // The caller must already have durably consumed the one-use claim and finite allowance.
      localDispatches.add(id);
      const before = await observe(expected);
      if (before.phase !== "not-found") videoGenerationFailure("VIDEO_ALREADY_DISPATCHED", "The engine already knows that video job. No second submission was made.");
      for (const [operation, node, field, model] of [["checkpoint","UNETLoader","unet_name",config.models[0].name],["textEncoder","CLIPLoader","clip_name",config.models[1].name],["vae","VAELoader","vae_name",config.models[2].name]] as const) {
        const checkpoint = await json(operation, id);
        const loader = checkpoint[node];
        if (!object(loader) || !object(loader.input) || !object(loader.input.required) || !Array.isArray(loader.input.required[field]) || !Array.isArray(loader.input.required[field][0]) || !loader.input.required[field][0].includes(model)) videoGenerationFailure("VIDEO_ENGINE_BINDING", "A reviewed model is unavailable in this engine.");
      }
      // This dedicated engine must have no competing workload before the single submission.
      const queue = await json("queue", id);
      if (!Array.isArray(queue.queue_running) || !Array.isArray(queue.queue_pending) || queue.queue_running.length || queue.queue_pending.length) videoGenerationFailure("VIDEO_ENGINE_BUSY", "The dedicated video engine is busy; no submission was made.");
      {
        if (!input.inputPng) videoGenerationFailure("VIDEO_INPUT_BINDING", "The approved source image bytes are unavailable.");
        const image = await qualifyImageGenerationPng(input.inputPng);
        if (image.sha256 !== expected.proposal.input.sha256) videoGenerationFailure("VIDEO_INPUT_BINDING", "The selected image bytes changed after review.");
        const upload = await json("upload", id, image.bytes);
        if (upload.name !== videoGenerationInputFilename(id) || upload.subfolder !== "" || upload.type !== "input" || Object.keys(upload).sort().join("|") !== "name|subfolder|type") invalid("The upload response did not preserve the owned video name.");
      }
      const body = JSON.stringify({ prompt_id: id, client_id: id, prompt: expected.graph });
      const accepted = await json("submit", id, body);
      if (accepted.prompt_id !== id || !object(accepted.node_errors) || Object.keys(accepted.node_errors).length !== 0) videoGenerationFailure("VIDEO_SUBMIT_UNCERTAIN", "The engine acknowledgement did not match the preassigned job. Reconcile that exact job; do not resubmit.");
      return { promptId: id, phase: "pending" };
    },
    observe,
    async cancelPending(input: OwnedVideo): Promise<{ cancelled: boolean; phase: VideoGenerationPhase }> {
      const expected = owned(input), before = await observe(expected);
      if (before.phase !== "pending") return { cancelled: false, phase: before.phase };
      // Only the exact pending ID is deleted. A running job is never globally interrupted.
      // Installed ComfyUI 0.6.0 returns an empty 200, not a JSON envelope.
      const deletion = await request("delete", expected.promptId);
      if (deletion.body.length !== 0) invalid();
      const after = await observe(expected);
      return { cancelled: after.phase === "not-found", phase: after.phase };
    },
    async readOutput(input: OwnedVideo): Promise<VideoGenerationOutput> {
      const expected = owned(input), observation = await observe(expected);
      if (observation.phase !== "succeeded" || !observation.output) videoGenerationFailure("VIDEO_RESULT_NOT_READY", "The engine has no successful, owned video output yet.");
      const reply = await request("view", expected.promptId, null, observation.output.filename);
      if (!/^video\/mp4(?:;|$)/iu.test(reply.contentType)) videoGenerationFailure("VIDEO_OUTPUT_INVALID", "The engine output is not MP4.");
      return { mime: "video/mp4", bytes: reply.body, sha256: sha256(reply.body), promptId: expected.promptId, proposalDigest: videoGenerationProposalDigest(expected.proposal), graphDigest: digest(expected.graph) };
    },
  };
}
