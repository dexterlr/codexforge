"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { validateStudioChatImageProposal, validateStudioChatImageOperation, validateStudioChatEditProposal, validateStudioChatEditReceipt, STUDIO_CHAT_LIMITS, STUDIO_CHAT_EDIT_HEADER, STUDIO_CHAT_EDIT_BODY_BYTES, type StudioChatEditReceipt, type StudioChatSelection, type StudioChatTurn, type StudioChatView, type StudioChatImageReference } from "../studio-chat-contract";
import styles from "./StudioConversationPanel.module.css";
import { validateStudioChatVideoProposal, validateStudioChatVideoOperation, validateStudioChatImageReference, type StudioChatVideoOperation } from "../studio-chat-contract";
import { SCENE_PLAN_LIMITS, isBaselineScenePlanProposal, isOperatorScenePlanProposal, scenePlanCoverage, validateScenePlanDraftContext, validateScenePlanProposal, validateScenePlanChoice, validateScenePlanResponse, type ScenePlanDraftContext, type ScenePlanResponse } from "../scene-plan-contract";
import { supervisedPlanCoverage, scenePlanBaselineDisplay } from "../scene-plan-supervised";
import { ReviewedScenePlanCard } from "./ReviewedScenePlanCard";
import { ReferenceImageImport } from "./ReferenceImageImport";
import { emptyScenePlanDraftResponse, ScenePlanDraftEditor, type ScenePlanDraft } from "./ScenePlanDraftEditor";

const ENDPOINT = "/api/codexforge/animation-studio/chat";
const HEADERS = { "X-CodexForge-Animation-Studio": "local-operator-v1" };
const HASH = /^[a-f0-9]{64}$/u;
const COLOUR = /^#[0-9A-F]{6}$/u;
const STATES = ["pending", "answered", "ready", "approved", "rejected", "stale", "prepared", "applying", "completed", "failed", "interrupted", "cancelled"];
const KINDS = ["reply", "clarification", "unsupported", "proposal", "image-proposal", "video-proposal", "edit-proposal", "scene-proposal", "explanation"];
const MAX_RESPONSE = 262_144;
type RetainedSceneSave = { key: string; serialized: string; selectionKey: string; draft: ScenePlanDraft; requestedAt: string; readChecked: boolean };
type ManualSceneDraft = { context: ScenePlanDraftContext; selectionKey: string; response: ScenePlanResponse; reason: string };
type RetainedManualSceneSave = { key: string; serialized: string; selectionKey: string; draft: ManualSceneDraft; requestedAt: string; readChecked: boolean };
type RetainedBaselineSave = { key: string; serialized: string; selectionKey: string; context: ScenePlanDraftContext; requestedAt: string; readChecked: boolean };
function exactSceneContent(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(exactSceneContent).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${exactSceneContent((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
function savedSceneEdit(view: StudioChatView, retained: RetainedSceneSave): StudioChatTurn | undefined {
  return view.turns.find(turn => {
    const proposal = turn.sceneProposal, edit = proposal?.editorRevision;
    return !!proposal && !!edit && edit.parentTurnId === retained.draft.turnId && edit.parentProposalDigest === retained.draft.parentProposalDigest && edit.editedAt === retained.requestedAt && edit.reason === retained.draft.reason && exactSceneContent(proposal.response) === exactSceneContent(retained.draft.response);
  });
}
function savedManualSceneDraft(view: StudioChatView, retained: RetainedManualSceneSave): StudioChatTurn | undefined {
  return view.turns.find(turn => {
    const proposal = turn.sceneProposal;
    return !!proposal && isOperatorScenePlanProposal(proposal) && !proposal.editorRevision && proposal.provenance.authoredAt === retained.requestedAt && proposal.provenance.reason === retained.draft.reason && exactSceneContent(proposal.binding) === exactSceneContent(retained.draft.context.binding) && exactSceneContent(proposal.input) === exactSceneContent(retained.draft.context.input) && exactSceneContent(proposal.response) === exactSceneContent(retained.draft.response);
  });
}
function savedBaseline(view: StudioChatView, retained: RetainedBaselineSave): StudioChatTurn | undefined {
  return view.turns.find(turn => !!turn.sceneProposal && isBaselineScenePlanProposal(turn.sceneProposal) && !turn.sceneProposal.editorRevision && turn.sceneProposal.provenance.authoredAt === retained.requestedAt && exactSceneContent(turn.sceneProposal.binding) === exactSceneContent(retained.context.binding));
}
type Props = {
  projectId: string; shotId: string; projectName: string;
  selection: StudioChatSelection;
  sourceName?: string | null; materialName?: string | null; layerName?: string | null;
  layerType?: string | null;
  disabledReason?: string | null;
  nativeActionDisabledReason?: string | null;
  onBusyChange: (busy: boolean) => void;
  onCanonicalStateChanged: (completedSource?: {assetId:string;version:number}) => void;
  onEditorialStateChanged?: (receipt: StudioChatEditReceipt) => void;
  onChooseSource?: () => void;
  onSelectImage?: (image: StudioChatImageReference | null) => void;
  onUseImage?: (takeId: string) => void;
  onUseVideo?: (takeId: string, duration: { numerator: number; denominator: number }) => void;
  request?: typeof fetch;
  initialMode?: "general" | "scene";
  /** Project planning never exposes native/media execution controls. */
  planningOnly?: boolean;
};

function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function text(value: unknown, limit: number): value is string { return typeof value === "string" && value.length <= limit && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value); }
function asset(value: unknown): boolean { return object(value) && typeof value.assetId === "string" && /^asset_[a-z0-9_]{1,128}$/u.test(value.assetId) && Number.isSafeInteger(value.version) && Number(value.version) > 0; }
/** Validate actionable identities before showing approval; the server remains authoritative. */
function viewResponse(value: unknown, projectId: string, shotId: string): StudioChatView {
  if (!object(value) || value.projectId !== projectId || value.shotId !== shotId || !text(value.projectName, 256) || !Number.isSafeInteger(value.revision) || Number(value.revision) < 0 || !Array.isArray(value.turns) || value.turns.length > 64 || !Array.isArray(value.capabilities) || value.capabilities.length > 16) throw Error("Conversation response did not match this project and shot.");
  const ids = new Set<string>();
  for (const turn of value.turns) {
    if (!object(turn) || !text(turn.turnId, 128) || !HASH.test(turn.turnId) || ids.has(turn.turnId) || !text(turn.userText, 2048) || !text(turn.assistantText, 8000) || !KINDS.includes(String(turn.kind)) || !STATES.includes(String(turn.state)) || !HASH.test(String(turn.selectionDigest)) || !text(turn.createdAt, 40) || !Number.isFinite(Date.parse(turn.createdAt)) || (turn.error !== null && !text(turn.error, 1000))) throw Error("Conversation contains an invalid or excessive turn.");
    ids.add(turn.turnId);
    if (turn.proposal !== null) {
      const p = turn.proposal;
      if (!object(p) || !HASH.test(String(p.proposalId)) || !HASH.test(String(p.proposalDigest)) || !asset(p.source) || !object(p.source) || !HASH.test(String(p.source.sha256)) || !text(p.source.label, 256) || !object(p.material) || !HASH.test(String(p.material.targetId)) || !text(p.material.name, 256) || !COLOUR.test(String(p.currentColourSrgb)) || !COLOUR.test(String(p.colourSrgb)) || !text(p.explanation, 1000)) throw Error("The proposed source, material or colour could not be verified.");
    }
    if (turn.operation !== null) {
      const op = turn.operation;
      if (!object(op) || !text(op.jobId, 160) || !/^job_[a-z0-9_]+$/u.test(op.jobId) || !HASH.test(String(op.proposalDigest)) || !text(op.state, 40) || !text(op.materialName, 256) || !COLOUR.test(String(op.before)) || !COLOUR.test(String(op.after)) || !asset(op.source) || (op.output !== null && !asset(op.output)) || typeof op.reopened !== "boolean" || typeof op.onlyIntendedChange !== "boolean") throw Error("The native operation reference could not be verified.");
    }
    if (turn.imageProposal) { const p = validateStudioChatImageProposal(turn.imageProposal); if (p.projectId !== projectId || turn.proposal) throw Error("Image plan scope is invalid."); }
    if (turn.imageOperation) { const op = validateStudioChatImageOperation(turn.imageOperation); if (!object(turn.imageProposal) || op.proposalDigest !== turn.imageProposal.proposalDigest || op.proposalId !== turn.imageProposal.proposalId) throw Error("The image result does not match this review."); }
    if (turn.videoProposal) { const p = validateStudioChatVideoProposal(turn.videoProposal); if (p.projectId !== projectId || p.shotId !== shotId || turn.proposal || turn.imageProposal) throw Error("Video plan scope is invalid."); }
    if (turn.videoOperation) { const op = validateStudioChatVideoOperation(turn.videoOperation); if (!object(turn.videoProposal) || op.proposalDigest !== turn.videoProposal.proposalDigest || op.proposalId !== turn.videoProposal.proposalId) throw Error("Video result does not match this review."); }
    if (turn.editProposal) { const p = validateStudioChatEditProposal(turn.editProposal); if (p.projectId !== projectId || p.shotId !== shotId || p.turnId !== turn.turnId || turn.proposal || turn.imageProposal || turn.videoProposal) throw Error("Timeline edit scope is invalid."); }
    if (turn.editOperation) { const op = validateStudioChatEditReceipt(turn.editOperation), p = turn.editProposal; if (!object(p) || !object(p.command) || op.proposalDigest !== p.proposalDigest || op.compositionId !== p.compositionId || op.layerId !== p.layerId || op.before !== p.before || op.after !== p.after || op.appliedRevision !== Number(p.expectedRevision) + 1 || op.appliedCompositionRevision !== Number(p.expectedCompositionRevision) + 1 || op.operation !== p.command.operation || op.appliedAt !== p.command.requestedAt) throw Error("The saved edit does not match this review."); }
    if (turn.sceneProposal) { const p = validateScenePlanProposal(turn.sceneProposal); if (p.binding.projectId !== projectId || p.shotId !== shotId || p.requestId !== turn.turnId || turn.kind !== "scene-proposal" || turn.proposal || turn.imageProposal || turn.videoProposal || turn.editProposal || turn.operation || turn.imageOperation || turn.videoOperation || turn.editOperation) throw Error("Scene planning cannot authorize another operation."); }
    if (turn.sceneChoices !== undefined) { if (!turn.sceneProposal || !Array.isArray(turn.sceneChoices) || turn.sceneChoices.length > 16) throw Error("Saved production choices are invalid."); turn.sceneChoices.forEach(choice => validateScenePlanChoice(choice, turn.sceneProposal as Parameters<typeof validateScenePlanChoice>[1])); }
    if (turn.state === "approved" && (!turn.sceneProposal || !object(turn.sceneApproval) || turn.sceneApproval.proposalDigest !== (turn.sceneProposal as { proposalDigest: string }).proposalDigest || !text(turn.sceneApproval.at, 40) || !Number.isSafeInteger(turn.sceneApproval.revision))) throw Error("The exact planning approval is unconfirmed.");
    if (["ready", "prepared", "applying", "completed"].includes(String(turn.state)) && !turn.proposal && !turn.imageProposal && !turn.videoProposal && !turn.editProposal && !turn.sceneProposal) throw Error("An actionable turn has no exact proposal.");
    if (["prepared", "applying", "completed"].includes(String(turn.state)) && !(turn.state === "applying" && turn.editProposal) && !turn.operation && !turn.imageOperation && !turn.videoOperation && !turn.editOperation) throw Error("The operation is missing its recorded reference.");
    if (turn.state === "completed" && turn.editProposal && !turn.editOperation) throw Error("The canonical timeline save is unconfirmed.");
    if (turn.state === "completed" && !turn.imageProposal && !turn.videoProposal && !turn.editProposal && (!object(turn.operation) || !turn.operation.output || turn.operation.reopened !== true || turn.operation.onlyIntendedChange !== true)) throw Error("Native-version verification is incomplete; success has not been assumed.");
    if (turn.state === "completed" && turn.imageProposal && (!object(turn.imageOperation) || turn.imageOperation.state !== "COMPLETED" || !turn.imageOperation.output)) throw Error("Image publication is unconfirmed.");
    if (turn.state === "completed" && turn.videoProposal && (!object(turn.videoOperation) || turn.videoOperation.state !== "COMPLETED" || !turn.videoOperation.output)) throw Error("Video publication is unconfirmed.");
  }
  for (const capability of value.capabilities) if (!object(capability) || !text(capability.id, 80) || !text(capability.label, 160) || !["implemented", "not-connected"].includes(String(capability.status)) || !Array.isArray(capability.operations) || capability.operations.length > 16 || capability.operations.some(entry => !text(entry, 160)) || !text(capability.limitation, 1000)) throw Error("Tool capability status is invalid.");
  const ai = value.materialAi;
  if (value.savedImages !== undefined) { if (!Array.isArray(value.savedImages) || value.savedImages.length > 64) throw Error("Saved image list exceeds its bound."); for (const image of value.savedImages) { if (!object(image)) throw Error("Saved image identity invalid."); validateStudioChatImageReference({ assetId: image.assetId, version: image.version, contentHash: image.contentHash }); if (!text(image.label, 256) || image.width !== 512 || image.height !== 512) throw Error("Saved video input is outside the qualified square format."); } }
  if (value.videoAvailability !== undefined) { const v = value.videoAvailability; if (!object(v) || typeof v.available !== "boolean" || typeof v.busy !== "boolean" || v.reason !== null && !text(v.reason, 1000) || v.maximumJobs !== null && ![4, 5].includes(Number(v.maximumJobs))) throw Error("Video allowance could not be verified."); const unknown = v.used === null && v.remaining === null; if (!unknown && (v.maximumJobs === null || !Number.isInteger(v.used) || Number(v.used) < 0 || Number(v.used) > Number(v.maximumJobs) || v.remaining !== Number(v.maximumJobs) - Number(v.used)) || v.available && (unknown || v.busy || Number(v.remaining) < 1)) throw Error("Video allowance is inconsistent."); }
  if (!object(ai) || typeof ai.configured !== "boolean" || typeof ai.available !== "boolean" || (ai.model !== null && !text(ai.model, 128)) || (ai.reason !== null && !text(ai.reason, 1000)) || !object(ai.policy) || !["unconfigured", "ready", "busy", "exhausted", "recovery-required", "unavailable"].includes(String(ai.policy.state))) throw Error("Planning availability could not be verified.");
  if (value.scenePlanning !== undefined) {
    const scene = value.scenePlanning;
    if (!object(scene) || !Array.isArray(scene.scenes) || scene.scenes.length > 16384 || !Array.isArray(scene.unassigned) || scene.unassigned.length > 16384 || scene.reason !== null && !text(scene.reason, 1000) || !object(scene.ai) || !object(scene.ai.policy)) throw Error("Reviewed-scene availability could not be verified.");
    const seen = new Set<string>();
    for (const item of scene.scenes) { if (!object(item) || !text(item.headingRecordId, 160) || !Number.isSafeInteger(item.layoutVersion) || Number(item.layoutVersion) < 1 || !text(item.label, 16384) || seen.has(`${item.layoutVersion}:${item.headingRecordId}`)) throw Error("Reviewed-scene selection is invalid."); seen.add(`${item.layoutVersion}:${item.headingRecordId}`); }
    for (const item of scene.unassigned) if (!object(item) || !text(item.id, 160) || !text(item.text, 16384)) throw Error("Unassigned script material is invalid.");
    if (typeof scene.ai.configured !== "boolean" || typeof scene.ai.available !== "boolean" || scene.ai.model !== null && !text(scene.ai.model, 128) || scene.ai.reason !== null && !text(scene.ai.reason, 1000) || !["unconfigured", "ready", "busy", "exhausted", "recovery-required", "unavailable"].includes(String(scene.ai.policy.state))) throw Error("Scene planner status is invalid.");
    if (scene.treatmentAi !== undefined) { const treatment = scene.treatmentAi; if (!object(treatment) || typeof treatment.configured !== "boolean" || typeof treatment.available !== "boolean" || treatment.model !== null && !text(treatment.model, 128) || treatment.reason !== null && !text(treatment.reason, 1000) || !object(treatment.policy) || !["unconfigured", "ready", "busy", "exhausted", "recovery-required", "unavailable"].includes(String(treatment.policy.state))) throw Error("Optional treatment status is invalid."); }
  }
  if (value.sceneEditing !== undefined) {
    const edit = value.sceneEditing;
    if (!object(edit) || typeof edit.available !== "boolean" || edit.reason !== null && !text(edit.reason, 1000) || edit.actor !== null && (!object(edit.actor) || !["local-operator", "test-operator"].includes(String(edit.actor.kind)) || !text(edit.actor.id, 128)) || edit.available && edit.actor === null) throw Error("Draft-editing availability could not be verified.");
    if (edit.baselineAvailable !== undefined && typeof edit.baselineAvailable !== "boolean") throw Error("Baseline availability is invalid.");
  }
  return value as unknown as StudioChatView;
}
function selectionKey(selection: StudioChatSelection): string {
  const material = selection.material;
  // Alphabetical keys match the server's canonical core selection digest. Revision
  // and inspection freshness remain server checks, not retargeting authority.
  return JSON.stringify({ compositionId: selection.compositionId, ...(selection.editorial ? { editorial: { expectedCompositionRevision: selection.editorial.expectedCompositionRevision, expectedRevision: selection.editorial.expectedRevision } } : {}), ...(selection.image ? { image: { assetId: selection.image.assetId, contentHash: selection.image.contentHash, version: selection.image.version } } : {}), layerId: selection.layerId, material: material ? { assetId: material.assetId, targetId: material.targetId, version: material.version } : null });
}
function matches(turn: StudioChatTurn, selection: StudioChatSelection, selectionDigest: string | null): boolean {
  const p = turn.proposal, m = selection.material;
  if (turn.editProposal) { const edit = turn.editProposal; return turn.selectionDigest === selectionDigest && edit.compositionId === selection.compositionId && edit.layerId === selection.layerId && (!selection.editorial || edit.expectedRevision === selection.editorial.expectedRevision && edit.expectedCompositionRevision === selection.editorial.expectedCompositionRevision); }
  if (turn.videoProposal) { const ref = turn.videoProposal.inputImage; return turn.selectionDigest === selectionDigest && !!selection.image && ref.assetId === selection.image.assetId && ref.version === selection.image.version && ref.contentHash === selection.image.contentHash; }
  if (turn.imageProposal) { const ref = turn.imageProposal.inputImage; return turn.selectionDigest === selectionDigest && (ref === null || !!selection.image && ref.assetId === selection.image.assetId && ref.version === selection.image.version && ref.contentHash === selection.image.contentHash); }
  return !!p && !!m && turn.selectionDigest === selectionDigest && p.source.assetId === m.assetId && p.source.version === m.version && p.material.targetId === m.targetId;
}
function SavedImagePreview({ projectId, output, request }: { projectId: string; output: StudioChatImageReference & { width: number; height: number }; request: typeof fetch }) {
  const [url, setUrl] = useState<string | null>(null), [error, setError] = useState(""), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); let active = true, objectUrl: string | null = null;
    const timer = window.setTimeout(() => controller.abort(), 20_000);
    void (async () => {
      try {
        const response = await request(`/api/codexforge/animation-studio/editorial/media?${new URLSearchParams({ projectId, assetId: output.assetId, version: String(output.version) })}`, { cache: "no-store", credentials: "same-origin", redirect: "error", headers: HEADERS, signal: controller.signal });
        const length = Number(response.headers.get("Content-Length"));
        if (!response.ok || response.headers.get("Content-Type") !== "image/png" || !Number.isSafeInteger(length) || length < 1 || length > 8 * 1024 * 1024 || !response.body) throw Error("Saved image preview is unavailable.");
        const reader = response.body.getReader(), chunks: Uint8Array[] = []; let received = 0;
        try { while (true) { const part = await reader.read(); if (part.done) break; received += part.value.length; if (received > length) { void reader.cancel(); throw Error("Image preview exceeds its saved bound."); } chunks.push(part.value); } } finally { reader.releaseLock(); }
        if (received !== length) throw Error("Image preview was incomplete.");
        const bytes = new Uint8Array(received); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), n => n.toString(16).padStart(2, "0")).join("");
        if (hash !== output.contentHash) throw Error("Image preview does not match the saved result hash.");
        objectUrl = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
        if (active && !controller.signal.aborted) { setUrl(objectUrl); setError(""); }
      } catch { if (active) setError("The saved image preview could not be verified. Refresh the conversation explicitly; no generation was retried."); }
      finally { window.clearTimeout(timer); }
    })();
    return () => { active = false; controller.abort(); window.clearTimeout(timer); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [projectId, output.assetId, output.version, output.contentHash, request, attempt]);
  return error ? <div><p role="status" className={styles.error}>{error}</p><button type="button" onClick={() => { setError(""); setUrl(null); setAttempt(value => value + 1); }}>Reload saved image preview</button></div> : url ? <img className={styles.generatedImage} src={url} alt={`Saved project image, version ${output.version}. Creative result not reviewed by Studio.`} width={output.width} height={output.height} onLoad={event => { if (event.currentTarget.naturalWidth !== output.width || event.currentTarget.naturalHeight !== output.height) setError("Saved image dimensions do not match this result."); }} onError={() => setError("The saved image could not be decoded in this viewer.")}/> : <p role="status">Loading the saved, hash-bound image preview…</p>;
}

