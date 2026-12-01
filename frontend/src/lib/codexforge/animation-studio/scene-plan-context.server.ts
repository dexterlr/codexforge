import "server-only";
import { hashJarvisChatCanonicalJson as digest, serializeJarvisChatCanonicalJson as canonical } from "../jarvis-chat/jarvis-chat-crypto";
import { validateProductionPlanRecord, isVersionedProductionPlanRecord, type ProductionPlanRecord } from "./production-plan-contract";
import { validateSourceLayout, validateSourceLayoutOverlay, sourceLayoutIsStale, type SourceLayoutDocument, type SourceLayoutOverlay } from "./source-layout-contract";
import { SCENE_PLAN_LIMITS, ScenePlanError, validateScenePlanInput, validateScenePlanResponse, validateScenePlanProposal, validateScenePlanChoice, validateScenePlanBinding, scenePlanProposalDigestPayload, scenePlanChangedFields, validateScenePlanEditedParent, type ScenePlanEditorActor, type ScenePlanInput, type ScenePlanBinding, type ScenePlanProposal, type ScenePlanResponse, type ScenePlanProvenance, type ScenePlanChoice, type ScenePlanAsset, type ScenePlanCapability, type ScenePlanContinuity, type ReviewedSceneSelection, type ReviewedSceneOption } from "./scene-plan-contract";
import { validateSceneTreatmentParent, SCENE_PLAN_BASELINE_SUMMARY, SCENE_PLAN_BASELINE_REASON } from "./scene-plan-contract";
import { createScenePlanBaselineCoverage } from "./scene-plan-baseline-coverage";

export type ScenePlanLayoutSnapshot = { layout: SourceLayoutDocument; overlay: SourceLayoutOverlay };
export type ScenePlanContext = { input: ScenePlanInput; binding: ScenePlanBinding; excludedChoiceIds: string[] };
const fail = (code: string, message: string): never => { throw new ScenePlanError(code, message); };
function reviewed(planningValue: ProductionPlanRecord, snapshot: ScenePlanLayoutSnapshot | null) {
  const planning = validateProductionPlanRecord(planningValue);
  if (!isVersionedProductionPlanRecord(planning) || !planning.source) return fail("SCENE_PLAN_REVIEW_REQUIRED", "Save and review a source layout before planning its production.");
  if (!snapshot) return fail("SCENE_PLAN_REVIEW_REQUIRED", "A saved reviewed source layout is required.");
  if (sourceLayoutIsStale(snapshot.layout, { projectId: planning.projectId, sourceVersion: planning.sourceVersion, sourceSha256: planning.source.sha256 })) return fail("SCENE_PLAN_STALE", "This source layout no longer addresses the current script. Review the current source explicitly.");
  const layout = validateSourceLayout(snapshot.layout, planning.source.text), overlay = validateSourceLayoutOverlay(snapshot.overlay, layout, planning.source.text);
  if (overlay.reviewStatus !== "reviewed" || overlay.provenance.kind !== "user-correction") return fail("SCENE_PLAN_REVIEW_REQUIRED", "The selected layout must be explicitly reviewed, not a parser draft.");
  return { planning, source: planning.source, layout, overlay };
}
function sceneRanges(layout: SourceLayoutDocument, overlay: SourceLayoutOverlay) {
  // A deliberately joined multi-line heading stays one reviewed heading group.
  // No narrative scene segmentation or pronoun inference is performed here.
  const starts = overlay.assignments.flatMap((a, index) => a.type === "heading" && a.groupId === a.id ? [index] : []);
  return starts.map((start, index) => ({ start, end: starts[index + 1] ?? layout.records.length }));
}
function title(text: string): string { const chars = Array.from(text.trim()); return chars.length <= 256 ? chars.join("") : chars.slice(0, 255).join("") + "…"; }
export function listReviewedScenes(planning: ProductionPlanRecord, snapshot: ScenePlanLayoutSnapshot | null): ReviewedSceneOption[] {
  const state = reviewed(planning, snapshot);
  return sceneRanges(state.layout, state.overlay).map(({ start, end }) => ({ selection: { layoutVersion: state.overlay.version, headingRecordId: state.layout.records[start].id }, title: title(state.source.text.slice(state.layout.records[start].start, state.layout.records[start].end)), recordCount: end - start, sourceBytes: state.layout.records[end - 1].endByte - state.layout.records[start].startByte, unsupportedCount: state.overlay.assignments.slice(start, end).filter(a => a.type === "unsupported").length }));
}
/** A saved choice stays historical and source-bound. Other newly saved choices do
 * not recursively invalidate it; its source/layout and legacy continuity must still
 * be exact. Only choices serving this selected scene enter its model context.
 * A new applicable choice changes the plan binding and stales prior plan approval,
 * including the originating plan; this never removes its historical approval. */
