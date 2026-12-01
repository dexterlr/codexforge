import "server-only";
import { randomBytes } from "node:crypto";
import type { CreatorNativeRoot } from "../creator/creator-native-filesystem.server";
import { hashJarvisChatSha256 as sha, hashJarvisChatCanonicalJson as digest, serializeJarvisChatCanonicalJson as canonical } from "../jarvis-chat/jarvis-chat-crypto";
import type { StudioId } from "./domain";
import { resolveStudioPath, assertStudioId } from "./workspace";
import { STUDIO_CHAT_LIMITS, StudioChatError, validateStudioChatSelection, validateStudioChatImageProposal, validateStudioChatImageOperation, type StudioChatSelection, type StudioChatTurn } from "./studio-chat-contract";
import { validateStudioChatVideoProposal, validateStudioChatVideoOperation } from "./studio-chat-contract";
import { validateStudioChatEditProposal, validateStudioChatEditReceipt } from "./studio-chat-edit-contract";
import { validateScenePlanProposal, validateScenePlanChoice, validateScenePlanEditedParent, validateSceneTreatmentParent, isOperatorScenePlanProposal, isBaselineScenePlanProposal } from "./scene-plan-contract";

export type StudioChatStoredTurn = StudioChatTurn & { selection: StudioChatSelection; sessionId: string; contextDigest: string | null };
export type StudioChatRecord = {
  format: "studio-project-conversation-v1"; projectId: StudioId<"project">; shotId: StudioId<"shot">;
  revision: number; previousHash: string | null; turns: StudioChatStoredTurn[];
  commands: { keyHash: string; requestDigest: string; turnId: string; action: string }[];
};
const MAX_REVISIONS = STUDIO_CHAT_LIMITS.revisions;
function fail(message: string): never { throw new StudioChatError("CHAT_STORAGE_INVALID", message); }
const hash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const text = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);
function exact(value: unknown, fields: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join() !== fields.split(",").sort().join()) fail("The saved conversation contains unknown or missing fields.");
}
function asset(value: unknown, labelled = false) {
  exact(value, labelled ? "assetId,version,sha256,label" : "assetId,version");
  try { assertStudioId(value.assetId, "asset"); } catch { fail("The recorded source identity is invalid."); }
  if (!Number.isSafeInteger(value.version) || Number(value.version) < 1 || Number(value.version) > 1000000 || labelled && (!hash(value.sha256) || !text(value.label, 256))) fail("The recorded source version is invalid.");
}
function transition(before: StudioChatRecord, after: StudioChatRecord) {
  if (after.turns.length < before.turns.length || after.turns.length > before.turns.length + 1 || after.commands.length < before.commands.length || after.commands.length > before.commands.length + 1 || canonical(after.commands.slice(0, before.commands.length)) !== canonical(before.commands)) fail("Conversation history and command identities are append-only; they cannot be removed or rewritten.");
  const appended = after.turns[before.turns.length];
  const appendedReceipt = after.commands[before.commands.length];
  if (appended && appendedReceipt?.action === "generate-scene-treatment" && (appended.state !== "pending" || appended.sceneProposal || appended.sceneApproval || appended.sceneChoices || appendedReceipt.turnId !== appended.turnId || canonical(after.turns.slice(0, before.turns.length)) !== canonical(before.turns))) fail("An optional treatment begins as its own pending request, never as an already generated or approved result.");
  if (appended?.sceneProposal && isBaselineScenePlanProposal(appended.sceneProposal) && !appended.sceneProposal.editorRevision) {
    const receipt = after.commands[before.commands.length];
    if (canonical(after.turns.slice(0, before.turns.length)) !== canonical(before.turns) || appended.state !== "ready" || appended.sceneApproval || appended.sceneChoices || receipt?.action !== "create-scene-baseline" || receipt.turnId !== appended.turnId) fail("An application baseline must append as an unapproved turn with its own explicit create receipt and unchanged prior history.");
  }
  if (appended?.sceneProposal && isOperatorScenePlanProposal(appended.sceneProposal) && !appended.sceneProposal.editorRevision) {
    const receipt = after.commands[before.commands.length];
    if (canonical(after.turns.slice(0, before.turns.length)) !== canonical(before.turns) || appended.state !== "ready" || appended.sceneApproval || appended.sceneChoices || receipt?.action !== "create-scene-draft" || receipt.turnId !== appended.turnId) fail("A first operator draft must append as an unapproved turn with its own explicit create receipt, without rewriting prior history.");
  }
  if (appended?.sceneProposal?.editorRevision) {
    if (canonical(after.turns.slice(0, before.turns.length)) !== canonical(before.turns)) fail("Saving an edited descendant cannot change any earlier turn or review state.");
    const edit = appended.sceneProposal.editorRevision;
    const parent = before.turns.find(turn => turn.turnId === edit.parentTurnId);
    const receipt = after.commands[before.commands.length];
    if (!parent?.sceneProposal || !["ready", "approved"].includes(parent.state) || appended.state !== "ready" || appended.sceneApproval || appended.sceneChoices || receipt?.action !== "edit-scene" || receipt.turnId !== appended.turnId || canonical(parent.selection) !== canonical(appended.selection)) fail("An edited draft must append from an unrejected parent as a new unapproved revision with its own edit receipt.");
    validateScenePlanEditedParent(appended.sceneProposal, parent.sceneProposal, digest);
  }
  before.turns.forEach((turn, index) => {
    const next = after.turns[index];
    if (next.sceneProposal && (isOperatorScenePlanProposal(next.sceneProposal) || isBaselineScenePlanProposal(next.sceneProposal)) && !turn.sceneProposal) fail("An operator draft or application baseline must begin as a new turn, not replace a pending model response.");
    if (next.sceneProposal && !turn.sceneProposal && "treatmentParent" in next.sceneProposal && next.sceneProposal.treatmentParent) {
      const p = next.sceneProposal, parent = before.turns.find(candidate => candidate.turnId === p.treatmentParent!.turnId);
      if (turn.state !== "pending" || next.state !== "ready" || next.sceneApproval || next.sceneChoices || !parent?.sceneProposal || !["ready", "approved"].includes(parent.state) || !before.commands.some(command => command.turnId === next.turnId && command.action === "generate-scene-treatment")) fail("An optional treatment must settle its own admitted request against an unchanged unrejected baseline parent without approval.");
      validateSceneTreatmentParent(p, parent.sceneProposal, digest);
    }
    if (!turn.sceneProposal?.editorRevision && next.sceneProposal?.editorRevision) fail("An editor-authored revision must be a new turn, not a replacement for an existing pending or model-authored turn.");
    for (const key of ["turnId", "userText", "createdAt", "selection", "selectionDigest", "sessionId", "contextDigest"] as const) if (canonical(turn[key]) !== canonical(next[key])) fail("A recorded user message or selection binding cannot be rewritten.");
    if (turn.assistantText && turn.assistantText !== next.assistantText || turn.proposal && canonical(turn.proposal) !== canonical(next.proposal)) fail("A recorded response or exact proposal cannot be rewritten.");
    if (turn.operation && (!next.operation || turn.operation.jobId !== next.operation.jobId || turn.operation.proposalDigest !== next.operation.proposalDigest)) fail("A canonical operation reference cannot be replaced or removed.");
    if (turn.imageProposal && canonical(turn.imageProposal) !== canonical(next.imageProposal)) fail("A reviewed image plan cannot be replaced or removed.");
    if (turn.imageOperation && (!next.imageOperation || turn.imageOperation.jobId !== next.imageOperation.jobId || turn.imageOperation.proposalDigest !== next.imageOperation.proposalDigest)) fail("A recorded image operation cannot be replaced or removed.");
    if (turn.videoProposal && canonical(turn.videoProposal) !== canonical(next.videoProposal)) fail("A reviewed video plan cannot be replaced or removed.");
    if (turn.videoOperation && (!next.videoOperation || turn.videoOperation.jobId !== next.videoOperation.jobId || turn.videoOperation.proposalDigest !== next.videoOperation.proposalDigest)) fail("A recorded video operation cannot be replaced or removed.");
    if (turn.editProposal && canonical(turn.editProposal) !== canonical(next.editProposal)) fail("An exact reviewed timeline proposal cannot be replaced or removed.");
    if (turn.editOperation && canonical(turn.editOperation) !== canonical(next.editOperation)) fail("The original editorial receipt cannot be replaced or removed. Current history is observed separately.");
    if (turn.sceneProposal && canonical(turn.sceneProposal) !== canonical(next.sceneProposal)) fail("A saved scene proposal and its exact source/context snapshot cannot be rewritten.");
    if (turn.sceneApproval && canonical(turn.sceneApproval) !== canonical(next.sceneApproval)) fail("A historical scene approval cannot be removed or rebound.");
    if (turn.sceneChoices && (!next.sceneChoices || next.sceneChoices.length < turn.sceneChoices.length || canonical(next.sceneChoices.slice(0, turn.sceneChoices.length)) !== canonical(turn.sceneChoices))) fail("Explicit production choices are append-only; they are not script rewrites.");
    if (turn.kind === "scene-proposal" && turn.state === "rejected" && next.state !== "rejected") fail("A rejected scene proposal cannot silently regain approval.");
  });
}
function area(projectId: StudioId<"project">, shotId: StudioId<"shot">) {
  assertStudioId(shotId, "shot");
  return [...resolveStudioPath(projectId, "review").split("/"), "conversations", shotId];
}
function decode(bytes: Buffer, projectId: StudioId<"project">, shotId: StudioId<"shot">, revision: number, previousHash: string | null): StudioChatRecord {
  let record: StudioChatRecord;
  try { record = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { return fail("The saved conversation is not valid UTF-8 JSON. Nothing was replayed."); }
  if (!record || Object.keys(record).sort().join() !== "commands,format,previousHash,projectId,revision,shotId,turns" || record.format !== "studio-project-conversation-v1" || record.projectId !== projectId || record.shotId !== shotId || record.revision !== revision || record.previousHash !== previousHash || canonical(record) !== bytes.toString("utf8") || !Array.isArray(record.turns) || record.turns.length > STUDIO_CHAT_LIMITS.turns || !Array.isArray(record.commands) || record.commands.length > STUDIO_CHAT_LIMITS.commands) return fail("The bounded conversation chain could not be verified. No approval or result was assumed.");
  const ids = new Set<string>();
  for (const turn of record.turns) {
    exact(turn, "turnId,userText,assistantText,kind,state,createdAt,selectionDigest,proposal,operation,error,selection,sessionId,contextDigest" + ["imageProposal", "imageOperation", "videoProposal", "videoOperation", "editProposal", "editOperation", "sceneProposal", "sceneChoices", "sceneApproval"].filter(key => Object.hasOwn(turn, key)).map(key => "," + key).join(""));
    if (!turn || !/^[a-f0-9]{64}$/u.test(turn.turnId) || ids.has(turn.turnId) || typeof turn.userText !== "string" || turn.userText.length > 2048 || typeof turn.assistantText !== "string" || turn.assistantText.length > 2048 || !["pending", "answered", "ready", "approved", "rejected", "stale", "prepared", "applying", "completed", "failed", "interrupted", "cancelled"].includes(turn.state) || !["reply", "clarification", "unsupported", "proposal", "image-proposal", "video-proposal", "edit-proposal", "scene-proposal", "explanation"].includes(turn.kind) || typeof turn.sessionId !== "string" || !/^[a-f0-9]{64}$/u.test(turn.selectionDigest)) return fail("A saved conversation turn is invalid.");
    if (!text(turn.userText, 2048) || !turn.userText.trim() || !text(turn.assistantText, 2048) || !text(turn.sessionId, 128) || turn.contextDigest !== null && !hash(turn.contextDigest) || turn.error !== null && !text(turn.error, 600) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(turn.createdAt) || !Number.isFinite(Date.parse(turn.createdAt))) fail("A saved conversation field exceeds its bound.");
    validateStudioChatSelection(turn.selection);
    if (turn.sceneProposal) {
      const p = validateScenePlanProposal(turn.sceneProposal, digest);
      if (turn.kind !== "scene-proposal" || p.projectId !== projectId || p.shotId !== shotId || p.requestId !== turn.turnId || p.input.instruction !== turn.userText || turn.contextDigest !== digest(p.binding) || turn.proposal || turn.operation || turn.editProposal || turn.editOperation || turn.imageProposal || turn.imageOperation || turn.videoProposal || turn.videoOperation) fail("The scene proposal is not bound exclusively to this exact conversation and reviewed context.");
      if (turn.assistantText !== p.response.summary) fail("The saved scene summary differs from its immutable saved proposal.");
      if (p.editorRevision) {
        const parent = record.turns.find(candidate => ids.has(candidate.turnId) && candidate.turnId === p.editorRevision!.parentTurnId);
        if (!parent?.sceneProposal || p.editorRevision.editedAt !== turn.createdAt || !record.commands.some(command => command.turnId === turn.turnId && command.action === "edit-scene")) fail("The edited draft must retain an earlier parent, its exact edit time and explicit saved edit command.");
        validateScenePlanEditedParent(p, parent.sceneProposal, digest);
      } else if (isOperatorScenePlanProposal(p)) {
        if (p.provenance.authoredAt !== turn.createdAt || !record.commands.some(command => command.turnId === turn.turnId && command.action === "create-scene-draft")) fail("An operator-origin draft must retain its exact authoring time and explicit create command.");
      } else if (isBaselineScenePlanProposal(p)) {
        if (p.provenance.authoredAt !== turn.createdAt || !record.commands.some(command => command.turnId === turn.turnId && command.action === "create-scene-baseline")) fail("An application baseline must retain its exact creation time and explicit create command.");
      } else if (p.treatmentParent) {
        const parent = record.turns.find(candidate => ids.has(candidate.turnId) && candidate.turnId === p.treatmentParent!.turnId);
        if (!parent?.sceneProposal || !record.commands.some(command => command.turnId === turn.turnId && command.action === "generate-scene-treatment")) fail("Optional treatment must retain its earlier exact baseline parent and explicit generation receipt.");
        validateSceneTreatmentParent(p, parent.sceneProposal, digest);
      }
    }
    if (turn.sceneApproval) {
      exact(turn.sceneApproval, "at,revision,proposalDigest");
      const a = turn.sceneApproval;
      if (!turn.sceneProposal || a.proposalDigest !== turn.sceneProposal.proposalDigest || !Number.isSafeInteger(a.revision) || a.revision < 1 || a.revision > revision || typeof a.at !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(a.at) || !Number.isFinite(Date.parse(a.at)) || !record.commands.some(command => command.turnId === turn.turnId && command.action === "approve-scene")) fail("The scene approval must reference its exact saved proposal and explicit command.");
    }
    if (turn.state === "approved" && (!turn.sceneProposal || !turn.sceneApproval)) fail("Only an explicitly reviewed scene plan can carry planning approval.");
    if (turn.sceneChoices) {
      if (!Array.isArray(turn.sceneChoices) || turn.sceneChoices.length > 12 || !turn.sceneApproval || !turn.sceneProposal || new Set(turn.sceneChoices.map(c => c.suggestionIndex)).size !== turn.sceneChoices.length) fail("Saved production choices require a distinct explicit approval and cannot duplicate suggestions.");
      for (const choice of turn.sceneChoices) {
        validateScenePlanChoice(choice, turn.sceneProposal);
        if (choice.turnId !== turn.turnId || choice.approvalRevision <= turn.sceneApproval.revision || choice.approvalRevision > revision || !record.commands.some(command => command.turnId === turn.turnId && command.action === "save-scene-choice")) fail("The production choice is not bound to its later explicit save action.");
      }
    }
    if (turn.editProposal) {
      const p = validateStudioChatEditProposal(turn.editProposal);
      if (turn.proposal || turn.imageProposal || turn.videoProposal || turn.kind !== "edit-proposal" || p.projectId !== projectId || p.shotId !== shotId || p.turnId !== turn.turnId || p.compositionId !== turn.selection.compositionId || p.layerId !== turn.selection.layerId || p.expectedRevision !== turn.selection.editorial?.expectedRevision || p.expectedCompositionRevision !== turn.selection.editorial.expectedCompositionRevision) fail("The editorial review is not bound to this exact conversation selection.");
    }
    if (turn.editOperation) {
      const r = validateStudioChatEditReceipt(turn.editOperation), p = turn.editProposal;
      if (!p || r.proposalDigest !== p.proposalDigest || r.compositionId !== p.compositionId || r.layerId !== p.layerId || r.before !== p.before || r.after !== p.after || r.appliedRevision !== p.expectedRevision + 1 || r.appliedCompositionRevision !== p.expectedCompositionRevision + 1) fail("The editorial receipt does not match its exact review.");
    }
    if (turn.imageProposal) { validateStudioChatImageProposal(turn.imageProposal); if (turn.proposal || turn.imageProposal.projectId !== projectId) fail("The image proposal conflicts with its conversation scope."); }
    if (turn.imageOperation) { validateStudioChatImageOperation(turn.imageOperation); if (!turn.imageProposal || turn.imageProposal.proposalDigest !== turn.imageOperation.proposalDigest || turn.imageProposal.proposalId !== turn.imageOperation.proposalId) fail("The image operation is not bound to the reviewed proposal."); }
    if (turn.videoProposal) { validateStudioChatVideoProposal(turn.videoProposal); if (turn.proposal || turn.imageProposal || turn.videoProposal.projectId !== projectId || turn.videoProposal.shotId !== shotId) fail("The video plan conflicts with its conversation scope."); }
    if (turn.videoOperation) { validateStudioChatVideoOperation(turn.videoOperation); if (!turn.videoProposal || turn.videoProposal.proposalDigest !== turn.videoOperation.proposalDigest || turn.videoProposal.proposalId !== turn.videoOperation.proposalId) fail("The video operation is not bound to its reviewed plan."); }
    if (turn.proposal !== null) {
      exact(turn.proposal, "proposalId,proposalDigest,source,material,currentColourSrgb,colourSrgb,explanation");
      const p = turn.proposal; asset(p.source, true); exact(p.material, "targetId,name");
      if (!hash(p.proposalId) || !hash(p.proposalDigest) || !hash(p.material.targetId) || !text(p.material.name, 256) || !/^#[0-9A-F]{6}$/u.test(p.currentColourSrgb) || !/^#[0-9A-F]{6}$/u.test(p.colourSrgb) || !text(p.explanation, 512)) fail("The saved proposal is invalid.");
    }
    if (turn.operation !== null) {
      exact(turn.operation, "jobId,proposalDigest,state,materialName,before,after,source,output,reopened,onlyIntendedChange");
      const o = turn.operation; asset(o.source); if (o.output !== null) asset(o.output);
      try { assertStudioId(o.jobId, "job"); } catch { fail("The recorded operation identity is invalid."); }
      if (!hash(o.proposalDigest) || !["PREPARED", "RUNNING", "COMPLETED", "FAILED", "INTERRUPTED"].includes(o.state) || !text(o.materialName, 256) || !/^#[0-9A-F]{6}$/u.test(o.before) || !/^#[0-9A-F]{6}$/u.test(o.after) || typeof o.reopened !== "boolean" || typeof o.onlyIntendedChange !== "boolean" || o.state === "COMPLETED" && (!o.output || !o.reopened || !o.onlyIntendedChange)) fail("The saved operation reference is invalid.");
    }
    ids.add(turn.turnId);
  }
  const keys = new Set<string>();
  for (const command of record.commands) {
    if (!command || Object.keys(command).sort().join() !== "action,keyHash,requestDigest,turnId" || !/^[a-f0-9]{64}$/u.test(command.keyHash) || keys.has(command.keyHash) || !/^[a-f0-9]{64}$/u.test(command.requestDigest) || !ids.has(command.turnId) || !["message", "reject", "prepare", "apply", "apply-edit", "generate", "use-image", "cancel-image", "generate-video", "use-video", "plan-scene", "create-scene-draft", "create-scene-baseline", "generate-scene-treatment", "edit-scene", "approve-scene", "save-scene-choice"].includes(command.action)) return fail("The retained conversation request identity is invalid.");
    keys.add(command.keyHash);
  }
  return record;
}
/** Bounded immutable revisions, separate from the 1 MiB project manifest and canonical jobs.
 * Exclusive next-revision publication is the cross-process CAS. No transcript pruning,
 * command replay, startup inference or native execution occurs here. */
export function readStudioConversation(root: CreatorNativeRoot, projectId: StudioId<"project">, shotId: StudioId<"shot">): StudioChatRecord {
  const empty: StudioChatRecord = { format: "studio-project-conversation-v1", projectId, shotId, revision: 0, previousHash: null, turns: [], commands: [] };
  let names: string[];
  try { names = root.listDirectory(area(projectId, shotId)); } catch (error) { if ((error as { code?: string }).code === "not_found") return empty; throw error; }
  if (names.length > MAX_REVISIONS || names.some(name => !/^r\d{4}\.json$/u.test(name))) return fail("The conversation revision directory contains unexpected entries or is full.");
  names.sort(); let current = empty, previousHash: string | null = null;
  for (let i = 0; i < names.length; i++) {
    if (names[i] !== `r${String(i + 1).padStart(4, "0")}.json`) return fail("The conversation revision chain is incomplete.");
    const bytes = root.readFile([...area(projectId, shotId), names[i]], STUDIO_CHAT_LIMITS.recordBytes);
    const next = decode(bytes, projectId, shotId, i + 1, previousHash); transition(current, next); current = next; previousHash = sha(bytes);
  }
  return current;
}
export function commitStudioConversation(root: CreatorNativeRoot, expected: StudioChatRecord, next: StudioChatRecord): StudioChatRecord {
  if (expected.revision >= MAX_REVISIONS || next.turns.length > STUDIO_CHAT_LIMITS.turns || next.commands.length > STUDIO_CHAT_LIMITS.commands) throw new StudioChatError("CHAT_CAPACITY", "This bounded conversation is full. Existing messages and results are preserved; no request was admitted. Capacity needs explicit review.");
  const current = readStudioConversation(root, expected.projectId, expected.shotId);
  if (canonical(current) !== canonical(expected)) throw new StudioChatError("CHAT_REVISION_CONFLICT", "The saved conversation changed in another request. Refresh it; no automatic retry was made.");
  const value: StudioChatRecord = { ...next, format: expected.format, projectId: expected.projectId, shotId: expected.shotId, revision: expected.revision + 1, previousHash: expected.revision ? sha(Buffer.from(canonical(expected))) : null };
  transition(expected, value);
  const bytes = Buffer.from(canonical(value));
  if (bytes.length > STUDIO_CHAT_LIMITS.recordBytes) throw new StudioChatError("CHAT_CAPACITY", "The bounded conversation record is full. No request was admitted and no history was erased.");
  decode(bytes, expected.projectId, expected.shotId, value.revision, value.previousHash);
  const directory = area(value.projectId, value.shotId); root.ensureDirectory(directory);
  try { root.writeAtomicExclusive([...directory, `r${String(value.revision).padStart(4, "0")}.json`], `chat-${randomBytes(12).toString("hex")}.tmp`, bytes); }
  catch (error) { if ((error as { code?: string }).code === "already_exists") throw new StudioChatError("CHAT_REVISION_CONFLICT", "Another conversation command won the exact revision. Refresh; nothing was retried."); throw error; }
  return structuredClone(value);
}