function SavedVideoPreview({ projectId, output, request }: { projectId: string; output: NonNullable<StudioChatVideoOperation["output"]>; request: typeof fetch }) {
  const [url, setUrl] = useState<string | null>(null), [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController(); let active = true, objectUrl: string | null = null;
    const timer = window.setTimeout(() => controller.abort(), 30_000);
    void (async () => {
      try {
        const response = await request(`/api/codexforge/animation-studio/editorial/media?${new URLSearchParams({ projectId, assetId: output.assetId, version: String(output.version) })}`, { cache: "no-store", credentials: "same-origin", redirect: "error", headers: HEADERS, signal: controller.signal });
        const length = Number(response.headers.get("Content-Length"));
        if (!response.ok || response.headers.get("Content-Type") !== "video/mp4" || !Number.isSafeInteger(length) || length < 1 || length > 128 * 1024 * 1024 || !response.body) throw Error("Saved video preview is unavailable.");
        const reader = response.body.getReader(), chunks: Uint8Array[] = []; let received = 0;
        try { while (true) { const part = await reader.read(); if (part.done) break; received += part.value.length; if (received > length) { void reader.cancel(); throw Error("Video exceeds its saved bound."); } chunks.push(part.value); } } finally { reader.releaseLock(); }
        if (received !== length) throw Error("Video preview was incomplete.");
        const bytes = new Uint8Array(received); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), n => n.toString(16).padStart(2, "0")).join("");
        if (hash !== output.contentHash) throw Error("Video does not match the saved result.");
        objectUrl = URL.createObjectURL(new Blob([bytes], { type: "video/mp4" }));
        if (active && !controller.signal.aborted) { setUrl(objectUrl); setError(""); }
      } catch { if (active) setError("Saved video playback could not be verified. Refresh explicitly; no generation was retried."); }
      finally { window.clearTimeout(timer); }
    })();
    return () => { active = false; controller.abort(); window.clearTimeout(timer); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [projectId, output.assetId, output.version, output.contentHash, request]);
  return error ? <p role="status" className={styles.error}>{error}</p> : url ? <video className={styles.generatedVideo} src={url} controls playsInline preload="metadata" aria-label="Saved generated clip; creative result not reviewed" onLoadedMetadata={event => { const video = event.currentTarget; if (video.videoWidth !== output.width || video.videoHeight !== output.height || Math.abs(video.duration - output.duration.numerator / output.duration.denominator) > .05) setError("Video playback metadata does not match the qualified saved clip."); }} onError={() => setError("The saved MP4 could not be decoded in this viewer.")}/> : <p role="status">Loading the saved, hash-bound video…</p>;
}