function applicableChoice(choice: ScenePlanChoice, current: ScenePlanBinding): boolean {
  const b = choice.binding;
  return b.projectId === current.projectId && b.sourceVersion === current.sourceVersion && b.sourceSha256 === current.sourceSha256 && b.layoutVersion === current.layoutVersion && b.layoutId === current.layoutId && b.layoutBinding === current.layoutBinding && b.parserVersion === current.parserVersion && b.mode === current.mode && b.continuityVersion === current.continuityVersion && b.continuityDigest === current.continuityDigest && choice.sourceIds.some(id => current.recordIds.includes(id));
}
export function buildScenePlanContext(args: { planning: ProductionPlanRecord; layoutRevision: ScenePlanLayoutSnapshot | null; selection: ReviewedSceneSelection; instruction: string; capabilities: readonly ScenePlanCapability[]; assets: readonly ScenePlanAsset[]; approvedChoices: readonly ScenePlanChoice[]; previousProposal?: ScenePlanResponse | null }): ScenePlanContext {
  const state = reviewed(args.planning, args.layoutRevision), { planning, source, layout, overlay } = state;
  if (!args.selection || Object.keys(args.selection).sort().join() !== "headingRecordId,layoutVersion" || args.selection.layoutVersion !== overlay.version) return fail("SCENE_PLAN_STALE", "Choose a scene from the exact current reviewed layout version.");
  const range = sceneRanges(layout, overlay).find(r => layout.records[r.start].id === args.selection.headingRecordId);
  if (!range) return fail("SCENE_PLAN_REVIEW_REQUIRED", "Select an explicit reviewed heading group. Text before a heading remains outside this selected scene.");
  if (range.end - range.start > SCENE_PLAN_LIMITS.records) return fail("SCENE_PLAN_CAPACITY", "This complete scene exceeds the supported 128-record planning input. The original script is preserved; no fragment was substituted.");
  const records = layout.records.slice(range.start, range.end).map((r, index) => { const a = overlay.assignments[range.start + index]; return { id: r.id, type: a.type, text: source.text.slice(r.start, r.end), groupId: a.groupId, speakerId: a.speakerId, dialogueId: a.dialogueId, reason: r.reason }; });
  const continuityDigest = digest({ version: planning.continuityVersion, entries: planning.continuity, origins: planning.continuityOrigins });
  const binding: ScenePlanBinding = { format: "studio-scene-plan-binding-v1", projectId: planning.projectId, sourceVersion: planning.sourceVersion, sourceSha256: source.sha256, layoutVersion: overlay.version, layoutId: overlay.id, layoutBinding: layout.binding, parserVersion: layout.identity.parserVersion, mode: layout.identity.mode, sceneId: args.selection.headingRecordId, recordIds: records.map(r => r.id), continuityVersion: planning.continuityVersion, continuityDigest, assetsDigest: digest(args.assets), capabilitiesDigest: digest(args.capabilities), approvedChoicesDigest: digest([]) };
  const continuity: ScenePlanContinuity[] = planning.continuity.map((entry, index) => { const origin = planning.continuityOrigins[index]; return { id: digest({ version: planning.continuityVersion, index, entry, origin }), category: entry.category, name: entry.name, text: entry.fact, origin: origin.kind === "user-supplied" ? { kind: "user-supplied", revision: origin.savedRevision, turnId: null, proposalDigest: null } : { kind: "approved-section-choice", revision: origin.savedRevision, turnId: null, proposalDigest: origin.proposalDigest } }; });
  if (!Array.isArray(args.approvedChoices) || args.approvedChoices.length > 16) return fail("SCENE_PLAN_CAPACITY", "The explicit saved-choice input exceeds its bound; no choices were silently omitted.");
  const choices = args.approvedChoices.map(value => validateScenePlanChoice(value)), seen = new Set<string>(), included: ScenePlanChoice[] = [], excludedChoiceIds: string[] = [];
  for (const choice of choices) { const id = digest(choice); if (seen.has(id)) return fail("SCENE_PLAN_INVALID", "A saved production choice was supplied twice."); seen.add(id); if (!applicableChoice(choice, binding)) { excludedChoiceIds.push(id); continue; } included.push(choice); continuity.push({ id, category: choice.kind, name: "Approved production choice", text: choice.text, origin: { kind: "approved-production-choice", revision: choice.approvalRevision, turnId: choice.turnId, proposalDigest: choice.proposalDigest } }); }
  binding.approvedChoicesDigest = digest(included);
  const input: ScenePlanInput = { format: "studio-scene-plan-input-v1", scene: { title: title(records[0].text), records }, continuity, assets: args.assets.map(a => ({ ...a })), capabilities: args.capabilities.map(capability => ({ ...capability, operations: [...capability.operations] })), instruction: args.instruction, previousProposal: args.previousProposal ?? null };
  validateScenePlanBinding(binding); validateScenePlanInput(input); return { input, binding, excludedChoiceIds };
}
export function scenePlanBindingMatches(saved: ScenePlanBinding, current: ScenePlanBinding): boolean { validateScenePlanBinding(saved); validateScenePlanBinding(current); return canonical(saved) === canonical(current); }
export function bindScenePlanProposal(args: { context: ScenePlanContext; response: ScenePlanResponse; requestId: string; provenance: ScenePlanProvenance; shotId: string }): ScenePlanProposal {
  validateScenePlanInput(args.context.input); validateScenePlanBinding(args.context.binding); validateScenePlanResponse(args.response, args.context.input);
  const value = { format: "studio-scene-plan-proposal-v1" as const, projectId: args.context.binding.projectId, shotId: args.shotId, binding: structuredClone(args.context.binding), input: structuredClone(args.context.input), response: structuredClone(args.response), requestId: args.requestId, provenance: structuredClone(args.provenance) };
  return validateScenePlanProposal({ ...value, proposalDigest: digest(scenePlanProposalDigestPayload(value)) }, digest);
}
/** First operator-authored proposal. Source and context come from the existing
 * reviewed layout; actor comes from runtime authority, never from the client. */
