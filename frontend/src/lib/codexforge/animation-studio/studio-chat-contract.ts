import type { StudioId } from "./domain";
import type { ScenePlanProposal, ScenePlanChoice, ScenePlanResponse, ScenePlanEditorActor } from "./scene-plan-contract";
import { assertStudioId } from "./workspace";
import type { StudioChatEditProposal, StudioChatEditReceipt } from "./studio-chat-edit-contract";
export { validateStudioChatEditProposal, validateStudioChatEditReceipt } from "./studio-chat-edit-contract";
export type { StudioChatEditProposal, StudioChatEditReceipt } from "./studio-chat-edit-contract";

export const STUDIO_CHAT_LIMITS = { turns: 32, commands: 128, recordBytes: 262144, revisions: 256, text: 2048 } as const;
/** Only explicit draft-edit/create markers select the larger envelope. Other commands
 * retain the original 16KiB reader cap. Source response content stays <=64KiB. */
export const STUDIO_CHAT_EDIT_HEADER = "X-CodexForge-Studio-Chat-Action";
export const STUDIO_CHAT_EDIT_BODY_BYTES = 65_536 + 4_096;
export type StudioChatSelection = {
  compositionId: string | null; layerId: string | null;
  material: { assetId: string; version: number; expectedProjectRevision: number; inspectionDigest: string; targetId: string } | null;
  /** Omission preserves the exact identity of pre-image stored selections. */
  image?: StudioChatImageReference | null;
  /** Exact saved editorial head; omitted by historical pre-edit conversations. */
  editorial?: { expectedRevision: number; expectedCompositionRevision: number };
};
export type StudioChatImageReference = { assetId: string; version: number; contentHash: string };
export type StudioChatSavedImage = StudioChatImageReference & { label: string; width: number; height: number };
export type StudioChatVideoSettings = { prompt: string; cameraInstruction: string; seed: number };
export type StudioChatVideoAvailability = { available: boolean; reason: string | null; maximumJobs: number | null; used: number | null; remaining: number | null; busy: boolean };
export type StudioChatVideoProposal = {
  proposalId: string; proposalDigest: string; settings: StudioChatVideoSettings; negativePrompt: string;
  templateId: string; engineId: string; engineConfigDigest: string; workflowDigest: string;
  models: { role: string; name: string; sha256: string }[];
  inputImage: StudioChatImageReference; inputLabel: string; projectId: string; shotId: string;
  width: 512; height: 512; frames: 81; fps: 24; steps: 20; cfg: 5; outputCount: 1; audio: false;
  allowance: { used: number; remaining: number; maximum: 4 | 5 };
};
export type StudioChatVideoOperation = {
  jobId: string; proposalId: string; proposalDigest: string;
  state: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "INTERRUPTED" | "CANCELLED";
  engineJobId: string | null; error: string | null; inputImage: StudioChatImageReference; workflowArtifactHash: string | null;
  output: (StudioChatSavedImage & { frames: 84; fps: 25; audio: false; duration: { numerator: 84; denominator: 25 }; takeId: string | null; native: StudioChatImageReference }) | null;
};
export type StudioChatImageSettings = { operation: "text-to-image" | "image-to-image"; prompt: string; negativePrompt: string; width: number; height: number; seed: number; steps: number; cfg: number; denoise: number };
export type StudioChatImageProposal = {
  proposalId: string; proposalDigest: string; settings: StudioChatImageSettings;
  templateId: string; engineId: string; engineConfigDigest: string; modelId: string; modelHash: string;
  inputImage: StudioChatImageReference | null; outputCount: 1; projectId: string;
};
export type StudioChatImageOperation = {
  jobId: string; proposalId: string; proposalDigest: string; state: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "INTERRUPTED" | "CANCELLED";
  engineJobId: string | null; error: string | null;
  output: (StudioChatImageReference & { label: string; width: number; height: number; takeId: string | null }) | null;
  inputImage: StudioChatImageReference | null; workflowArtifactHash: string | null;
};
export type StudioChatOperation = {
  jobId: string; proposalDigest: string; state: string; materialName: string; before: string; after: string;
  source: { assetId: string; version: number }; output: { assetId: string; version: number } | null;
  reopened: boolean; onlyIntendedChange: boolean;
};
export type StudioChatProposal = {
  proposalId: string; proposalDigest: string; source: { assetId: string; version: number; sha256: string; label: string };
  material: { targetId: string; name: string }; currentColourSrgb: string; colourSrgb: string; explanation: string;
};
export type StudioChatTurn = {
  turnId: string; userText: string; assistantText: string;
  kind: "reply" | "clarification" | "unsupported" | "proposal" | "image-proposal" | "video-proposal" | "edit-proposal" | "scene-proposal" | "explanation";
  state: "pending" | "answered" | "ready" | "approved" | "rejected" | "stale" | "prepared" | "applying" | "completed" | "failed" | "interrupted" | "cancelled";
  createdAt: string; selectionDigest: string; proposal: StudioChatProposal | null; operation: StudioChatOperation | null; error: string | null;
  imageProposal?: StudioChatImageProposal | null; imageOperation?: StudioChatImageOperation | null;
  videoProposal?: StudioChatVideoProposal | null; videoOperation?: StudioChatVideoOperation | null;
  editProposal?: StudioChatEditProposal | null; editOperation?: StudioChatEditReceipt | null;
  sceneProposal?: ScenePlanProposal | null;
  sceneChoices?: ScenePlanChoice[];
  sceneApproval?: { at: string; revision: number; proposalDigest: string };
};
export type StudioChatCapability = { id: string; label: string; status: "implemented" | "not-connected"; operations: readonly string[]; limitation: string };
/** Availability is not implied by registration. Native availability is observed separately. */
export const STUDIO_CHAT_CAPABILITIES: readonly StudioChatCapability[] = [
  { id: "studio", label: "Studio editing and export", status: "implemented", operations: ["Reviewed selected title text", "Reviewed selected audio gain", "Reviewed exact layer move", "Undo / Redo", "Qualified local export"], limitation: "Chat changes one selected saved layer property only after explicit review and approval. The existing editor owns history; export is separate. Saved edits do not change historical MP4s or replace Takes." },
  { id: "blender", label: "Blender", status: "implemented", operations: ["Inspect eligible material", "Propose base colour", "Explicitly approve native edit", "Verify and save native version"], limitation: "Requires a configured local adapter and an eligible registered source. No arbitrary geometry, animation or code." },
  ...[ ["image-create", "Image creation"], ["image-edit", "Image editing"], ["video-generation", "Video generation"], ["photoshop", "Photoshop"], ["after-effects", "After Effects"], ["premiere", "Premiere"], ["unreal", "Unreal Engine"] ].map(([id, label]) => ({ id, label, status: "not-connected" as const, operations: [], limitation: "Brief and planning only; no execution adapter is connected to this conversation." })),
];
export function studioChatCapabilities(imageEnabled: boolean, videoEnabled = false): readonly StudioChatCapability[] {
  return STUDIO_CHAT_CAPABILITIES.map(capability => videoEnabled && capability.id === "video-generation" ? { ...capability, label: "Local image-to-video", status: "implemented" as const, operations: ["Select a saved PNG", "Review and approve one short silent clip", "Explicitly use its validated Take"], limitation: "Fixed local workflow, not guaranteed motion or subject preservation. Original output retained; a separately validated 25 fps derivative supports the existing editor. No automatic placement, retry or cloud fallback." } : imageEnabled && ["image-create", "image-edit"].includes(capability.id) ? { ...capability, label: capability.id === "image-create" ? "Local image creation" : "Reference-based GENERATIVE VARIATION", status: "implemented" as const, operations: capability.id === "image-create" ? ["Review exact single-image plan", "Explicitly approve local generation", "Save canonical image asset"] : ["Select a saved project image", "Review exact variation plan", "Retain original and linked derivative"], limitation: "Configured local workflow, not an engine-online check; connection is checked on explicit submission. Each image needs approval. A saved PNG proves technical completion, not creative success. Reference-based generative variation does not guarantee precise recolouring or unchanged unrelated pixels. Flat images and retained generation sources, not recovered layers. No cloud generation or automatic retry." } : capability);
}
export type StudioChatAiStatus = {
  configured: boolean; available: boolean; model: string | null; modelDigest?: string | null; reason: string | null;
  policy: { state: "unconfigured" | "ready" | "busy" | "exhausted" | "recovery-required" | "unavailable"; maximum: number | null; used: number | null; remaining: number | null; reason: string | null };
};
export type StudioChatSceneSelection = { layoutVersion: number; headingRecordId: string };
export type StudioChatSceneCatalogue = { scenes: (StudioChatSceneSelection & { label: string })[]; unassigned: { id: string; text: string }[]; reason: string | null };
export type StudioChatView = { projectId: string; shotId: string; projectName: string; revision: number; turns: StudioChatTurn[]; capabilities: readonly StudioChatCapability[]; materialAi: StudioChatAiStatus; savedImages?: StudioChatSavedImage[]; videoAvailability?: StudioChatVideoAvailability; scenePlanning?: StudioChatSceneCatalogue & { ai: StudioChatAiStatus; treatmentAi?: StudioChatAiStatus }; sceneEditing?: { available: boolean; baselineAvailable?: boolean; reason: string | null; actor: ScenePlanEditorActor | null } };
type Common = { projectId: StudioId<"project">; shotId: StudioId<"shot">; expectedRevision: number; requestedAt: string; selection: StudioChatSelection };
export type StudioChatAction = (Common & { action: "message"; text: string }) | (Common & { action: "plan-scene"; text: string; scene: StudioChatSceneSelection; previousTurnId: string | null }) | (Common & { action: "create-scene-draft"; scene: StudioChatSceneSelection; bindingDigest: string; response: ScenePlanResponse; reason: string }) | (Common & { action: "create-scene-baseline"; scene: StudioChatSceneSelection; bindingDigest: string }) | (Common & { action: "generate-scene-treatment"; turnId: string; parentProposalDigest: string }) | (Common & { action: "edit-scene"; turnId: string; parentProposalDigest: string; response: ScenePlanResponse; reason: string }) | (Common & { action: "save-scene-choice"; turnId: string; suggestionIndex: number; approved: true }) | (Common & { action: "reject" | "use-image" | "cancel-image" | "use-video"; turnId: string }) | (Common & { action: "prepare" | "apply" | "apply-edit" | "generate" | "generate-video" | "approve-scene"; turnId: string; approved: true });
export class StudioChatError extends Error { constructor(readonly code: string, message: string) { super(message); this.name = "StudioChatError"; } }
const invalid = (): never => { throw new StudioChatError("CHAT_INVALID_REQUEST", "Use the selected project's conversation and exact reviewed controls. No paths, scripts or model-supplied authority are accepted."); };
function object(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : invalid(); }
function exact(value: Record<string, unknown>, fields: string) { if (Object.keys(value).sort().join() !== fields.split(",").sort().join()) invalid(); }
export function validateStudioChatSelection(value: unknown): StudioChatSelection {
  const v = object(value); exact(v, "compositionId,layerId,material" + (Object.hasOwn(v, "image") ? ",image" : "") + (Object.hasOwn(v, "editorial") ? ",editorial" : ""));
  if (v.compositionId !== null && (typeof v.compositionId !== "string" || !/^composition_[a-z0-9_]{1,116}$/u.test(v.compositionId))) invalid();
  if (v.layerId !== null && (v.compositionId === null || typeof v.layerId !== "string" || !/^layer_[a-zA-Z0-9_-]{1,122}$/u.test(v.layerId))) invalid();
  if (v.material !== null) {
    const m = object(v.material); exact(m, "assetId,version,expectedProjectRevision,inspectionDigest,targetId");
    try { assertStudioId(m.assetId, "asset"); } catch { invalid(); }
    for (const key of ["version", "expectedProjectRevision"]) if (!Number.isSafeInteger(m[key]) || Number(m[key]) < 1 || Number(m[key]) > 1_000_000) invalid();
    for (const key of ["inspectionDigest", "targetId"]) if (typeof m[key] !== "string" || !/^[a-f0-9]{64}$/u.test(m[key])) invalid();
  }
  if (v.image !== undefined && v.image !== null) validateStudioChatImageReference(v.image);
  if (Object.hasOwn(v, "editorial")) {
    const e = object(v.editorial); exact(e, "expectedRevision,expectedCompositionRevision");
    if (v.compositionId === null || Object.values(e).some(n => !Number.isSafeInteger(n) || Number(n) < 1 || Number(n) > 1_000_000)) invalid();
  }
  return v as unknown as StudioChatSelection;
}
export function validateStudioChatImageReference(value: unknown): StudioChatImageReference {
  const v = object(value); exact(v, "assetId,version,contentHash");
  try { assertStudioId(v.assetId, "asset"); } catch { invalid(); }
  if (!Number.isSafeInteger(v.version) || Number(v.version) < 1 || Number(v.version) > 1_000_000 || typeof v.contentHash !== "string" || !/^[a-f0-9]{64}$/u.test(v.contentHash)) invalid();
  return v as unknown as StudioChatImageReference;
}
export function validateStudioChatImageProposal(value: unknown): StudioChatImageProposal {
  const p = object(value); exact(p, "proposalId,proposalDigest,settings,templateId,engineId,engineConfigDigest,modelId,modelHash,inputImage,outputCount,projectId");
  for (const key of ["proposalId", "proposalDigest", "engineConfigDigest", "modelHash"]) if (typeof p[key] !== "string" || !/^[a-f0-9]{64}$/u.test(p[key])) invalid();
  for (const key of ["templateId", "engineId", "modelId"]) if (typeof p[key] !== "string" || !p[key] || String(p[key]).length > 160 || /[\u0000-\u001f\u007f<>`\\/]/u.test(String(p[key]))) invalid();
  try { assertStudioId(p.projectId, "project"); } catch { invalid(); }
  if (p.outputCount !== 1) invalid();
  const s = object(p.settings); exact(s, "operation,prompt,negativePrompt,width,height,seed,steps,cfg,denoise");
  if (!["text-to-image", "image-to-image"].includes(String(s.operation)) || typeof s.prompt !== "string" || !s.prompt.trim() || s.prompt.length > 2048 || typeof s.negativePrompt !== "string" || s.negativePrompt.length > 1024 || /[\u0000-\u001f\u007f<>`]/u.test(s.prompt + s.negativePrompt)) invalid();
  if (s.width !== 512 || s.height !== 512 || !Number.isSafeInteger(s.seed) || Number(s.seed) < 0 || Number(s.seed) > 4294967295 || !Number.isSafeInteger(s.steps) || Number(s.steps) < 1 || Number(s.steps) > 30 || typeof s.cfg !== "number" || !Number.isFinite(s.cfg) || s.cfg < 1 || s.cfg > 15 || typeof s.denoise !== "number" || !Number.isFinite(s.denoise) || s.denoise < 0.05 || s.denoise > 1) invalid();
  if (s.operation === "image-to-image") { validateStudioChatImageReference(p.inputImage); if (Number(s.denoise) > 0.95) invalid(); } else if (p.inputImage !== null || s.denoise !== 1) invalid();
  return p as unknown as StudioChatImageProposal;
}
export function validateStudioChatImageOperation(value: unknown): StudioChatImageOperation {
  const op = object(value); exact(op, "jobId,proposalId,proposalDigest,state,engineJobId,error,output,inputImage,workflowArtifactHash");
  if (typeof op.proposalId !== "string" || !/^[a-f0-9]{64}$/u.test(op.proposalId)) invalid();
  try { assertStudioId(op.jobId, "job"); } catch { invalid(); }
  if (typeof op.proposalDigest !== "string" || !/^[a-f0-9]{64}$/u.test(op.proposalDigest) || !["QUEUED", "RUNNING", "COMPLETED", "FAILED", "INTERRUPTED", "CANCELLED"].includes(String(op.state)) || op.engineJobId !== null && (typeof op.engineJobId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/u.test(op.engineJobId)) || op.error !== null && (typeof op.error !== "string" || op.error.length > 600) || op.workflowArtifactHash !== null && (typeof op.workflowArtifactHash !== "string" || !/^[a-f0-9]{64}$/u.test(op.workflowArtifactHash))) invalid();
  if (op.inputImage !== null) validateStudioChatImageReference(op.inputImage);
  if (op.output !== null) {
    const out = object(op.output); exact(out, "assetId,version,contentHash,label,width,height,takeId");
    validateStudioChatImageReference({ assetId: out.assetId, version: out.version, contentHash: out.contentHash });
    if (typeof out.label !== "string" || !out.label.trim() || out.label.length > 256 || out.width !== 512 || out.height !== 512) invalid();
    if (out.takeId !== null && (typeof out.takeId !== "string" || !/^take_[a-z0-9]+(?:_[a-z0-9]+)*$/u.test(out.takeId) || out.takeId.length > 128)) invalid();
  }
  if (op.state === "COMPLETED" && (!op.output || !op.workflowArtifactHash || !op.engineJobId)) invalid();
  return op as unknown as StudioChatImageOperation;
}
export function validateStudioChatVideoProposal(value: unknown): StudioChatVideoProposal {
  const p = object(value); exact(p, "proposalId,proposalDigest,settings,negativePrompt,templateId,engineId,engineConfigDigest,workflowDigest,models,inputImage,inputLabel,projectId,shotId,width,height,frames,fps,steps,cfg,outputCount,audio,allowance");
  if (typeof p.negativePrompt !== "string" || p.negativePrompt.length > 1024 || /[\u0000-\u001f\u007f<>`]/u.test(p.negativePrompt)) invalid();
  for (const key of ["proposalId", "proposalDigest", "engineConfigDigest", "workflowDigest"]) if (typeof p[key] !== "string" || !/^[a-f0-9]{64}$/u.test(p[key])) invalid();
  for (const key of ["templateId", "engineId", "inputLabel"]) if (typeof p[key] !== "string" || !p[key] || String(p[key]).length > 256 || /[\u0000-\u001f\u007f<>`]/u.test(String(p[key]))) invalid();
  try { assertStudioId(p.projectId, "project"); assertStudioId(p.shotId, "shot"); } catch { invalid(); }
  validateStudioChatImageReference(p.inputImage);
  const s = object(p.settings); exact(s, "prompt,cameraInstruction,seed");
  for (const key of ["prompt", "cameraInstruction"]) if (typeof s[key] !== "string" || !String(s[key]).trim() || String(s[key]).length > (key === "prompt" ? 1024 : 512) || /[\u0000-\u001f\u007f<>`]/u.test(String(s[key]))) invalid();
  if (!Number.isSafeInteger(s.seed) || Number(s.seed) < 0 || Number(s.seed) > 4294967295 || p.width !== 512 || p.height !== 512 || p.frames !== 81 || p.fps !== 24 || p.steps !== 20 || p.cfg !== 5 || p.outputCount !== 1 || p.audio !== false) invalid();
  if (!Array.isArray(p.models) || p.models.length !== 3) invalid();
  const roles = new Set<string>();
  for (const model of p.models as unknown[]) { const m = object(model); exact(m, "role,name,sha256"); if (typeof m.role !== "string" || !["diffusion", "textEncoder", "vae"].includes(m.role) || roles.has(m.role) || typeof m.name !== "string" || !m.name || m.name.length > 160 || /[\u0000-\u001f\u007f<>`\\/]/u.test(m.name) || typeof m.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(m.sha256)) invalid(); roles.add(m.role as string); }
  const a = object(p.allowance); exact(a, "used,remaining,maximum"); if (![4, 5].includes(Number(a.maximum)) || !Number.isInteger(a.used) || Number(a.used) < 0 || Number(a.used) >= Number(a.maximum) || a.remaining !== Number(a.maximum) - Number(a.used)) invalid();
  return p as unknown as StudioChatVideoProposal;
}
export function validateStudioChatVideoOperation(value: unknown): StudioChatVideoOperation {
  const op = object(value); exact(op, "jobId,proposalId,proposalDigest,state,engineJobId,error,inputImage,workflowArtifactHash,output");
  try { assertStudioId(op.jobId, "job"); } catch { invalid(); }
  for (const key of ["proposalId", "proposalDigest"]) if (typeof op[key] !== "string" || !/^[a-f0-9]{64}$/u.test(op[key])) invalid();
  if (!["QUEUED", "RUNNING", "COMPLETED", "FAILED", "INTERRUPTED", "CANCELLED"].includes(String(op.state)) || op.engineJobId !== null && (typeof op.engineJobId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/u.test(op.engineJobId)) || op.error !== null && (typeof op.error !== "string" || op.error.length > 600) || op.workflowArtifactHash !== null && (typeof op.workflowArtifactHash !== "string" || !/^[a-f0-9]{64}$/u.test(op.workflowArtifactHash))) invalid();
  validateStudioChatImageReference(op.inputImage);
  if (op.output !== null) { const o = object(op.output); exact(o, "assetId,version,contentHash,label,width,height,frames,fps,audio,duration,takeId,native"); validateStudioChatImageReference({ assetId: o.assetId, version: o.version, contentHash: o.contentHash }); validateStudioChatImageReference(o.native); const d = object(o.duration); exact(d, "numerator,denominator"); if (o.version !== 2 || object(o.native).version !== 1 || object(o.native).assetId !== o.assetId || typeof o.label !== "string" || !o.label || o.label.length > 256 || o.width !== 512 || o.height !== 512 || o.frames !== 84 || o.fps !== 25 || o.audio !== false || d.numerator !== 84 || d.denominator !== 25 || o.takeId !== null && (typeof o.takeId !== "string" || !/^take_video_[a-f0-9]{24}$/u.test(o.takeId))) invalid(); }
  if (op.state === "COMPLETED" && (!op.output || !op.engineJobId || !op.workflowArtifactHash)) invalid();
  return op as unknown as StudioChatVideoOperation;
}
export function validateStudioChatAction(value: unknown): StudioChatAction {
  const v = object(value);
  try { assertStudioId(v.projectId, "project"); assertStudioId(v.shotId, "shot"); } catch { invalid(); }
  if (!Number.isSafeInteger(v.expectedRevision) || Number(v.expectedRevision) < 0 || Number(v.expectedRevision) > 1_000_000) invalid();
  if (typeof v.requestedAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(v.requestedAt) || !Number.isFinite(Date.parse(v.requestedAt)) || new Date(v.requestedAt).toISOString() !== v.requestedAt) invalid();
  validateStudioChatSelection(v.selection);
  const common = "action,projectId,shotId,expectedRevision,requestedAt,selection";
  if (v.action === "message" || v.action === "plan-scene") {
    exact(v, common + ",text" + (v.action === "plan-scene" ? ",scene,previousTurnId" : ""));
    if (typeof v.text !== "string" || !v.text.trim() || v.text.length > STUDIO_CHAT_LIMITS.text || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v.text)) invalid();
    if (v.action === "plan-scene") {
      const scene = object(v.scene); exact(scene, "layoutVersion,headingRecordId");
      if (!Number.isSafeInteger(scene.layoutVersion) || Number(scene.layoutVersion) < 1 || typeof scene.headingRecordId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/u.test(scene.headingRecordId) || v.previousTurnId !== null && (typeof v.previousTurnId !== "string" || !/^[a-f0-9]{64}$/u.test(v.previousTurnId))) invalid();
    }
  } else if (v.action === "create-scene-baseline") {
    exact(v, common + ",scene,bindingDigest");
    const scene = object(v.scene); exact(scene, "layoutVersion,headingRecordId");
    if (!Number.isSafeInteger(scene.layoutVersion) || Number(scene.layoutVersion) < 1 || Number(scene.layoutVersion) > 256 || typeof scene.headingRecordId !== "string" || !/^[a-f0-9]{64}$/u.test(scene.headingRecordId) || typeof v.bindingDigest !== "string" || !/^[a-f0-9]{64}$/u.test(v.bindingDigest)) invalid();
  } else if (v.action === "generate-scene-treatment") {
    exact(v, common + ",turnId,parentProposalDigest");
    for (const field of ["turnId", "parentProposalDigest"]) if (typeof v[field] !== "string" || !/^[a-f0-9]{64}$/u.test(v[field])) invalid();
  } else if (v.action === "edit-scene" || v.action === "create-scene-draft") {
    exact(v, common + (v.action === "edit-scene" ? ",turnId,parentProposalDigest" : ",scene,bindingDigest") + ",response,reason");
    for (const field of v.action === "edit-scene" ? ["turnId", "parentProposalDigest"] : ["bindingDigest"]) if (typeof v[field] !== "string" || !/^[a-f0-9]{64}$/u.test(v[field])) invalid();
    if (v.action === "create-scene-draft") {
      const scene = object(v.scene); exact(scene, "layoutVersion,headingRecordId");
      if (!Number.isSafeInteger(scene.layoutVersion) || Number(scene.layoutVersion) < 1 || Number(scene.layoutVersion) > 256 || typeof scene.headingRecordId !== "string" || !/^[a-f0-9]{64}$/u.test(scene.headingRecordId)) invalid();
    }
    if (typeof v.reason !== "string" || !v.reason.trim() || v.reason.length > 600 || /[\u0000-\u001f\u007f<>`]/u.test(v.reason)) invalid();
    object(v.response); // Full strict validation requires the saved parent's exact input.
    if (new TextEncoder().encode(JSON.stringify(v.response)).length > 65536) invalid();
  } else if (["reject", "prepare", "apply", "apply-edit", "generate", "use-image", "cancel-image", "generate-video", "use-video", "approve-scene", "save-scene-choice"].includes(String(v.action))) {
    exact(v, common + ",turnId" + (["reject", "use-image", "cancel-image", "use-video"].includes(String(v.action)) ? "" : ",approved") + (v.action === "save-scene-choice" ? ",suggestionIndex" : ""));
    if (typeof v.turnId !== "string" || !/^[a-f0-9]{64}$/u.test(v.turnId) || !["reject", "use-image", "cancel-image", "use-video"].includes(String(v.action)) && v.approved !== true) invalid();
    if (v.action === "save-scene-choice" && (!Number.isSafeInteger(v.suggestionIndex) || Number(v.suggestionIndex) < 0 || Number(v.suggestionIndex) >= 12)) invalid();
  } else invalid();
  return v as unknown as StudioChatAction;
}