export function StudioConversationPanel({ projectId, shotId, projectName, selection, sourceName, materialName, layerName, layerType, disabledReason = null, nativeActionDisabledReason = null, onBusyChange, onCanonicalStateChanged, onEditorialStateChanged, onChooseSource, onSelectImage, onUseImage, onUseVideo, request = fetch, initialMode = "general", planningOnly = false }: Props) {
  const [view, setView] = useState<StudioChatView | null>(null);
  const [draft, setDraft] = useState(""), [notice, setNotice] = useState(""), [error, setError] = useState("");
  const [busy, setBusy] = useState(false), [reading, setReading] = useState(false), [uncertain, setUncertain] = useState(false);
  const [referenceBusy, setReferenceBusy] = useState(false);
  const [approval, setApproval] = useState<string | null>(null), [invalidated, setInvalidated] = useState<string[]>([]);
  const [polls, setPolls] = useState(0);
  const [mode, setMode] = useState<"general" | "scene">(initialMode), [sceneKey, setSceneKey] = useState("");
  const [previousTurnId, setPreviousTurnId] = useState<string | null>(null);
  const [sceneDraft, setSceneDraft] = useState<ScenePlanDraft | null>(null);
  const [manualDraft, setManualDraft] = useState<ManualSceneDraft | null>(null);
  const retainedSceneSave = useRef<RetainedSceneSave | null>(null);
  const retainedManualSceneSave = useRef<RetainedManualSceneSave | null>(null);
  const retainedBaselineSave = useRef<RetainedBaselineSave | null>(null);
  const sceneEditFocus = useRef<string[] | null>(null);
  const [selectionProof,setSelectionProof]=useState<{key:string;digest:string}|null>(null);
  const mounted = useRef(false), operation = useRef<AbortController | null>(null), active = useRef(false), sequence = useRef(0);
  const readController = useRef<AbortController | null>(null), readSequence = useRef(0), currentView = useRef<StudioChatView | null>(null);
  const observedOutputs = useRef(new Set<string>());
  const selected = useRef(selection), contextKey = selectionKey(selection), previousContext = useRef(contextKey);
  selected.current = selection;
  const selectedDigest=selectionProof?.key===contextKey?selectionProof.digest:null;
  const id = `studio-chat-${projectId}-${shotId}`;
  const entry = sceneDraft?.treatmentEntry;
  const entryFieldId = entry && view && sceneDraft ? `${id}-turn-${view.turns.findIndex(t => t.turnId === sceneDraft.turnId)}-editor-purpose-${entry.shotIndex}` : null;
  useEffect(() => { if (entryFieldId) document.getElementById(entryFieldId)?.focus(); }, [entryFieldId]);
  const running = !!view?.turns.some(turn => turn.state === "pending" || turn.state === "applying");
  const load = useCallback(async () => {
    readController.current?.abort();
    const controller = new AbortController(), token = ++readSequence.current;
    readController.current = controller; setReading(true);
    const timer = window.setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await request(`${ENDPOINT}?${new URLSearchParams({ projectId, shotId })}`, { cache: "no-store", credentials: "same-origin", headers: HEADERS, signal: controller.signal });
      const body = await response.text();
      if (new TextEncoder().encode(body).length > MAX_RESPONSE) throw Error("Conversation response exceeded its safe limit.");
      const data = JSON.parse(body);
      if (!response.ok || data.ok !== true) throw Error(data.error?.message ?? "Saved conversation is unavailable.");
      const next = viewResponse(data.result, projectId, shotId);
      if (mounted.current && readSequence.current === token && !controller.signal.aborted) {
        currentView.current = next; setView(next); setError("");
        const retained = retainedSceneSave.current, saved = retained ? savedSceneEdit(next, retained) : undefined;
        const retainedManual = retainedManualSceneSave.current, savedManual = retainedManual ? savedManualSceneDraft(next, retainedManual) : undefined;
        const retainedBaseline = retainedBaselineSave.current, confirmedBaseline = retainedBaseline ? savedBaseline(next, retainedBaseline) : undefined;
        if (confirmedBaseline) { sceneEditFocus.current = [`${id}-turn-${next.turns.indexOf(confirmedBaseline)}-heading`]; retainedBaselineSave.current = null; setUncertain(false); setNotice("The exact application baseline is confirmed in saved history. No AI request was made. Review and optional treatment remain separate."); }
        else if (retainedBaseline) { retainedBaseline.readChecked = true; setUncertain(true); setNotice("The saved baseline is still unconfirmed. Its exact request is retained; no new baseline or automatic retry will be created."); }
        else if (savedManual) { sceneEditFocus.current = [`${id}-turn-${next.turns.indexOf(savedManual)}-heading`]; retainedManualSceneSave.current = null; setManualDraft(null); setUncertain(false); setNotice("The exact operator-authored draft is confirmed in saved history. Review and approval are separate; no model request was made."); }
        else if (saved) { sceneEditFocus.current = [`${id}-turn-${next.turns.indexOf(saved)}-heading`]; retainedSceneSave.current = null; setSceneDraft(null); setUncertain(false); setNotice("The exact edited draft is confirmed in saved history. It remains separate from the original plan; approval is separate."); }
        else if (retained || retainedManual) { if (retained) retained.readChecked = true; if (retainedManual) retainedManual.readChecked = true; setUncertain(true); setNotice("Saved status was read, but this exact draft save is not confirmed. Its original request is retained in this tab. You may explicitly check/resubmit that same request; no new key or automatic retry will be used."); }
        else setUncertain(false);
        return next;
      }
    } catch (cause) {
      if (mounted.current && readSequence.current === token) { setUncertain(true); setNotice(""); setError(controller.signal.aborted ? "Stopped waiting for saved conversation. Refresh explicitly; nothing will be replayed." : cause instanceof SyntaxError || cause instanceof TypeError ? "The server response could not be read or verified. The outcome is uncertain. Refresh saved status; no automatic retry." : cause instanceof Error ? cause.message : "Conversation could not be verified."); }
    } finally { window.clearTimeout(timer); if (mounted.current && readSequence.current === token) setReading(false); }
  }, [projectId, shotId, request, id]);
  useEffect(() => {
    const requestSequence = sequence, statusSequence = readSequence;
    mounted.current = true;
    const timer = window.setTimeout(() => void load(), 0);
    return () => { mounted.current = false; requestSequence.current++; statusSequence.current++; operation.current?.abort(); readController.current?.abort(); window.clearTimeout(timer); };
  }, [load]);
  useEffect(() => { onBusyChange(busy || referenceBusy || running || uncertain || !!draft || !!approval || !!sceneDraft || !!manualDraft); return () => onBusyChange(false); }, [busy, referenceBusy, running, uncertain, draft, approval, sceneDraft, manualDraft, onBusyChange]);
  useEffect(() => {
    if (sceneDraft || manualDraft || busy || reading || !sceneEditFocus.current || typeof document === "undefined") return;
    // Wait for React to commit the restored controls or saved descendant before moving focus.
    const target = sceneEditFocus.current.map(targetId => document.getElementById(targetId)).find(element => element && !(element as HTMLButtonElement).disabled);
    if (target) { target.focus(); sceneEditFocus.current = null; }
  }, [sceneDraft, manualDraft, view, busy, reading]);
  useEffect(() => { if (!draft && !approval && !busy && !referenceBusy && !uncertain && !sceneDraft && !manualDraft) return; const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; }; window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn); }, [draft, approval, busy, referenceBusy, uncertain, sceneDraft, manualDraft]);
  useEffect(()=>{let cancelled=false;void (async()=>{try{const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(contextKey));if(!cancelled&&mounted.current)setSelectionProof({key:contextKey,digest:Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,"0")).join("")});}catch{if(!cancelled&&mounted.current)setSelectionProof(null);}})();return()=>{cancelled=true;};},[contextKey]);
  useEffect(() => {
    for (const turn of view?.turns ?? []) {
      if (turn.state === "completed" && turn.editOperation) { const result = turn.editOperation, key = `editorial:${result.proposalDigest}:${result.currentRevision}:${result.currentCompositionRevision}`; if (!observedOutputs.current.has(key)) { observedOutputs.current.add(key); onEditorialStateChanged?.(result); } }
      if (turn.state === "completed" && turn.videoOperation?.output) { const v = turn.videoOperation, key = `${v.jobId}:${v.output!.assetId}:${v.output!.version}`; if (!observedOutputs.current.has(key)) { observedOutputs.current.add(key); onCanonicalStateChanged(); } }
      if (turn.state === "completed" && turn.imageOperation?.output) {
        const result = turn.imageOperation, identity = `${result.jobId}:${result.output!.assetId}:${result.output!.version}`;
        if (!observedOutputs.current.has(identity)) { observedOutputs.current.add(identity); onCanonicalStateChanged(); }
      }
      const result = turn.operation;
      if (turn.state !== "completed" || !result?.output || !result.reopened || !result.onlyIntendedChange) continue;
      const identity = `${result.jobId}:${result.output.assetId}:${result.output.version}`;
      if (observedOutputs.current.has(identity)) continue;
      observedOutputs.current.add(identity);
      onCanonicalStateChanged(result.source);
    }
  }, [view, onCanonicalStateChanged, onEditorialStateChanged]);
  useEffect(() => {
    if (previousContext.current === contextKey) return;
    previousContext.current = contextKey;
    const timer = window.setTimeout(() => {
      setApproval(null);
      setInvalidated(previous => [...new Set([...previous, ...(currentView.current?.turns.filter(turn => turn.state === "ready" && !turn.sceneProposal).map(turn => turn.turnId) ?? [])])]);
      if (active.current) { sequence.current++; operation.current?.abort(); operation.current = null; active.current = false; setBusy(false); setUncertain(true); }
      setNotice("Selection changed. Previous approval is cleared; no proposal was retargeted. Refresh saved status before continuing an interrupted request.");
    }, 0);
    return () => window.clearTimeout(timer);
  }, [contextKey]);
  // Bounded read-only observation. Reopening never resubmits a message or native action.
  useEffect(() => {
    if (!running || busy || reading || uncertain || polls >= 30) return;
    const timer = window.setTimeout(() => { setPolls(value => value + 1); void load(); }, 2000);
    return () => window.clearTimeout(timer);
  }, [running, busy, reading, uncertain, polls, load]);

  const policy = view?.materialAi?.policy;
  const policyKnown = !!policy && Number.isSafeInteger(policy.maximum) && Number.isSafeInteger(policy.used) && Number.isSafeInteger(policy.remaining) && Number(policy.maximum) >= 1 && Number(policy.maximum) <= 20 && Number(policy.used) >= 0 && Number(policy.remaining) === Number(policy.maximum) - Number(policy.used);
  const allowance = policyKnown ? `${policy!.used} of ${policy!.maximum} attempts used · ${policy!.remaining} remaining. No automatic renewal.` : "Planning allowance unavailable; no unused attempts are assumed.";
  const commonReason = disabledReason || (referenceBusy ? "Importing or checking a picture reference." : busy ? "An explicit request is being confirmed." : running ? "A recorded request is still active. Observe its result before another action." : reading ? "Reading saved conversation." : uncertain ? "The previous outcome is uncertain. Refresh saved status; do not resend automatically." : !view ? "Load the saved conversation first." : "");
  const cancellationReason = disabledReason || (busy ? "An explicit request is being confirmed." : reading ? "Reading saved conversation." : uncertain ? "Refresh the uncertain saved status first." : !view ? "Load the saved conversation first." : "");
  const hasPlanningDraft = !!sceneDraft || !!manualDraft;
  const sendReason = commonReason || (hasPlanningDraft ? "Save or cancel the planning draft before another action." : view?.materialAi?.available !== true ? view?.materialAi?.reason || "Local planning model is unavailable." : !policyKnown || policy?.state !== "ready" ? policy?.reason || "The planning allowance does not permit a new request." : !draft.trim() ? "Write a message about this project or selected material." : "Send one explicit local-model request. Native edits and rendering are separate actions.");
  const canSend = !commonReason && !hasPlanningDraft && view?.materialAi?.available === true && policyKnown && policy?.state === "ready" && !!draft.trim() && draft.length <= 2000;
  const scene = view?.scenePlanning?.scenes.find(item => `${item.layoutVersion}:${item.headingRecordId}` === sceneKey);
  // Look up the latest saved revision first. Never fall back to an older
  // ready parent just because its newer revision was approved or rejected.
  const resumeIndex = mode === "scene" && view ? view.turns.findLastIndex(({ sceneProposal: p }) =>
    !!p && (!sceneKey || `${p.binding.layoutVersion}:${p.binding.sceneId}` === sceneKey)) : -1;
  const resumeTurn = view?.turns[resumeIndex], resumePlan = resumeTurn?.sceneProposal;
  const resumeScene = resumePlan && view?.scenePlanning?.scenes.find(s =>
    s.layoutVersion === resumePlan.binding.layoutVersion && s.headingRecordId === resumePlan.binding.sceneId);
  const resumeCoverage = resumeScene && resumeTurn?.state === "ready" && resumePlan?.response.format === "studio-scene-baseline-plan-v1"
    ? supervisedPlanCoverage(resumePlan.response, resumePlan.input) : null;
  const nextWork = resumeCoverage?.untreatedIds[0];
  const nextRow = nextWork && resumePlan ? scenePlanBaselineDisplay(resumePlan).coverageItems.find(item => item.requiredWorkId === nextWork) : undefined;
  const showTreatmentLimitHelp = !!nextRow && resumePlan?.response.shots.length === SCENE_PLAN_LIMITS.shots &&
    !!view?.sceneEditing?.available && view.turns.length < STUDIO_CHAT_LIMITS.turns && view.revision < STUDIO_CHAT_LIMITS.revisions &&
    !commonReason && !draft && !approval && !hasPlanningDraft;
  const sceneAi = view?.scenePlanning?.ai, scenePolicy = sceneAi?.policy;
  const baselineAvailable = view?.sceneEditing?.baselineAvailable === true;
  const treatmentAi = view?.scenePlanning?.treatmentAi, treatmentPolicy = treatmentAi?.policy;
  const treatmentPolicyKnown = !!treatmentPolicy && Number.isSafeInteger(treatmentPolicy.maximum) && Number(treatmentPolicy.maximum) > 0 && Number.isSafeInteger(treatmentPolicy.used) && Number(treatmentPolicy.used) >= 0 && Number.isSafeInteger(treatmentPolicy.remaining) && Number(treatmentPolicy.remaining) >= 0 && Number(treatmentPolicy.remaining) === Number(treatmentPolicy.maximum) - Number(treatmentPolicy.used);
  const treatmentReason = !treatmentAi?.available ? treatmentAi?.reason || "Optional AI treatment is not configured. You can review and edit the baseline without AI." : !treatmentPolicyKnown || treatmentPolicy?.state !== "ready" || !treatmentPolicy.remaining ? treatmentPolicy?.reason || "The treatment allowance does not permit a request." : null;
  const scenePolicyKnown = !!scenePolicy && Number.isSafeInteger(scenePolicy.maximum) && Number.isSafeInteger(scenePolicy.used) && Number.isSafeInteger(scenePolicy.remaining) && Number(scenePolicy.maximum) > 0 && Number(scenePolicy.used) >= 0 && Number(scenePolicy.remaining) >= 0 && Number(scenePolicy.remaining) === Number(scenePolicy.maximum) - Number(scenePolicy.used);
  const sceneReason = commonReason || (!view?.scenePlanning ? "Reviewed-scene planning is not configured in this application." : view.scenePlanning.reason || !scene ? view.scenePlanning.reason || "Choose a scene from a saved reviewed source layout. Refresh conversation after reviewing the layout below." : !sceneAi?.available ? sceneAi?.reason || "The scene planner is not available." : !scenePolicyKnown || scenePolicy?.state !== "ready" || !scenePolicy.remaining ? scenePolicy?.reason || "The scene-planning allowance does not permit another request." : draft.length > 2000 ? "Keep the instruction within 2,000 characters; no input will be silently trimmed." : "");
  const sceneAllowance = scenePolicyKnown ? `${scenePolicy!.used} of ${scenePolicy!.maximum} attempts used · ${scenePolicy!.remaining} remaining. No automatic renewal.` : "Scene-planning allowance unavailable; no unused attempts are assumed.";
  const canPlanScene = !sceneReason && !hasPlanningDraft;
  const manualReason = commonReason || (hasPlanningDraft ? "Save or cancel the current planning draft first." : draft || approval ? "Discard the message draft or clear the selected approval first." : !view?.sceneEditing?.available ? view?.sceneEditing?.reason || "Local draft authoring is unavailable in this runtime." : view.scenePlanning?.reason || !scene ? view.scenePlanning?.reason || "Choose a scene from a saved reviewed source layout first." : "");
  const manualSaveBlocked = commonReason || (retainedManualSceneSave.current ? "Resolve the retained exact save before changing or cancelling this draft." : manualDraft && (view?.revision !== manualDraft.context.revision || contextKey !== manualDraft.selectionKey || !scene || scene.layoutVersion !== manualDraft.context.binding.layoutVersion || scene.headingRecordId !== manualDraft.context.binding.sceneId || !view?.sceneEditing?.available) ? "The saved conversation or selected source context changed. Cancel this local draft and create one from the current reviewed scene; it cannot be rebound automatically." : null);

  async function createBaseline(replay = false) {
    if (active.current || reading || running || disabledReason || !view) return;
    let retained = retainedBaselineSave.current;
    if (replay ? !retained?.readChecked || retained.selectionKey !== contextKey : !!retained || !!manualReason || !baselineAvailable || !scene) return;
    const controller = new AbortController(), token = ++sequence.current, selectedKey = contextKey;
    operation.current = controller; active.current = true; setBusy(true); setError(""); setApproval(null);
    setNotice(replay ? "Checking the exact retained baseline save; no new identity or model request." : "Preparing the baseline from the exact reviewed source. No model request is made.");
    let timer = window.setTimeout(() => controller.abort(), replay ? 300_000 : 20_000), definiteRejection = false;
    try {
      if (!retained) {
        const response = await request(`${ENDPOINT}?${new URLSearchParams({ projectId, shotId, layoutVersion: String(scene!.layoutVersion), headingRecordId: scene!.headingRecordId })}`, { cache: "no-store", credentials: "same-origin", redirect: "error", headers: HEADERS, signal: controller.signal });
        const raw = await response.text(); if (new TextEncoder().encode(raw).length > MAX_RESPONSE) throw Error("Reviewed source exceeded its safe response bound.");
        const data = JSON.parse(raw); if (!response.ok || data.ok !== true) throw Error(data.error?.message || "The reviewed source could not be read.");
        const context = validateScenePlanDraftContext(data.result);
        if (context.projectId !== projectId || context.shotId !== shotId || context.revision !== view.revision || context.binding.layoutVersion !== scene!.layoutVersion || context.binding.sceneId !== scene!.headingRecordId || selectedKey !== selectionKey(selected.current) || controller.signal.aborted) throw Error("The selected source or conversation changed. No baseline was saved.");
        const requestedAt = new Date().toISOString();
        const serialized = JSON.stringify({ action: "create-scene-baseline", projectId, shotId, expectedRevision: context.revision, requestedAt, selection: selected.current, scene: { layoutVersion: context.binding.layoutVersion, headingRecordId: context.binding.sceneId }, bindingDigest: context.bindingDigest });
        retained = { key: crypto.randomUUID(), serialized, selectionKey: selectedKey, context, requestedAt, readChecked: false };
        retainedBaselineSave.current = retained;
        window.clearTimeout(timer); timer = window.setTimeout(() => controller.abort(), 300_000);
      }
      const submitted = retained;
      const response = await request(ENDPOINT, { method: "POST", cache: "no-store", credentials: "same-origin", redirect: "error", headers: { ...HEADERS, "Content-Type": "application/json", "Idempotency-Key": submitted.key }, body: submitted.serialized, signal: controller.signal });
      const raw = await response.text(); if (new TextEncoder().encode(raw).length > MAX_RESPONSE) throw Error("Conversation response exceeded its safe limit.");
      const data = JSON.parse(raw);
      if (!response.ok || data.ok !== true) {
        definiteRejection = ["CHAT_REVISION_CONFLICT", "CHAT_SCENE_EDIT_UNAVAILABLE", "CHAT_SCENE_DRAFT_EXISTS", "CHAT_SCENE_STALE", "CHAT_SELECTION_CHANGED", "CHAT_CAPACITY", "SCENE_PLAN_INVALID", "SCENE_PLAN_CAPACITY", "SCENE_PLAN_REVIEW_REQUIRED", "SCENE_PLAN_STALE", "CHAT_INVALID_REQUEST", "CHAT_INVALID_KEY", "CHAT_REQUEST_CONFLICT", "CHAT_BUSY"].includes(data.error?.code);
        if (definiteRejection) retainedBaselineSave.current = null;
        throw Error(data.error?.message || "The baseline save was not confirmed.");
      }
      const next = viewResponse(data.result, projectId, shotId), saved = savedBaseline(next, submitted);
      if (!saved) throw Error("The response did not confirm this exact application baseline. No success is assumed.");
      if (!mounted.current || token !== sequence.current || controller.signal.aborted || submitted.selectionKey !== selectionKey(selected.current)) return;
      currentView.current = next; setView(next); retainedBaselineSave.current = null; setUncertain(false); setPreviousTurnId(null);
      sceneEditFocus.current = [`${id}-turn-${next.turns.indexOf(saved)}-heading`];
      setNotice("Baseline saved without AI. Every reviewed requirement is retained. Review it, edit treatments yourself, or explicitly request an optional AI treatment. Approval remains separate.");
    } catch (cause) {
      if (mounted.current && token === sequence.current) {
        if (retainedBaselineSave.current) retainedBaselineSave.current.readChecked = false;
        setUncertain(!!retained || definiteRejection);
        setError(controller.signal.aborted ? retained ? "Baseline save outcome is uncertain. Keep this tab open and refresh saved status; no automatic retry." : "Stopped waiting for reviewed source. No baseline was submitted." : cause instanceof Error ? cause.message : "The baseline could not be verified.");
        setNotice(definiteRejection ? "The server rejected the baseline before saving it. Refresh saved status before a new action." : "");
      }
    } finally { window.clearTimeout(timer); if (mounted.current && token === sequence.current) { operation.current = null; active.current = false; setBusy(false); } }
  }

  async function prepareManualSceneDraft() {
    if (active.current || manualReason || !scene || !view) return;
    const controller = new AbortController(), token = ++sequence.current, selectedKey = contextKey;
    operation.current = controller; active.current = true; setBusy(true); setError(""); setNotice("Reading the exact reviewed source for a blank local draft. No model request or saved change is made.");
    const timer = window.setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await request(`${ENDPOINT}?${new URLSearchParams({ projectId, shotId, layoutVersion: String(scene.layoutVersion), headingRecordId: scene.headingRecordId })}`, { cache: "no-store", credentials: "same-origin", redirect: "error", headers: HEADERS, signal: controller.signal });
      const raw = await response.text(); if (new TextEncoder().encode(raw).length > MAX_RESPONSE) throw Error("Reviewed-scene context exceeded its safe limit.");
      const data = JSON.parse(raw); if (!response.ok || data.ok !== true) throw Error(data.error?.message || "The reviewed scene could not be read.");
      const context = validateScenePlanDraftContext(data.result);
      if (context.projectId !== projectId || context.shotId !== shotId || context.revision !== view.revision || context.binding.layoutVersion !== scene.layoutVersion || context.binding.sceneId !== scene.headingRecordId) throw Error("The returned context does not match the current reviewed scene and conversation. Refresh saved status first.");
      if (!mounted.current || token !== sequence.current || controller.signal.aborted || selectedKey !== selectionKey(selected.current)) return;
      setManualDraft({ context, selectionKey: selectedKey, response: emptyScenePlanDraftResponse(), reason: "" }); setApproval(null); setPreviousTurnId(null); setNotice("Blank operator-authored draft opened. Nothing has been saved or generated. Select the source passages each shot actually serves.");
      window.setTimeout(() => { if (typeof document !== "undefined") document.getElementById(`${id}-manual-editor-summary`)?.focus(); }, 0);
    } catch (cause) { if (mounted.current && token === sequence.current) { setError(controller.signal.aborted ? "Stopped waiting for source context. No draft was saved and no model request was made." : cause instanceof Error ? cause.message : "The reviewed source could not be verified."); setNotice(""); } }
    finally { window.clearTimeout(timer); if (mounted.current && token === sequence.current) { operation.current = null; active.current = false; setBusy(false); } }
  }

  async function saveManualSceneDraft(replay = false) {
    if (active.current || reading || running || disabledReason || !view || !manualDraft) return;
    let retained = retainedManualSceneSave.current;
    if (replay) { if (!retained?.readChecked || retained.selectionKey !== contextKey) return; }
    else {
      if (retained || manualSaveBlocked || !view.sceneEditing?.available) return;
      try {
        validateScenePlanResponse(manualDraft.response, manualDraft.context.input);
        if (!manualDraft.reason.trim() || manualDraft.reason !== manualDraft.reason.trim() || manualDraft.reason.length > 600) throw Error("Describe this plan before saving it.");
        const requestedAt = new Date().toISOString(), body = { action: "create-scene-draft", projectId, shotId, expectedRevision: manualDraft.context.revision, requestedAt, selection: selected.current, scene: { layoutVersion: manualDraft.context.binding.layoutVersion, headingRecordId: manualDraft.context.binding.sceneId }, bindingDigest: manualDraft.context.bindingDigest, response: manualDraft.response, reason: manualDraft.reason };
        const serialized = JSON.stringify(body);
        if (new TextEncoder().encode(serialized).length > STUDIO_CHAT_EDIT_BODY_BYTES) throw Error("The complete draft exceeds the supported command envelope. Nothing was trimmed or sent.");
        retained = { key: crypto.randomUUID(), serialized, selectionKey: contextKey, draft: structuredClone(manualDraft), requestedAt, readChecked: false }; retainedManualSceneSave.current = retained;
      } catch (cause) { setError(cause instanceof Error ? cause.message : "The draft is invalid; nothing was sent."); return; }
    }
    if (!retained) return;
    const submitted = retained, token = ++sequence.current, controller = new AbortController();
    operation.current = controller; active.current = true; setBusy(true); setApproval(null); setError(""); setNotice(replay ? "Checking the retained exact first-draft save. The same identity and bytes are used; no model request is made." : "Saving your operator-authored plan as unapproved. No model request, native action or production approval is requested.");
    const timer = window.setTimeout(() => controller.abort(), 300_000); let definiteRejection = false;
    try {
      const response = await request(ENDPOINT, { method: "POST", cache: "no-store", credentials: "same-origin", redirect: "error", headers: { ...HEADERS, "Content-Type": "application/json", "Idempotency-Key": submitted.key, [STUDIO_CHAT_EDIT_HEADER]: "create-scene-draft" }, body: submitted.serialized, signal: controller.signal });
      const raw = await response.text(); if (new TextEncoder().encode(raw).length > MAX_RESPONSE) throw Error("Conversation response exceeded its safe limit.");
      const data = JSON.parse(raw);
      if (!response.ok || data.ok !== true) { definiteRejection = ["CHAT_REVISION_CONFLICT", "CHAT_SCENE_EDIT_UNAVAILABLE", "CHAT_SCENE_DRAFT_EXISTS", "CHAT_SCENE_STALE", "CHAT_SELECTION_CHANGED", "CHAT_CAPACITY", "SCENE_PLAN_INVALID", "SCENE_PLAN_CAPACITY", "SCENE_PLAN_REVIEW_REQUIRED", "SCENE_PLAN_STALE", "CHAT_INVALID_REQUEST", "CHAT_INVALID_KEY", "CHAT_REQUEST_CONFLICT", "CHAT_BUSY"].includes(data.error?.code); if (definiteRejection) retainedManualSceneSave.current = null; throw Error(data.error?.message || "First-draft save was not confirmed."); }
      const next = viewResponse(data.result, projectId, shotId), saved = savedManualSceneDraft(next, submitted);
      if (!saved) throw Error("The response did not confirm this exact operator-authored draft. No success is assumed.");
      if (!mounted.current || token !== sequence.current || controller.signal.aborted || selectionKey(selected.current) !== submitted.selectionKey) return;
      sceneEditFocus.current = [`${id}-turn-${next.turns.indexOf(saved)}-heading`]; currentView.current = next; setView(next); retainedManualSceneSave.current = null; setManualDraft(null); setUncertain(false); setNotice("Operator-authored draft saved, not approved. Check every source requirement and creative choice below. No model request or production action was run.");
    } catch (cause) { if (mounted.current && token === sequence.current) { submitted.readChecked = false; setUncertain(true); setError(controller.signal.aborted ? "Save outcome is uncertain. Keep this tab open and refresh saved status. The exact request is retained; no automatic retry." : cause instanceof Error ? cause.message : "First-draft save outcome is uncertain."); setNotice(definiteRejection ? "The server rejected this draft before saving it. Your local text remains. Refresh saved status before correcting or cancelling it; no automatic retry occurs." : ""); } }
    finally { window.clearTimeout(timer); if (mounted.current && token === sequence.current) { operation.current = null; active.current = false; setBusy(false); } }
  }

  async function saveSceneDraft(replay = false) {
    if (active.current || reading || running || disabledReason || !view || !sceneDraft) return;
    let retained = retainedSceneSave.current;
    if (replay) {
      if (!retained?.readChecked || retained.selectionKey !== selectionKey(selected.current)) return;
    } else {
      if (retained || uncertain || !view.sceneEditing?.available || !scene) return;
      const parent = view.turns.find(turn => turn.turnId === sceneDraft.turnId), proposal = parent?.sceneProposal;
      if (!proposal || !["ready", "approved"].includes(parent!.state) || proposal.proposalDigest !== sceneDraft.parentProposalDigest || proposal.binding.layoutVersion !== scene.layoutVersion || proposal.binding.sceneId !== scene.headingRecordId) return;
      try {
        validateScenePlanResponse(sceneDraft.response, proposal.input);
        if (JSON.stringify(sceneDraft.response) === JSON.stringify(proposal.response) || !sceneDraft.reason.trim() || sceneDraft.reason !== sceneDraft.reason.trim() || sceneDraft.reason.length > 600) throw Error("Make a change and describe the correction before saving.");
        const requestedAt = new Date().toISOString(), body = { action: "edit-scene", projectId, shotId, expectedRevision: view.revision, requestedAt, selection: selected.current, turnId: sceneDraft.turnId, parentProposalDigest: sceneDraft.parentProposalDigest, response: sceneDraft.response, reason: sceneDraft.reason };
        const serialized = JSON.stringify(body);
        if (new TextEncoder().encode(serialized).length > STUDIO_CHAT_EDIT_BODY_BYTES) throw Error("The complete edited draft exceeds the supported command envelope. Nothing was trimmed or sent.");
        retained = { key: crypto.randomUUID(), serialized, requestedAt, selectionKey: selectionKey(selected.current), draft: structuredClone(sceneDraft), readChecked: false };
        retainedSceneSave.current = retained;
      } catch (cause) { setError(cause instanceof Error ? cause.message : "The edited draft is invalid; nothing was sent."); return; }
    }
    if (!retained) return;
    const submitted = retained, token = ++sequence.current, controller = new AbortController();
    operation.current = controller; active.current = true; setBusy(true); setApproval(null); setError(""); setNotice(replay ? "Checking the retained exact save request. The same identity and bytes are used; no model request is made." : "Saving a new unapproved edited draft. The original remains intact; no model, native or media action is requested.");
    const timer = window.setTimeout(() => controller.abort(), 300_000);
    let definiteEditRejection = false;
    try {
      const response = await request(ENDPOINT, { method: "POST", cache: "no-store", credentials: "same-origin", redirect: "error", headers: { ...HEADERS, "Content-Type": "application/json", "Idempotency-Key": submitted.key, [STUDIO_CHAT_EDIT_HEADER]: "edit-scene" }, body: submitted.serialized, signal: controller.signal });
      const raw = await response.text(); if (new TextEncoder().encode(raw).length > MAX_RESPONSE) throw Error("Conversation response exceeded its safe limit.");
      const data = JSON.parse(raw);
      if (!response.ok || data.ok !== true) {
        definiteEditRejection = ["CHAT_REVISION_CONFLICT", "CHAT_SCENE_EDIT_UNAVAILABLE", "CHAT_SCENE_EDIT_PARENT", "CHAT_SCENE_STALE", "CHAT_SELECTION_CHANGED", "CHAT_CAPACITY", "CHAT_SCENE_EDIT_EXISTS", "SCENE_PLAN_INVALID", "SCENE_PLAN_CAPACITY", "CHAT_INVALID_REQUEST", "CHAT_INVALID_KEY", "CHAT_REQUEST_CONFLICT", "CHAT_BUSY"].includes(data.error?.code);
        if (definiteEditRejection) retainedSceneSave.current = null;
        throw Error(data.error?.message ?? "Edited-draft save was not confirmed.");
      }
      const next = viewResponse(data.result, projectId, shotId);
      const saved = savedSceneEdit(next, submitted);
      if (!saved) throw Error("The response did not confirm the exact edited descendant. No success is assumed.");
      if (!mounted.current || token !== sequence.current || controller.signal.aborted || selectionKey(selected.current) !== submitted.selectionKey) return;
      sceneEditFocus.current = [`${id}-turn-${next.turns.indexOf(saved)}-heading`];
      currentView.current = next; setView(next); retainedSceneSave.current = null; setSceneDraft(null); setUncertain(false);
      setNotice("Edited draft saved as a separate unapproved revision with local-operator provenance. Review it below; no execution or continuity approval was granted.");
    } catch (cause) {
      if (mounted.current && token === sequence.current) { submitted.readChecked = false; setUncertain(true); setError(controller.signal.aborted ? "Save outcome is uncertain. Keep this tab open and refresh saved status. The exact request is retained; no automatic retry." : cause instanceof Error ? cause.message : "Edited-draft save outcome is uncertain."); setNotice(definiteEditRejection ? "The server rejected this edit before saving it. Your local draft remains. Refresh saved status before correcting or cancelling it; no automatic retry occurs." : ""); }
    } finally { window.clearTimeout(timer); if (mounted.current && token === sequence.current) { active.current = false; operation.current = null; setBusy(false); } }
  }

  async function send(action: "message" | "reject" | "prepare" | "apply" | "apply-edit" | "generate" | "use-image" | "cancel-image" | "generate-video" | "use-video" | "plan-scene" | "approve-scene" | "save-scene-choice" | "generate-scene-treatment", turn?: StudioChatTurn, suggestionIndex?: number) {
    if (active.current || referenceBusy || hasPlanningDraft || (action === "cancel-image" ? cancellationReason : commonReason) || !view) return;
    if (action === "message" && !canSend) return;
    if (planningOnly && !["plan-scene", "generate-scene-treatment", "approve-scene", "save-scene-choice", "reject"].includes(action)) return;
    if (action === "plan-scene" && (!canPlanScene || !scene)) return;
    if (["approve-scene", "save-scene-choice"].includes(action) && (!turn?.sceneProposal || !scene || turn.sceneProposal.binding.layoutVersion !== scene.layoutVersion || turn.sceneProposal.binding.sceneId !== scene.headingRecordId || turn.state === "stale")) return;
    if (action === "approve-scene" && (turn?.state !== "ready" || approval !== `approve-scene:${turn.turnId}`)) return;
    if (action === "approve-scene" && turn?.sceneProposal) { const coverage = turn.sceneProposal.response.format === "studio-scene-baseline-plan-v1" ? supervisedPlanCoverage(turn.sceneProposal.response, turn.sceneProposal.input) : scenePlanCoverage(turn.sceneProposal.response, turn.sceneProposal.input); if (coverage.unassignedIds.length || coverage.blockingDecisionCount) return; }
    if (action === "plan-scene" && baselineAvailable) return;
    if (action === "generate-scene-treatment" && (treatmentReason || !turn?.sceneProposal || turn.sceneProposal.response.format !== "studio-scene-baseline-plan-v1" || !["ready", "approved"].includes(turn.state) || !scene || scene.layoutVersion !== turn.sceneProposal.binding.layoutVersion || scene.headingRecordId !== turn.sceneProposal.binding.sceneId || draft || approval)) return;
    if (action === "save-scene-choice" && (turn?.state !== "approved" || !Number.isSafeInteger(suggestionIndex) || approval !== `save-scene-choice:${turn.turnId}:${suggestionIndex}`)) return;
    if (action === "save-scene-choice" && (!turn?.sceneProposal?.response.suggestions[suggestionIndex!] || turn.sceneChoices?.some(choice => choice.suggestionIndex === suggestionIndex))) return;
    if ((action === "prepare" || action === "apply") && nativeActionDisabledReason) return;
    if (!["message", "plan-scene", "approve-scene", "save-scene-choice", "use-image", "use-video", "cancel-image"].includes(action) && !turn?.sceneProposal && (!turn || invalidated.includes(turn.turnId) || !matches(turn, selected.current,selectedDigest))) return;
    if (action === "cancel-image" && (!turn?.imageProposal || turn.imageOperation?.state !== "QUEUED")) return;
    if (action === "use-image" && (!turn?.imageOperation?.output || turn.state !== "completed" || !selected.current.compositionId)) return;
    if (action === "use-video" && (!turn?.videoOperation?.output || turn.state !== "completed" || !selected.current.compositionId)) return;
    if (action === "reject" && turn?.state !== "ready" && !(turn?.sceneProposal && turn.state === "stale")) return;
    if (action === "prepare" && (turn?.state !== "ready" || approval !== `prepare:${turn.turnId}`)) return;
    if (action === "apply" && (turn?.state !== "prepared" || approval !== `apply:${turn.turnId}`)) return;
    if (action === "apply-edit" && (turn?.state !== "ready" || !turn.editProposal || approval !== `apply-edit:${turn.turnId}`)) return;
    if (action === "generate" && (turn?.state !== "ready" || !turn.imageProposal || approval !== `generate:${turn.turnId}`)) return;
    if (action === "generate-video" && (turn?.state !== "ready" || !turn.videoProposal || approval !== `generate-video:${turn.turnId}` || !view.videoAvailability?.available)) return;
    const submittedKey = selectionKey(selected.current), token = ++sequence.current, controller = new AbortController();
    operation.current = controller; active.current = true; setBusy(true); setApproval(null); setError(""); setPolls(0);
    setNotice(action === "generate-video" ? "Submitting the explicitly approved single local video job. Its admitted attempt stays counted even if it fails or the outcome is unknown." : action === "use-video" ? "Admitting the qualified saved derivative as a Take only. No generation or timeline insertion was requested." : action === "message" ? "One local-model request started. No generation, edit or render is authorized." : action === "cancel-image" ? "Requesting cancellation of only this owned pending image. If it started running, it will not be interrupted." : action === "use-image" ? "Admitting only this saved image into the existing Take catalogue. No generation or insertion was requested." : action === "reject" ? "Recording rejection; no engine job or native edit was requested." : action === "generate" ? "Submitting the explicitly approved single-image plan. Only the real saved engine result can confirm completion." : action === "prepare" ? "Recording exact approved preparation. Apply remains separate." : "Applying the explicitly approved native change. Save and reopen verification must finish before success.");
    if (action === "apply-edit") setNotice("Submitting only the explicitly approved timeline edit. The canonical saved receipt must confirm the result; no render or media generation is requested.");
    if (action === "plan-scene") setNotice("Planning this exact reviewed scene with one local-model request. Nothing is generated, rendered or added to the timeline.");
    if (action === "generate-scene-treatment") setNotice("One explicit local request is creating optional treatment for this baseline. Requirements and the parent stay unchanged; its result needs separate review.");
    if (action === "approve-scene") setNotice("Recording planning approval only. This does not authorize execution or automatically save suggestions to continuity.");
    if (action === "save-scene-choice") setNotice("Saving this separately approved production choice with its proposal provenance. The original script stays unchanged.");
    const timer = window.setTimeout(() => controller.abort(), 300_000);
    try {
      const body = { action, projectId, shotId, expectedRevision: view.revision, requestedAt: new Date().toISOString(), selection: selected.current, ...(action === "message" ? { text: draft.trim() } : action === "plan-scene" ? { text: draft.trim() || "Plan this reviewed scene as a practical production proposal, preserving all source requirements and separating optional creative choices.", scene: { layoutVersion: scene!.layoutVersion, headingRecordId: scene!.headingRecordId }, previousTurnId } : { turnId: turn!.turnId, ...(action === "generate-scene-treatment" ? { parentProposalDigest: turn!.sceneProposal!.proposalDigest } : {}), ...(["prepare", "apply", "apply-edit", "generate", "generate-video", "approve-scene", "save-scene-choice"].includes(action) ? { approved: true } : {}), ...(action === "save-scene-choice" ? { suggestionIndex } : {}) }) };
      const response = await request(ENDPOINT, { method: "POST", cache: "no-store", credentials: "same-origin", headers: { ...HEADERS, "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify(body), signal: controller.signal });
      const raw = await response.text(); if (new TextEncoder().encode(raw).length > MAX_RESPONSE) throw Error("Conversation response exceeded its safe limit.");
      const data = JSON.parse(raw); if (!response.ok || data.ok !== true) throw Error(data.error?.message ?? "Request outcome was not confirmed. Read saved status before another explicit action.");
      const next = viewResponse(data.result, projectId, shotId);
      if (!mounted.current || token !== sequence.current || controller.signal.aborted || selectionKey(selected.current) !== submittedKey) return;
      currentView.current = next; setView(next); setUncertain(false);
      if (action === "use-image") { const takeId = next.turns.find(t => t.turnId === turn?.turnId)?.imageOperation?.output?.takeId; if (takeId) window.setTimeout(() => onUseImage?.(takeId), 0); }
      if (action === "use-video") { const output = next.turns.find(t => t.turnId === turn?.turnId)?.videoOperation?.output; if (output?.takeId) window.setTimeout(() => onUseVideo?.(output.takeId!, output.duration), 0); }
      if (action === "message" || action === "plan-scene") { setDraft(""); setPreviousTurnId(null); }
      if (["prepare", "apply", "generate", "generate-video"].includes(action)) onCanonicalStateChanged();
      setNotice(action === "use-video" ? "The saved video Take is available in the existing placement controls, at its qualified duration. Nothing was inserted." : action === "generate-video" ? "Video operation recorded. Only its actual saved status establishes completion; creative quality needs review." : action === "cancel-image" ? "Pending-only cancellation was checked. The actual saved status is shown below. Running jobs and unrelated work were not interrupted." : action === "use-image" ? "The saved image Take is available for the existing insertion controls. No generation was submitted." : action === "reject" ? "Rejection recorded. No engine job or native change was submitted." : action === "generate" ? "Image operation recorded. Its actual saved status is shown below; the original is retained." : action === "prepare" ? "Exact preparation saved. Review and approve Apply separately." : action === "apply" ? "Native operation recorded. Its actual saved status is shown below; no render or Take replacement was requested." : "Conversation saved. Proposed actions still need explicit review.");
      if (action === "apply-edit") setNotice("The timeline operation response was recorded. Its canonical saved result is shown below; no export or media generation was requested.");
      if (action === "plan-scene") setNotice("Scene plan saved for your review. Exact source coverage is shown separately from model interpretation; no production action was run.");
      if (action === "approve-scene") setNotice("Planning approval saved. Optional production choices still require a separate explicit save; execution remains unauthorized.");
      if (action === "save-scene-choice") setNotice("Production choice saved with user-approval provenance. Refresh the source/continuity panel to see its updated saved version. The script was not rewritten.");
    } catch (cause) {
      if (mounted.current && token === sequence.current) { setUncertain(true); setNotice(""); setError(controller.signal.aborted ? "Request interrupted. Any admitted model attempt remains counted. Refresh saved status; no automatic retry." : cause instanceof SyntaxError || cause instanceof TypeError ? "The server response could not be read or verified. The outcome is uncertain. Refresh saved status; no automatic retry." : cause instanceof Error ? cause.message : "Outcome unconfirmed; no automatic retry."); }
    } finally { window.clearTimeout(timer); if (mounted.current && token === sequence.current) { operation.current = null; active.current = false; setBusy(false); } }
  }
  function cancel() {
    sequence.current++; operation.current?.abort(); operation.current = null; active.current = false;
    setBusy(false); setApproval(null); setUncertain(true);
    setNotice("Stopped waiting. Admitted attempts remain counted. This does not cancel an admitted image/video job or native edit. Refresh saved status; nothing is retried automatically.");
  }
  return <section className={`${styles.panel} ${planningOnly ? styles.fullConversation : ""}`} aria-labelledby={`${id}-heading`}>
    <header className={styles.header}><div><h4 id={`${id}-heading`}>Creative chat</h4><p>{view?.projectName || projectName}</p></div><button type="button" disabled={busy || reading || referenceBusy} aria-describedby={`${id}-refresh-reason`} onClick={() => { setApproval(null); setPolls(0); void load(); }}>Refresh conversation</button></header>
    <p id={`${id}-refresh-reason`} className={styles.note}>Reads saved conversation and operation results only; never retries an action.</p>
    {!planningOnly && <div className={styles.modeChoice} aria-label="Conversation task"><button type="button" aria-pressed={mode === "general"} disabled={!!commonReason || !!draft || !!approval || hasPlanningDraft} onClick={() => { if (!commonReason && !draft && !approval && !hasPlanningDraft) { setMode("general"); setPreviousTurnId(null); } }}>Creative conversation</button><button type="button" aria-pressed={mode === "scene"} disabled={!!commonReason || !!draft || !!approval || hasPlanningDraft} onClick={() => { if (!commonReason && !draft && !approval && !hasPlanningDraft) setMode("scene"); }}>Plan a reviewed scene</button></div>}
    {mode === "scene" && <section className={styles.sceneSelection} aria-label="Reviewed scene selection">
      <label htmlFor={`${id}-scene`}>Choose a reviewed scene<select id={`${id}-scene`} aria-label="Reviewed scene" value={sceneKey} disabled={!!commonReason || !!draft || !!approval || hasPlanningDraft} onChange={event => { if (!commonReason && !draft && !approval && !hasPlanningDraft) { setSceneKey(event.target.value); setPreviousTurnId(null); } }}><option value="">Choose a saved reviewed scene</option>{view?.scenePlanning?.scenes.map(item => <option key={`${item.layoutVersion}:${item.headingRecordId}`} value={`${item.layoutVersion}:${item.headingRecordId}`}>{item.label}</option>)}</select></label>
      {resumeCoverage && resumePlan && resumeScene && <section aria-label="Continue saved scene review">
        <h5>Continue your saved draft · {resumeScene.label}</h5>
        <p>{resumeCoverage.assignedIds.length} of {resumeCoverage.requiredIds.length} requirements have a saved treatment. {resumeCoverage.untreatedIds.length ? `${resumeCoverage.untreatedIds.length} still need treatment.` : "All have a treatment. Review the choices and any open questions before approval."}</p>
        {showTreatmentLimitHelp && <p id={`${id}-treatment-limit-help`} className={styles.note}>All {SCENE_PLAN_LIMITS.shots} treatment slots are in use. Go to the next untreated requirement to select its scene. If an existing treatment covers it, choose <strong>Edit a separate draft</strong> on the latest plan, open that shot’s source requirements, and select the whole requirement. Otherwise leave it untreated.</p>}
        {nextRow && <button type="button" aria-describedby={showTreatmentLimitHelp ? `${id}-treatment-limit-help` : undefined} disabled={!!commonReason || !!draft || !!approval || hasPlanningDraft} onClick={() => {
          if (commonReason || draft || approval || hasPlanningDraft) return;
          setSceneKey(`${resumeScene.layoutVersion}:${resumeScene.headingRecordId}`); setPreviousTurnId(null);
          document.getElementById(`${id}-turn-${resumeIndex}-work-${nextRow.id}`)?.focus();
        }}>Go to next untreated requirement · {resumeCoverage.requiredIds.indexOf(nextRow.requiredWorkId) + 1}</button>}
      </section>}
      <p>{baselineAvailable ? "Reviewed scene → required work → baseline coverage → optional treatment → review and revise → approve for planning." : "Choose reviewed scene → write a draft → inspect shots, assets and source coverage → reject or approve. Saving a production choice remains separate."}</p>
      <p className={styles.note}>Prepare or correct the source in Script &amp; continuity planning, then refresh this conversation explicitly. A reviewed structure is not proof of complete script meaning.</p>
      {view?.scenePlanning?.reason && <p role="status" className={styles.error}>{view.scenePlanning.reason}</p>}
      {!!view?.scenePlanning?.unassigned.length && <details className={styles.disclosure}><summary>Source not assigned to a reviewed scene ({view.scenePlanning.unassigned.length})</summary><p>No material below has been silently discarded. Review its source layout before treating this as a complete production plan.</p>{view.scenePlanning.unassigned.map(item => <blockquote key={item.id}>{item.text}</blockquote>)}</details>}
      <p id={`${id}-scene-allowance`} role="status" className={styles.note}>{baselineAvailable ? `Optional treatment: ${treatmentAi?.model || "not configured"} · ${treatmentPolicyKnown ? `${treatmentPolicy!.used}/${treatmentPolicy!.maximum} attempts used; ${treatmentPolicy!.remaining} remaining. No automatic renewal.` : "no allowance assumed"}. Automatic AI planning remains off.` : `Scene planner: ${sceneAi?.model || "unavailable"} · ${sceneAllowance}`}</p>
      <p className={styles.note}>Saved-draft editing: {view?.sceneEditing?.available ? "available without an AI request. Edits save a separate unapproved revision." : view?.sceneEditing?.reason || "not available in this runtime."}</p>
      <p id={`${id}-manual-reason`} className={styles.note}>{manualReason || "Open a blank draft using this exact reviewed scene. You write the plan; opening saves nothing. Saving creates an unapproved draft without an AI request or allowance use. It will still need review."}</p>
      {baselineAvailable && <section aria-label="Create source baseline"><p id={`${id}-baseline-reason`} className={styles.note}>{manualReason || "Create and save a baseline from every whole requirement in this reviewed scene. It uses no model request or allowance. Treatments and approval remain separate."}</p><button id={`${id}-baseline-create`} type="button" disabled={!!manualReason} aria-describedby={`${id}-baseline-reason`} onClick={() => void createBaseline()}>Create baseline without AI</button></section>}
      <button id={`${id}-manual-create`} type="button" disabled={!!manualReason} aria-describedby={`${id}-manual-reason`} onClick={() => void prepareManualSceneDraft()}>Create reviewed draft</button>
      {previousTurnId && <p className={styles.note}>Follow-up to the selected saved proposal, not a new source interpretation. Rejected proposals cannot be selected. <button type="button" disabled={!!commonReason} onClick={() => setPreviousTurnId(null)}>Clear follow-up reference</button></p>}
      <p className={styles.note}>Planning approval never generates assets, opens native applications, edits the timeline or spends media-generation allowance.</p>
    </section>}
    {mode === "general" && <>
    <div className={styles.context} aria-label="Selected timeline target"><strong>{selection.layerId && layerName ? `Timeline layer: ${layerName}` : "No timeline layer selected"}</strong>{selection.layerId && layerType && <span>Layer type: {layerType}</span>}{selection.editorial && <span>Saved working-copy revision {selection.editorial.expectedRevision} · composition revision {selection.editorial.expectedCompositionRevision}</span>}<span>Select an eligible saved layer for one title-text, audio-gain or exact timeline-move proposal. Sending a message does not apply an edit.</span></div>
    <div className={styles.context} aria-label="Selected Blender target"><strong>{sourceName || "No Blender source selected · not needed for timeline editing or image creation"}</strong>{materialName && <span>Material: {materialName}</span>}{onChooseSource && <button type="button" onClick={onChooseSource}>Choose source / material</button>}</div>
    {onSelectImage && view?.savedImages && <details className={styles.disclosure}><summary>Reference image — choose or import</summary><label htmlFor={`${id}-image`}>Saved project image</label><select id={`${id}-image`} disabled={!!commonReason} value={selection.image ? `${selection.image.assetId}:${selection.image.version}:${selection.image.contentHash}` : ""} onChange={event => { const image = view.savedImages?.find(item => `${item.assetId}:${item.version}:${item.contentHash}` === event.target.value); onSelectImage(image ? { assetId: image.assetId, version: image.version, contentHash: image.contentHash } : null); }}><option value="">No image selected</option>{view.savedImages.map(image => <option key={`${image.assetId}:${image.version}`} value={`${image.assetId}:${image.version}:${image.contentHash}`}>{image.label} · v{image.version}</option>)}</select>
      {!view.savedImages.length && <p>No saved reference pictures yet. Import one below to use it in this shot.</p>}
      <ReferenceImageImport key={id} id={id + "-import"} projectId={projectId} disabled={!!commonReason || !!draft || !!approval || hasPlanningDraft}
        canCheck={!disabledReason && !busy && !running && !reading && !draft && !approval && !hasPlanningDraft}
        request={request} onBusy={setReferenceBusy} onRead={async image => {
          const next = await load();
          if (!next || !mounted.current || next.projectId !== projectId || next.shotId !== shotId || contextKey !== selectionKey(selected.current)) return false;
          if (image) {
            if (!next.savedImages?.some(item => item.assetId === image.assetId && item.version === image.version && item.contentHash === image.contentHash)) return false;
            onSelectImage(image);
          }
          return true;
        }}/>
    </details>}
    {selection.image && <p className={styles.note}>One saved image is explicitly selected for generative variation or a short video · version {selection.image.version}. {onSelectImage && <button type="button" disabled={!!commonReason} onClick={() => onSelectImage(null)}>Clear image reference</button>}</p>}
    </>}
    <details className={styles.disclosure}><summary>Context shared with the local model</summary>{mode === "scene" ? <><p>The selected saved reviewed scene supplies exact script passages next to their existing source IDs and reviewed structure, relevant saved continuity with origin, available asset references and actual tool limitations. Your instruction and an explicitly chosen previous proposal may also be included. Scene selection does not reclassify or rewrite the original.</p><p>Model: {sceneAi?.model || "not available"}. No unrelated files, private paths, cloud fallback or automatic tool execution. If the complete selected scene cannot fit, planning is unavailable; it is not silently shortened.</p></> : <><p>Only the selected project/source/material names, current colour, selected saved timeline layer and supported values, selected image dimensions/version, bounded recent conversation and relevant recorded operation references are shared. No .blend files, image pixels, textures, private paths, unrelated projects or arbitrary files. No cloud fallback.</p><p>Model: {view?.materialAi?.model || "not available"}. Your messages are retained locally. Unsupported creative requests are plans, not generated assets. Timeline proposals support one title-text change, one audio-gain change or one exact layer move, not unrestricted editing.</p></>}</details>
    <p id={`${id}-allowance`} className={styles.note} role="status">{mode === "scene" && baselineAvailable ? "Automatic scene planning: Off. Studio creates baseline coverage from your reviewed source. Optional AI treatment can be requested explicitly and always requires review." : <>Creative chat AI: {allowance} Image and video jobs are separately approved and counted.</>}</p>
    {view?.videoAvailability && <p id={`${id}-video-allowance`} className={styles.note} role="status">Local video: {view.videoAvailability.maximumJobs === null ? "allowance not configured" : view.videoAvailability.used === null ? "retained allowance could not be verified" : `${view.videoAvailability.used}/${view.videoAvailability.maximumJobs} admitted · ${view.videoAvailability.remaining} remaining · no automatic renewal`}. {view.videoAvailability.available ? "An explicitly approved plan is required." : view.videoAvailability.reason || "Unavailable; no new proposal can execute."} Failed or ambiguous admitted jobs remain counted. No automatic retry or cloud fallback.</p>}
    <div className={styles.transcript} aria-label={mode === "scene" && manualDraft ? "Scene plan draft and saved project conversation" : "Saved project conversation"} tabIndex={0}>
      {/* Keep the potentially long unsaved first draft inside the same bounded
          scroll region as saved-plan edits; it must not overflow the panel. */}
      {mode === "scene" && manualDraft && <div className={styles.turn}><ScenePlanDraftEditor context={manualDraft.context} draft={manualDraft} prefix={`${id}-manual-editor`} blockedReason={manualSaveBlocked} canCancel={!commonReason && !retainedManualSceneSave.current} onChange={next => { if (!manualSaveBlocked) setManualDraft(next); }} onSave={() => void saveManualSceneDraft()} onCancel={() => { if (!commonReason && !retainedManualSceneSave.current) { sceneEditFocus.current = [`${id}-manual-create`, `${id}-scene`]; setManualDraft(null); setNotice("Unsaved first draft cancelled. No plan, approval, source change or model request was saved."); } }}/></div>}
      {!view?.turns.length && <p className={styles.empty}>{mode === "scene" ? baselineAvailable ? "No saved baseline yet. Choose a reviewed scene and create its baseline without AI. Optional treatments still require review." : "No saved planning draft yet. Choose a reviewed scene and create a draft without an AI request. Model-generated plans, when available, still require your review." : "Select a timeline layer to request a title-text, audio-gain or exact move proposal. You can also discuss this project, describe an image, or choose a native source for a material-colour change."}</p>}
      {view?.turns.map((turn, index) => {
        const stale = invalidated.includes(turn.turnId) || (!!turn.proposal || !!turn.imageProposal || !!turn.videoProposal || !!turn.editProposal) && !matches(turn, selection,selectedDigest);
        const nativeBlocked = !!turn.proposal && !!nativeActionDisabledReason;
        const videoBlocked = !!turn.videoProposal && !view.videoAvailability?.available;
        const actionReason = commonReason || (planningOnly ? "Use the editing workspace for native, timeline or media execution. This view is planning only." : nativeBlocked ? nativeActionDisabledReason! : !selectedDigest?"Checking exact selection identity. No approval is available until it is verified.":stale ? "Selection or saved revision changed. Request a fresh proposal; nothing will be retargeted or rebased." : turn.editProposal ? "Review this selected layer, exact saved revision and before/after values. Approval saves only this one editorial change through the existing history. Export remains separate." : turn.videoProposal ? videoBlocked ? view.videoAvailability?.reason || "Video execution is unavailable." : "Review this exact saved image, motion prompt, camera instruction, fixed settings and allowance. Approval admits one local video job; Take admission and placement remain separate." : turn.imageProposal ? "Review this exact prompt, image reference, model and settings. Approval submits one local image job; composition placement is separate." : "Review this exact source, material and colour. Rendering and Take replacement remain separate.");
        const binding = `${id}-turn-${index}`, operationResult = turn.operation;
        const planBaseline = turn.sceneProposal?.response.format === "studio-scene-baseline-plan-v1" ? scenePlanBaselineDisplay(turn.sceneProposal) : undefined;
        const canStartTreatment = turn === resumeTurn && turn.state === "ready" && !!resumeCoverage?.untreatedIds.length &&
          !!scene && scene === resumeScene && !stale && !commonReason && !approval && !draft && !hasPlanningDraft && !!view.sceneEditing?.available &&
          turn.sceneProposal!.response.shots.length < SCENE_PLAN_LIMITS.shots && view.turns.length < STUDIO_CHAT_LIMITS.turns && view.revision < STUDIO_CHAT_LIMITS.revisions;
        function openEditedDraft(workId?: string) {
          const parent = turn.sceneProposal;
          if (!parent || active.current || commonReason || draft || hasPlanningDraft || !view?.sceneEditing?.available || !["ready", "approved"].includes(turn.state) || !scene || scene.layoutVersion !== parent.binding.layoutVersion || scene.headingRecordId !== parent.binding.sceneId) return;
          const response = structuredClone(parent.response);
          let treatmentEntry: ScenePlanDraft["treatmentEntry"];
          if (workId !== undefined) {
            const row = planBaseline?.coverageItems.find(item => item.requiredWorkId === workId);
            if (!canStartTreatment || !row || !resumeCoverage?.untreatedIds.includes(workId) || retainedSceneSave.current || retainedManualSceneSave.current || retainedBaselineSave.current) return;
            treatmentEntry = { shotIndex: response.shots.length, rowId: row.id };
            response.shots.push({ purpose: "", description: "", sourceIds: [...row.source.recordIds], assetIndexes: [] });
          }
          setApproval(null); setSceneDraft({ turnId: turn.turnId, parentProposalDigest: parent.proposalDigest, response, reason: "", treatmentEntry });
          setNotice(treatmentEntry ? "Write a treatment for the selected requirement. Its source is already linked. Nothing has been saved or approved." : "Editing a separate local draft. Save records the changes; approval stays separate.");
          if (!treatmentEntry) window.setTimeout(() => document.getElementById(`${binding}-editor-summary`)?.focus(), 0);
        }
        const imagePlan = turn.imageProposal, imageResult = turn.imageOperation, imageOutput = imageResult?.state === "COMPLETED" ? imageResult.output : null;
        const videoPlan = turn.videoProposal, videoResult = turn.videoOperation, videoOutput = videoResult?.state === "COMPLETED" ? videoResult.output : null;
        const editPlan = turn.editProposal, editResult = turn.editOperation;
        const editVerified = turn.state === "completed" && editPlan && editResult;
        const editStale = turn.state === "stale" && !!editPlan && !editResult;
        const action = editPlan ? "apply-edit" : videoPlan ? "generate-video" : imagePlan ? "generate" : turn.state === "ready" ? "prepare" : "apply";
        const imageSelected = imageOutput && selection.image?.assetId === imageOutput.assetId && selection.image.version === imageOutput.version && selection.image.contentHash === imageOutput.contentHash;
        const nativeVerified = turn.state === "completed" && operationResult?.output && operationResult.reopened && operationResult.onlyIntendedChange;
        return <article className={styles.turn} key={turn.turnId}>
          <div className={styles.user}><span className={styles.role}>You</span><p>{turn.userText}</p></div>
          <div className={styles.assistant}><span className={styles.role}>Studio · {stale && ["ready", "prepared"].includes(turn.state) ? "selection changed" : videoOutput ? "video execution completed" : imageOutput ? "image execution completed" : turn.state}</span>{(imagePlan || videoPlan) && <p className={styles.note}>Recorded planning message — not a review of the generated result.</p>}<p>{editVerified ? `The approved timeline edit was saved at working-copy revision ${editResult.appliedRevision}. The saved receipt below records this result and the current layer state.` : editStale ? "This proposal no longer matches the saved revision or selected layer. Refresh the editor’s saved composition, select the intended layer and request a new proposal. No edit was applied by this stale proposal; it will not be automatically retried, retargeted or rebased." : turn.assistantText || (turn.state === "pending" ? "Recorded request is in progress; no answer or action has been assumed." : "No assistant text was recorded.")}</p>
            {(editVerified || editStale) && turn.assistantText && <details className={styles.disclosure}><summary>Original planning message · before approval</summary><p>{turn.assistantText}</p></details>}
            {turn.error && <p role="status" className={styles.error}>{turn.error}</p>}
            {turn.sceneProposal && sceneDraft?.turnId === turn.turnId && <ScenePlanDraftEditor proposal={turn.sceneProposal} requiredBaseline={planBaseline} draft={sceneDraft} prefix={`${binding}-editor`} canCancel={!commonReason && !retainedSceneSave.current} blockedReason={commonReason || (retainedSceneSave.current ? "Resolve the retained save before changing or cancelling this draft." : !view.sceneEditing?.available ? view.sceneEditing?.reason || "Draft editing is unavailable." : !["ready", "approved"].includes(turn.state) || !view.scenePlanning?.scenes.some(item => item.layoutVersion === turn.sceneProposal!.binding.layoutVersion && item.headingRecordId === turn.sceneProposal!.binding.sceneId) ? "The saved parent or source changed. Cancel this local draft and review current history; it cannot be rebound automatically." : null)} onChange={next => { if (!commonReason && !retainedSceneSave.current) setSceneDraft(next); }} onSave={() => void saveSceneDraft()} onCancel={() => { if (!commonReason && !retainedSceneSave.current) { sceneEditFocus.current = [...(sceneDraft.treatmentEntry ? [`${binding}-write-${sceneDraft.treatmentEntry.rowId}`] : []), `${binding}-edit`, `${binding}-heading`]; setSceneDraft(null); setNotice("Draft changes cancelled. The saved plan is unchanged."); } }}/>}
            {turn.sceneProposal && <ReviewedScenePlanCard proposal={turn.sceneProposal} baseline={planBaseline} treatmentReason={approval ? "Clear the current approval checkbox before requesting another treatment." : treatmentReason} onGenerateTreatment={planBaseline ? () => void send("generate-scene-treatment", turn) : undefined} state={turn.state} choices={turn.sceneChoices || []} prefix={binding}
              stale={turn.state === "stale" || !view.scenePlanning?.scenes.some(item => item.layoutVersion === turn.sceneProposal!.binding.layoutVersion && item.headingRecordId === turn.sceneProposal!.binding.sceneId)}
              blockedReason={commonReason || (hasPlanningDraft ? "Save or cancel the planning draft before reviewing a saved proposal." : draft ? "Send or discard the current message draft before reviewing a saved proposal." : null)}
              editAvailable={view.sceneEditing?.available === true} editUnavailableReason={view.sceneEditing?.reason || "Saved-draft editing is not enabled in this runtime."}
              selectionMatches={!!scene && scene.layoutVersion === turn.sceneProposal.binding.layoutVersion && scene.headingRecordId === turn.sceneProposal.binding.sceneId}
              approvalChecked={approval === `approve-scene:${turn.turnId}`} choiceApproval={approval?.startsWith(`save-scene-choice:${turn.turnId}:`) ? Number(approval.split(":").at(-1)) : null}
              onApproval={checked => setApproval(checked ? `approve-scene:${turn.turnId}` : null)} onChoiceApproval={(index, checked) => setApproval(checked ? `save-scene-choice:${turn.turnId}:${index}` : null)}
              onApprove={() => void send("approve-scene", turn)} onReject={() => void send("reject", turn)} onSaveChoice={index => void send("save-scene-choice", turn, index)}
              onEdit={openEditedDraft} allowRequirementEntry={canStartTreatment}
              onFollowUp={() => { if (!commonReason && !draft && !hasPlanningDraft && turn.state !== "rejected" && turn.state !== "stale") { setMode("scene"); setSceneKey(`${turn.sceneProposal!.binding.layoutVersion}:${turn.sceneProposal!.binding.sceneId}`); setPreviousTurnId(turn.turnId); setApproval(null); setNotice("The saved proposal is explicitly selected for a follow-up. Write the requested change; no model request has started."); } }}/>}
            {editPlan && <div className={styles.proposal} aria-label="Exact timeline edit proposal"><strong>{editPlan.layerName} · {editPlan.layerType}</strong><p>One saved-layer edit · working-copy revision {editPlan.expectedRevision} · composition revision {editPlan.expectedCompositionRevision}</p><dl className={styles.editValues}><dt>Before</dt><dd>{editPlan.before}</dd><dt>Proposed</dt><dd>{editPlan.after}</dd></dl><p>Preserved: {editPlan.preserved.join(" · ")}</p><p>Nothing is applied by this review. This does not render, replace a Take or change any existing MP4.</p></div>}
            {editResult && <div className={styles.result} aria-label="Canonical saved timeline result"><strong>Timeline edit saved · revision {editResult.appliedRevision}</strong><p>{editResult.before} → {editResult.after}</p><p>Composition revision {editResult.appliedCompositionRevision}. {editResult.currentMatchesApplied ? "This layer still matches the saved result." : `Historical saved result; the current working-copy revision is ${editResult.currentRevision}. Undo or later edits do not erase this receipt.`}</p><p>The editor reloads validated saved instructions when idle. Use its existing Undo/Redo controls. Existing MP4 outputs are historical; a new export is a separate action.</p></div>}
            {turn.proposal && <div className={styles.proposal}><strong>{turn.proposal.source.label} · v{turn.proposal.source.version}</strong><p>{turn.proposal.material.name}</p><div className={styles.swatches}><span><i style={{ backgroundColor: turn.proposal.currentColourSrgb }} aria-hidden="true"/>Before {turn.proposal.currentColourSrgb}</span><span><i style={{ backgroundColor: turn.proposal.colourSrgb }} aria-hidden="true"/>Proposed {turn.proposal.colourSrgb}</span></div><p>{turn.proposal.explanation}</p></div>}
            {videoPlan && <div className={styles.proposal}><strong>One short image-to-video clip · exact generation plan</strong><p>Source: {videoPlan.inputLabel} · v{videoPlan.inputImage.version}. The original is retained.</p><SavedImagePreview projectId={projectId} output={{ ...videoPlan.inputImage, width: 512, height: 512 }} request={request}/><p>Motion: {videoPlan.settings.prompt}</p><p>Camera instruction: {videoPlan.settings.cameraInstruction}</p><p>Negative prompt: {videoPlan.negativePrompt || "None"}</p><p>512 × 512 · 81 frames at 24 fps · 3.375 seconds · silent · one output. Seed {videoPlan.settings.seed} · 20 steps · guidance 5 · denoise 1.</p><p>Editorial copy: 84 frames at 25 fps · 3.36 seconds (15 ms shorter). Frame resampling may duplicate frames; it adds no generated motion. Colour is numerically converted from BT.601 limited to BT.709 limited. SDR BT.709 primaries and transfer are assumed, not measured or recovered. The native clip is retained. No crop or stretch; timeline fit/padding is separate.</p><p>Destination: {view.projectName} · shot {videoPlan.shotId}. This plan recorded {videoPlan.allowance.used}/{videoPlan.allowance.maximum} admitted jobs and {videoPlan.allowance.remaining} remaining; current allowance is checked again on submission.</p><p>Flat generated video, not editable geometry or animation keys. Appearance and camera instructions may not be achieved. Object shape, framing and unrelated pixels may change; a protected white screen is not guaranteed.</p><details className={styles.disclosure}><summary>Exact video models and workflow</summary><p>Engine: {videoPlan.engineId} · template {videoPlan.templateId}</p>{videoPlan.models.map(model => <p key={model.role}>{model.role}: {model.name} · SHA-256 {model.sha256}</p>)}<p>Sampler uni_pc · scheduler simple · model sampling shift 8</p><p>Workflow digest: {videoPlan.workflowDigest}</p><p>Engine configuration digest: {videoPlan.engineConfigDigest}</p><p>Source SHA-256: {videoPlan.inputImage.contentHash}</p><p>Proposal: {videoPlan.proposalId} · digest {videoPlan.proposalDigest}</p></details></div>}
            {videoResult && <div className={styles.result}><strong>{videoOutput ? "Video asset validated and saved" : `Video job: ${videoResult.state}`}</strong>{videoResult.error && <p role="status">{videoResult.error}</p>}{["QUEUED", "RUNNING"].includes(videoResult.state) && <p>Only the engine’s actual saved state is shown. No completion percentage is inferred. There is no automatic retry or global interrupt.</p>}{videoOutput && <><p>The native MP4 and qualified 25 fps editorial derivative are retained. Technical qualification is not creative approval.</p><p><strong>Creative result: NOT REVIEWED by Studio.</strong> Play the actual clip and check motion, subject consistency and the requested action.</p><SavedVideoPreview projectId={projectId} output={videoOutput} request={request}/><p>{videoOutput.label} · editorial v2 · 84 frames / 25 fps · 3.36 seconds · silent.</p>{onUseVideo && <><p id={`${binding}-video-use`}>{commonReason || (!selection.compositionId ? "Choose a composition first." : "Explicitly admit this saved derivative as a Take, then use the existing placement controls. Nothing is inserted automatically.")}</p><button type="button" disabled={!!commonReason || !selection.compositionId} aria-describedby={`${binding}-video-use`} onClick={() => videoOutput.takeId ? onUseVideo(videoOutput.takeId, videoOutput.duration) : void send("use-video", turn)}>{videoOutput.takeId ? "Open video placement controls" : "Use video as Take"}</button></>}</>}<details className={styles.disclosure}><summary>Video provenance</summary><p>Canonical job: {videoResult.jobId} · engine job: {videoResult.engineJobId || "not confirmed"}</p><p>Workflow artifact SHA-256: {videoResult.workflowArtifactHash || "not available"}</p><p>Input: {videoResult.inputImage.assetId} · v{videoResult.inputImage.version} · {videoResult.inputImage.contentHash}</p>{videoOutput && <><p>Native: {videoOutput.native.assetId} · v1 · SHA-256 {videoOutput.native.contentHash}</p><p>Editorial: {videoOutput.assetId} · v2 · SHA-256 {videoOutput.contentHash}</p></>}</details></div>}
            {imagePlan && <div className={styles.proposal}><strong>{imagePlan.settings.operation === "image-to-image" ? "Reference-based GENERATIVE VARIATION" : "New image"} · exact generation plan</strong><p>{imagePlan.settings.prompt}</p><p>Negative prompt: {imagePlan.settings.negativePrompt || "None"}</p><p>{imagePlan.settings.width} × {imagePlan.settings.height} · 1 image · seed {imagePlan.settings.seed} (fixed) · {imagePlan.settings.steps} steps · guidance {imagePlan.settings.cfg} · denoise {imagePlan.settings.denoise}</p><p>Model: {imagePlan.modelId} · Configured local engine: {imagePlan.engineId}. Connection is checked on explicit submission; this plan is not an online-readiness check.</p><p>Destination: {view.projectName}. {imagePlan.inputImage ? `Input: explicitly selected image version ${imagePlan.inputImage.version}. Original retained; a linked derivative will be saved.` : "No input image or Blender source required."}</p>{imagePlan.inputImage && <p>This is generative variation, not precise image editing. Requested colours may not be achieved; object shape, composition, lighting and unrelated pixels may change.</p>}</div>}
            {imageResult && <div className={styles.result}>
              <strong>{imageOutput ? "Asset validated and saved" : `Image job: ${imageResult.state}`}</strong>{imageResult.error && <p role="status">{imageResult.error}</p>}
              {imageResult.state === "QUEUED" && <><p id={`${binding}-cancel`}>{cancellationReason || "Cancel only this owned pending image. If it has started running, cancellation will not interrupt it or any unrelated job."}</p><button type="button" disabled={!!cancellationReason} aria-describedby={`${binding}-cancel`} onClick={() => void send("cancel-image", turn)}>Cancel owned pending image</button></>}
              {imageResult.state === "RUNNING" && <p>This image is running. Safe cancellation cannot interrupt running work; no global interrupt or queue-clear control is offered.</p>}
              {imageOutput && <><p>Engine execution completed. The PNG was validated and saved as a project asset.</p><p><strong>Creative result: NOT REVIEWED by Studio.</strong> Inspect whether the requested change was achieved. Technical completion does not establish visual compliance.</p><SavedImagePreview projectId={projectId} output={imageOutput} request={request}/>
                <p>{imageOutput.label} · version {imageOutput.version}. {imageResult.inputImage ? `Generative variation of selected image version ${imageResult.inputImage.version}; the parent remains available above.` : "Original generated image retained."}</p>
                <p>Flat PNG image. Retained workflow/settings are generation sources, not object layers or a native Blender scene.</p>
                <div className={styles.buttonRow}>{onSelectImage && <button type="button" disabled={!!commonReason || !!imageSelected} onClick={() => onSelectImage({ assetId: imageOutput.assetId, version: imageOutput.version, contentHash: imageOutput.contentHash })}>{imageSelected ? "Selected variation reference" : "Select as variation reference"}</button>}
                  {onUseImage && <button type="button" disabled={!!commonReason || !selection.compositionId} onClick={() => imageOutput.takeId ? onUseImage(imageOutput.takeId) : void send("use-image", turn)}>Use in composition</button>}
                </div></>}
            </div>}
            {operationResult && <div className={styles.result}><strong>{nativeVerified ? "Saved and reopened native version" : `Native operation: ${operationResult.state}`}</strong><p>{operationResult.materialName}: {operationResult.before} → {operationResult.after}</p>{nativeVerified && <p>{turn.proposal?.source.label || "Selected native source"} · version {operationResult.output!.version}. Independent verification: only the intended property changed.</p>}<p>No render or timeline Take replacement is implied.</p></div>}
            {!planningOnly && !turn.sceneProposal && ["ready", "prepared"].includes(turn.state) && <div className={styles.actions}><p id={`${binding}-reason`}>{actionReason}</p>{!stale && <><label className={styles.check} htmlFor={`${binding}-approve`}><input id={`${binding}-approve`} type="checkbox" checked={approval === `${action}:${turn.turnId}`} disabled={!!commonReason || nativeBlocked || videoBlocked} aria-describedby={`${binding}-reason`} onChange={event => setApproval(event.target.checked ? `${action}:${turn.turnId}` : null)}/><span className={styles.approvalText}>{editPlan ? "Approve this exact before/after change to the selected saved timeline layer." : videoPlan ? "Approve this exact selected-image plan for one counted local video job." : imagePlan ? "Approve this exact plan for one local image job." : turn.state === "ready" ? "Approve this exact proposal for preparation only." : "Approve this exact native edit and a new editable version."}</span></label><p id={`${binding}-approval`}>{approval === `${action}:${turn.turnId}` ? "Exact approval selected. Activate the separate action below." : "Select the exact approval above before continuing."}</p><button type="button" disabled={!!commonReason || nativeBlocked || videoBlocked || approval !== `${action}:${turn.turnId}`} aria-describedby={`${binding}-reason ${binding}-approval`} onClick={() => void send(action, turn)}>{editPlan ? "Apply approved timeline edit" : videoPlan ? "Generate approved video" : imagePlan ? "Generate approved image" : turn.state === "ready" ? "Prepare approved proposal" : "Apply approved native edit"}</button>{turn.state === "ready" && <button type="button" disabled={!!commonReason} aria-describedby={`${binding}-reason`} onClick={() => void send("reject", turn)}>Reject proposal</button>}</>}</div>}
            {imagePlan && <details className={styles.disclosure}><summary>Image sources and settings details</summary><p>Template: {imagePlan.templateId} · sampler Euler · scheduler normal</p><p>Model SHA-256: {imagePlan.modelHash}</p><p>Engine configuration digest: {imagePlan.engineConfigDigest}</p><p>Proposal: {imagePlan.proposalId} · digest {imagePlan.proposalDigest}</p><p>Destination project: {imagePlan.projectId}</p>{imagePlan.inputImage && <p>Parent: {imagePlan.inputImage.assetId} · v{imagePlan.inputImage.version} · SHA-256 {imagePlan.inputImage.contentHash}</p>}{imageResult && <><p>Canonical job: {imageResult.jobId} · engine job: {imageResult.engineJobId ?? "not confirmed"}</p><p>Workflow artifact SHA-256: {imageResult.workflowArtifactHash ?? "not available"}</p>{imageOutput && <p>Output: {imageOutput.assetId} · v{imageOutput.version} · SHA-256 {imageOutput.contentHash}</p>}</>}</details>}
            <details className={styles.disclosure}><summary>Recorded references</summary><p>Turn: {turn.turnId}</p>{editPlan && <><p>Composition: {editPlan.compositionId} · layer: {editPlan.layerId}</p><p>Proposal digest: {editPlan.proposalDigest}</p><p>Expected saved head: {editPlan.expectedHeadDigest}</p></>}{editResult && <><p>Canonical operation: {editResult.operation}</p><p>Commit: {editResult.commitHash} · saved at {editResult.appliedAt}</p></>}{turn.proposal && <><p>Source: {turn.proposal.source.assetId} · v{turn.proposal.source.version}</p><p>Source SHA-256: {turn.proposal.source.sha256}</p><p>Proposal: {turn.proposal.proposalId}</p><p>Material target: {turn.proposal.material.targetId}</p></>}{operationResult && <><p>Native job: {operationResult.jobId} · proposal {operationResult.proposalDigest}</p>{operationResult.output && <p>Saved output: {operationResult.output.assetId} · v{operationResult.output.version}</p>}</>}</details>
          </div>
        </article>;
      })}
    </div>
    {error && <p role="alert" className={styles.error}>{error}</p>}{notice && <p role="status" aria-live="polite" className={styles.note}>{notice}</p>}
    {retainedSceneSave.current && <section className={styles.error} aria-label="Retained edited-draft request"><strong>Exact save request retained in this tab</strong><p id={`${id}-retained-save`}>Refresh conversation first. If the saved descendant is still unconfirmed, this action sends the same request identity and exact bytes. It is not a new edited revision or a model request. Do not reload or close this tab while the outcome is uncertain; retention is in memory, not browser storage.</p><button type="button" disabled={busy || reading || running || !!disabledReason || !retainedSceneSave.current.readChecked || retainedSceneSave.current.selectionKey !== contextKey} aria-describedby={`${id}-retained-save`} onClick={() => void saveSceneDraft(true)}>Check / resubmit exact draft save</button></section>}
    {retainedManualSceneSave.current && <section className={styles.error} aria-label="Retained first-draft request"><strong>Exact first-draft save retained in this tab</strong><p id={`${id}-retained-manual-save`}>Refresh conversation first. If this exact draft is still unconfirmed, you may explicitly resubmit the same identity and exact bytes—not a new plan or model request. Do not reload or close this tab while uncertain; retention is in memory, not browser storage.</p><button type="button" disabled={busy || reading || running || !!disabledReason || !retainedManualSceneSave.current.readChecked || retainedManualSceneSave.current.selectionKey !== contextKey} aria-describedby={`${id}-retained-manual-save`} onClick={() => void saveManualSceneDraft(true)}>Check / resubmit exact first-draft save</button></section>}
    {retainedBaselineSave.current && <section className={styles.error} aria-label="Retained baseline request"><strong>Exact baseline save retained in this tab</strong><p id={`${id}-retained-baseline`}>Read saved status first. Only if it is still unconfirmed, explicitly check the same request below. No new identity or AI request is created. Keep this tab open until its outcome is resolved.</p><button type="button" disabled={busy || reading || running || !!disabledReason || !retainedBaselineSave.current.readChecked || retainedBaselineSave.current.selectionKey !== contextKey} aria-describedby={`${id}-retained-baseline`} onClick={() => void createBaseline(true)}>Check / resubmit exact baseline save</button></section>}
    {running && polls >= 30 && <p role="status">Automatic read-only observation paused after 30 checks. Refresh conversation explicitly to see the saved outcome.</p>}
{!(mode === "scene" && baselineAvailable) && <form className={styles.composer} onSubmit={event => { event.preventDefault(); void send(mode === "scene" ? "plan-scene" : "message"); }}><label htmlFor={`${id}-message`}>{mode === "scene" ? "Scene-planning instruction or follow-up" : "Message Studio"}</label><textarea id={`${id}-message`} rows={3} maxLength={2000} value={draft} disabled={busy || hasPlanningDraft} onChange={event => { if (!hasPlanningDraft) setDraft(event.target.value); }} aria-describedby={`${id}-send-reason ${id}-${mode === "scene" ? "scene-allowance" : "allowance"}`} placeholder={mode === "scene" ? "For example: propose a practical shot plan, preserve the dialogue and actions, and list needed assets." : "Describe an image, request a selected-image variation, or ask about this project."}/><p id={`${id}-send-reason`} className={styles.note}>{mode === "scene" ? (hasPlanningDraft ? "Save or cancel the planning draft before requesting another model plan." : sceneReason) || "One explicit request uses one scene-planning attempt. A blank instruction asks for a practical source-linked scene plan." : sendReason}</p><div className={styles.buttonRow}><button type="submit" disabled={mode === "scene" ? !canPlanScene : !canSend || planningOnly} aria-describedby={`${id}-send-reason ${id}-${mode === "scene" ? "scene-allowance" : "allowance"}`}>{mode === "scene" ? previousTurnId ? "Request revised scene plan" : "Plan this scene" : "Send message"}</button>{!!draft && <button type="button" disabled={busy} onClick={() => { if (!busy) setDraft(""); }}>Discard message draft</button>}{busy && <button type="button" onClick={cancel}>Stop waiting</button>}</div></form>}
    <details className={styles.disclosure}><summary>Creative tool availability</summary>{view?.capabilities.map(capability => <div key={capability.id}><p><strong>{capability.label}</strong> · {capability.status === "implemented" ? "implemented, subject to local readiness" : "not connected"}</p><p>{capability.operations.join(" · ")}</p><p>{capability.limitation}</p></div>)}<p>Connected tools and planned connections are distinct. An item here grants no execution authority.</p></details>
  </section>;
}