export function bindOperatorScenePlanProposal(args: { context: ScenePlanContext; response: ScenePlanResponse; requestId: string; actor: ScenePlanEditorActor; authoredAt: string; reason: string; shotId: string }): ScenePlanProposal {
  validateScenePlanInput(args.context.input); validateScenePlanBinding(args.context.binding); validateScenePlanResponse(args.response, args.context.input);
  const value = { format: "studio-scene-plan-operator-proposal-v1" as const, projectId: args.context.binding.projectId, shotId: args.shotId, binding: structuredClone(args.context.binding), input: structuredClone(args.context.input), response: structuredClone(args.response), requestId: args.requestId, provenance: { kind: "operator-authored" as const, actor: structuredClone(args.actor), authoredAt: args.authoredAt, reason: args.reason } };
  return validateScenePlanProposal({ ...value, proposalDigest: digest(scenePlanProposalDigestPayload(value)) }, digest);
}
/** Creation supplies no invented treatment. Required work is application-owned
 * and can be reviewed/edited without any model capability or allowance. */
export function bindBaselineScenePlanProposal(args: { context: ScenePlanContext; requestId: string; actor: ScenePlanEditorActor; authoredAt: string; shotId: string }): ScenePlanProposal {
  createScenePlanBaselineCoverage(args.context.input, args.context.binding, digest);
  const response: ScenePlanResponse = { format: "studio-scene-baseline-plan-v1", summary: SCENE_PLAN_BASELINE_SUMMARY, shots: [], assets: [], suggestions: [], unresolved: [] };
  const value = { format: "studio-scene-baseline-proposal-v1" as const, projectId: args.context.binding.projectId, shotId: args.shotId, binding: structuredClone(args.context.binding), input: structuredClone(args.context.input), response, requestId: args.requestId, provenance: { kind: "application-baseline" as const, actor: structuredClone(args.actor), authoredAt: args.authoredAt, reason: SCENE_PLAN_BASELINE_REASON } };
  return validateScenePlanProposal({ ...value, proposalDigest: digest(scenePlanProposalDigestPayload(value)) }, digest);
}
export function bindSceneTreatmentProposal(args: { parent: ScenePlanProposal; response: ScenePlanResponse; requestId: string; provenance: ScenePlanProvenance }): ScenePlanProposal {
  const parent = validateScenePlanProposal(args.parent, digest);
  const value = { format: "studio-scene-plan-proposal-v1" as const, projectId: parent.projectId, shotId: parent.shotId, binding: structuredClone(parent.binding), input: structuredClone(parent.input), response: structuredClone(args.response), requestId: args.requestId, provenance: structuredClone(args.provenance), treatmentParent: { turnId: parent.requestId, proposalDigest: parent.proposalDigest } };
  return validateSceneTreatmentParent({ ...value, proposalDigest: digest(scenePlanProposalDigestPayload(value)) }, parent, digest);
}
/** The conversation service must first check the parent's current unrejected state.
 * This produces new unapproved content only; it never mutates its parent, rewrites
 * source/context, invokes inference or carries forward a choice/approval. */
export function bindEditedScenePlanProposal(args: { parent: ScenePlanProposal; response: ScenePlanResponse; requestId: string; actor: ScenePlanEditorActor; editedAt: string; reason: string }): ScenePlanProposal {
  const parent = validateScenePlanProposal(args.parent, digest);
  validateScenePlanResponse(args.response, parent.input);
  const value: Omit<ScenePlanProposal, "proposalDigest"> = {
    format: parent.format, projectId: parent.projectId, shotId: parent.shotId,
    binding: structuredClone(parent.binding), input: structuredClone(parent.input), response: structuredClone(args.response), requestId: args.requestId,
    provenance: structuredClone(parent.provenance),
    ...(parent.treatmentParent ? { treatmentParent: structuredClone(parent.treatmentParent) } : {}),
    editorRevision: { format: "studio-scene-plan-editor-revision-v1", parentTurnId: parent.requestId, parentProposalDigest: parent.proposalDigest, actor: structuredClone(args.actor), editedAt: args.editedAt, reason: args.reason, changes: scenePlanChangedFields(parent.response, args.response, digest) },
  };
  return validateScenePlanEditedParent({ ...value, proposalDigest: digest(scenePlanProposalDigestPayload(value)) }, parent, digest);
}
/** Called only after the existing conversation service has checked current explicit
 * plan approval. This constructor preserves the selected suggestion verbatim; it
 * does not itself grant approval, execute a tool or rewrite the immutable script. */
export function makeScenePlanChoice(args: { proposal: ScenePlanProposal; turnId: string; suggestionIndex: number; approvedAt: string; approvalRevision: number }): ScenePlanChoice {
  const proposal = validateScenePlanProposal(args.proposal, digest);
  if (!Number.isSafeInteger(args.suggestionIndex) || args.suggestionIndex < 0 || !proposal.response.suggestions[args.suggestionIndex]) return fail("SCENE_PLAN_INVALID", "Select an existing creative suggestion from the approved plan.");
  const suggestion = proposal.response.suggestions[args.suggestionIndex];
  return validateScenePlanChoice({ format: "studio-scene-plan-choice-v1", turnId: args.turnId, requestId: proposal.requestId, proposalDigest: proposal.proposalDigest, suggestionIndex: args.suggestionIndex, text: suggestion.text, kind: suggestion.kind, sourceIds: [...suggestion.sourceIds], approvedAt: args.approvedAt, approvalRevision: args.approvalRevision, binding: structuredClone(proposal.binding) }, proposal);
}
