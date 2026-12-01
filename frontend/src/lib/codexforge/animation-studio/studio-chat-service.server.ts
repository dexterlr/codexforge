import "server-only";
import { randomUUID } from "node:crypto";
import { hashJarvisChatCanonicalJson as digest } from "../jarvis-chat/jarvis-chat-crypto";
import { StudioChatError, studioChatCapabilities, STUDIO_CHAT_LIMITS, validateStudioChatAction, type StudioChatAction, type StudioChatAiStatus, type StudioChatOperation, type StudioChatSelection, type StudioChatTurn, type StudioChatView, type StudioChatImageProposal, type StudioChatImageOperation, type StudioChatImageSettings } from "./studio-chat-contract";
import type { StudioChatRecord, StudioChatStoredTurn } from "./studio-chat-persistence.server";
import type { StudioChatModelContext, StudioChatModelInput, StudioChatModelResponse } from "./studio-chat-model-contract";
import type { MaterialProposalAction, MaterialProposalModelResult, MaterialProposalSelection } from "./material-proposal-service.server";
import type { StudioId } from "./domain";
import type { StudioChatVideoSettings, StudioChatVideoProposal, StudioChatVideoOperation, StudioChatVideoAvailability, StudioChatSavedImage } from "./studio-chat-contract";
import { assertStudioChatEditInstruction, type StudioChatEditIntent, type StudioChatEditProposal, type StudioChatEditReceipt } from "./studio-chat-edit-contract";
import { scenePlanCoverage, SCENE_PLAN_MANUAL_INSTRUCTION, validateScenePlanDraftContext, isOperatorScenePlanProposal, isBaselineScenePlanProposal, type ScenePlanDraftContext, type ScenePlanInput, type ScenePlanBinding, type ScenePlanResponse, type ScenePlanProposal, type ScenePlanChoice, type ScenePlanEditorActor } from "./scene-plan-contract";
import { bindScenePlanProposal, bindOperatorScenePlanProposal, bindEditedScenePlanProposal, bindBaselineScenePlanProposal, bindSceneTreatmentProposal, scenePlanBindingMatches, makeScenePlanChoice, type buildScenePlanContext } from "./scene-plan-context.server";
import { supervisedPlanCoverage } from "./scene-plan-supervised";
import type { StudioChatSceneSelection, StudioChatSceneCatalogue } from "./studio-chat-contract";

type Scope = { projectId: StudioId<"project">; shotId: StudioId<"shot"> };
type Context = { model: StudioChatModelContext; sourceLabel: string | null; bindingDigest: string | null };
type ModelResult = { response: StudioChatModelResponse; provenance: MaterialProposalModelResult["provenance"] };
type Dependencies = {
  load: (scope: Scope) => StudioChatRecord;
  commit: (expected: StudioChatRecord, next: StudioChatRecord) => StudioChatRecord;
  context: (scope: Scope, selection: StudioChatSelection, checkMaterial: boolean) => Context | Promise<Context>;
  operation: (scope: Scope, turn: StudioChatStoredTurn) => StudioChatOperation | null;
  infer: (input: StudioChatModelInput) => Promise<ModelResult>;
  adopt: (input: MaterialProposalSelection, key: string, result: MaterialProposalModelResult) => Promise<unknown>;
  review: (input: MaterialProposalAction, key: string) => Promise<unknown>;
  apply: (scope: Scope, operation: StudioChatOperation, key: string, at: string) => Promise<unknown>;
  availability: () => Promise<StudioChatAiStatus>;
  imageOperations?: (scope: Scope) => Promise<StudioChatImageOperation[]>;
  prepareImage?: (scope: Scope, selection: StudioChatSelection, settings: StudioChatImageSettings, key: string, at: string) => Promise<StudioChatImageProposal>;
  approveImage?: (scope: Scope, proposal: StudioChatImageProposal, key: string, at: string) => Promise<unknown>;
  rejectImage?: (scope: Scope, proposal: StudioChatImageProposal, key: string, at: string) => Promise<unknown>;
  useImage?: (scope: Scope, proposal: StudioChatImageProposal, compositionId: string, key: string, at: string) => Promise<unknown>;
  cancelImage?: (scope: Scope, proposal: StudioChatImageProposal, key: string, at: string) => Promise<unknown>;
  savedImages?: (scope: Scope) => StudioChatSavedImage[] | Promise<StudioChatSavedImage[]>;
  videoAvailability?: (scope: Scope) => Promise<StudioChatVideoAvailability>;
  videoOperations?: (scope: Scope) => Promise<StudioChatVideoOperation[]>;
  prepareVideo?: (scope: Scope, selection: StudioChatSelection, settings: StudioChatVideoSettings, key: string, at: string) => Promise<StudioChatVideoProposal>;
  approveVideo?: (scope: Scope, proposal: StudioChatVideoProposal, key: string, at: string) => Promise<unknown>;
  rejectVideo?: (scope: Scope, proposal: StudioChatVideoProposal, key: string, at: string) => Promise<unknown>;
  useVideo?: (scope: Scope, proposal: StudioChatVideoProposal, compositionId: string, key: string, at: string) => Promise<unknown>;
  prepareEdit?: (scope: Scope, selection: StudioChatSelection, intent: StudioChatEditIntent, turnId: string, at: string) => StudioChatEditProposal;
  observeEdit?: (scope: Scope, proposal: StudioChatEditProposal) => StudioChatEditReceipt | null;
  applyEdit?: (scope: Scope, proposal: StudioChatEditProposal) => StudioChatEditReceipt;
  sessionId?: string;
  sceneCatalogue?: (scope: Scope) => StudioChatSceneCatalogue;
  sceneContext?: (scope: Scope, selection: StudioChatSceneSelection, instruction: string, choices: ScenePlanChoice[], previousProposal: ScenePlanResponse | null) => ReturnType<typeof buildScenePlanContext>;
  scenePreflight?: (input: ScenePlanInput) => unknown;
  sceneInfer?: (input: { input: ScenePlanInput; requestId: string; signal?: AbortSignal }) => Promise<{ response: ScenePlanResponse; provenance: MaterialProposalModelResult["provenance"] }>;
  sceneAvailability?: () => Promise<StudioChatAiStatus>;
  treatmentPreflight?: (input: { input: ScenePlanInput; binding: ScenePlanBinding; response: ScenePlanResponse }) => unknown;
  treatmentInfer?: (input: { input: ScenePlanInput; binding: ScenePlanBinding; response: ScenePlanResponse; requestId: string; signal?: AbortSignal }) => Promise<{ response: ScenePlanResponse; provenance: MaterialProposalModelResult["provenance"] }>;
  treatmentAvailability?: () => Promise<StudioChatAiStatus>;
  /** Server-owned local operator capability, independent of inference availability.
   * Actor identity is trusted runtime configuration, never request/model data. */
  sceneEditorActor?: ScenePlanEditorActor;
};
const fail = (code: string, message: string): never => { throw new StudioChatError(code, message); };
/** Saved project revisions can advance during preparation. The selected native
 * source/version/target and editorial selection never silently follow them. */
export function studioChatSelectionDigest(selection: StudioChatSelection): string {
  return digest({ compositionId: selection.compositionId, layerId: selection.layerId, material: selection.material && { assetId: selection.material.assetId, version: selection.material.version, targetId: selection.material.targetId }, ...(selection.image ? { image: selection.image } : {}), ...(selection.editorial ? { editorial: selection.editorial } : {}) });
}
function materialInput(scope: Scope, turn: StudioChatStoredTurn, at: string): MaterialProposalSelection {
  if (!turn.selection.material) return fail("CHAT_SELECTION_REQUIRED", "Select and inspect one eligible native material before proposing an edit.");
  return { ...scope, ...turn.selection.material, assetId: turn.selection.material.assetId as StudioId<"asset">, instruction: turn.userText, requestedAt: at };
}
function cleanError(error: unknown): string {
  // Expected boundary messages are bounded product text; never expose arbitrary
  // filesystem errors, executable command lines or private paths to the thread.
  if (error instanceof Error && "code" in error && /^(?:CHAT_|SCENE_|PLAN_|IMAGE_|VIDEO_|MATERIAL_AI_|BLENDER_|local_ai_|invalid_studio_|invalid_material_)/u.test(String(error.code)) && error.message.length <= 600 && !/(?:[a-z]:[\\/]|\\\\|https?:\/\/)/iu.test(error.message)) return error.message;
  return "The operation could not be confirmed safely. Saved evidence is retained; no automatic retry or result was assumed.";
}

/** One explicit command, at most one admitted inference or one canonical native
 * action. No hidden tools, recursion, scheduler, render or automatic replay. */
export function createStudioChatService(deps: Dependencies) {
  const sessionId = deps.sessionId ?? randomUUID();
  const running = new Set<string>();
  const choices = (record: StudioChatRecord) => record.turns.flatMap(turn => turn.sceneApproval ? turn.sceneChoices ?? [] : []);
  function sceneCurrent(scope: Scope, proposal: ScenePlanProposal, record = deps.load(scope)) {
    if (!deps.sceneContext) return false;
    try {
      const current = deps.sceneContext(scope, { layoutVersion: proposal.binding.layoutVersion, headingRecordId: proposal.binding.sceneId }, proposal.input.instruction, choices(record), proposal.input.previousProposal);
      return scenePlanBindingMatches(proposal.binding, current.binding);
    } catch { return false; }
  }
  function observed(scope: Scope, turn: StudioChatStoredTurn, imageOperations: StudioChatImageOperation[] = [], videoOperations: StudioChatVideoOperation[] = []): StudioChatTurn {
    const { selection, sessionId: owner, contextDigest, ...savedView } = structuredClone(turn);
    const view: StudioChatTurn = savedView;
    void selection; void contextDigest;
    if (turn.sceneProposal) {
      if (["ready", "approved"].includes(view.state) && !sceneCurrent(scope, turn.sceneProposal)) {
        view.state = "stale"; view.error = "The source, reviewed layout, approved continuity, assets or capabilities changed. The saved proposal and historical review remain; approval does not transfer.";
      }
      return view; // Planning review survives restart; it never grants tool execution.
    }
    if (turn.editProposal && deps.load(scope).commands.some(command => command.turnId === turn.turnId && command.action === "apply-edit")) {
      // Read the original canonical receipt, including after Undo or a restart.
      // Absence is uncertainty, never permission to replay the mutator.
      const receipt = deps.observeEdit?.(scope, turn.editProposal);
      if (receipt) { view.editOperation = receipt; view.state = "completed"; view.error = null; }
      else { view.state = "interrupted"; view.error = "The approved editorial result is not confirmed. Read saved status; do not resubmit this edit."; }
      return view;
    }
    if (turn.videoProposal && deps.load(scope).commands.some(command => command.turnId === turn.turnId && command.action === "generate-video")) {
      const matches = videoOperations.filter(op => op.proposalId === turn.videoProposal!.proposalId && op.proposalDigest === turn.videoProposal!.proposalDigest);
      if (matches.length > 1) return fail("CHAT_RESULT_AMBIGUOUS", "More than one video operation claims this exact review.");
      const op = matches[0];
      if (op) { view.videoOperation = op; view.state = op.state === "COMPLETED" && op.output ? "completed" : ["QUEUED", "RUNNING"].includes(op.state) ? "applying" : op.state === "INTERRUPTED" ? "interrupted" : op.state === "CANCELLED" ? "cancelled" : "failed"; view.error = op.error; }
      else { view.state = "interrupted"; view.error = "The approved video job is not confirmed. Read saved status; it must not be resubmitted."; }
      return view;
    }
    const generated = turn.imageProposal && deps.load(scope).commands.some(command => command.turnId === turn.turnId && command.action === "generate");
    if (generated) {
      const matches = imageOperations.filter(op => op.proposalDigest === turn.imageProposal!.proposalDigest && op.proposalId === turn.imageProposal!.proposalId);
      if (matches.length > 1) return fail("CHAT_RESULT_AMBIGUOUS", "More than one image operation claims this exact review. No result was assumed.");
      const imageOperation = matches[0];
      if (imageOperation) {
        view.imageOperation = imageOperation;
        view.state = imageOperation.state === "COMPLETED" && imageOperation.output ? "completed" : ["QUEUED", "RUNNING"].includes(imageOperation.state) ? "applying" : imageOperation.state === "INTERRUPTED" ? "interrupted" : imageOperation.state === "CANCELLED" ? "cancelled" : "failed";
        view.error = imageOperation.error;
      } else { view.state = "interrupted"; view.error = "The approved image operation is not confirmed. Read saved status; no resubmission is permitted."; }
      return view;
    }
    const operation = deps.operation(scope, turn);
    if (operation) {
      view.operation = operation;
      const applied = deps.load(scope).commands.some(command => command.turnId === turn.turnId && command.action === "apply");
      view.state = operation.state === "COMPLETED" && operation.reopened && operation.onlyIntendedChange ? "completed" : operation.state === "RUNNING" ? "applying" : operation.state === "PREPARED" ? applied ? "interrupted" : "prepared" : operation.state === "INTERRUPTED" ? "interrupted" : "failed";
      if (view.state === "interrupted") view.error = "The saved operation needs explicit recovery. It was not replayed or retried.";
    } else if (owner !== sessionId && ["ready", "pending"].includes(view.state)) {
      view.state = view.state === "ready" ? "stale" : "interrupted";
      view.error = "The server restarted. This unprepared review grants no restored approval; request a fresh proposal explicitly.";
    }
    return view;
  }
  async function read(scope: Scope): Promise<StudioChatView> {
    const record = deps.load(scope), context = await deps.context(scope, { compositionId: null, layerId: null, material: null }, false);
    const editor = deps.sceneEditorActor && deps.sceneContext ? deps.sceneEditorActor : null;
    const imageOperations = record.commands.some(command => command.action === "generate") && deps.imageOperations ? await deps.imageOperations(scope) : [];
    const videoOperations = record.commands.some(command => command.action === "generate-video") && deps.videoOperations ? await deps.videoOperations(scope) : [];
    return { ...scope, projectName: context.model.projectName, revision: record.revision, turns: record.turns.map(turn => observed(scope, turn, imageOperations, videoOperations)), capabilities: studioChatCapabilities(context.model.image?.enabled === true, context.model.video?.enabled === true), materialAi: await deps.availability(), sceneEditing: { available: editor !== null, baselineAvailable: editor !== null, reason: editor ? null : "Editing saved scene drafts is not enabled in this application runtime.", actor: editor ? structuredClone(editor) : null }, ...(deps.savedImages ? { savedImages: await deps.savedImages(scope) } : {}), ...(deps.videoAvailability ? { videoAvailability: await deps.videoAvailability(scope) } : {}), ...(deps.sceneCatalogue && deps.sceneAvailability ? { scenePlanning: { ...deps.sceneCatalogue(scope), ai: await deps.sceneAvailability(), ...(deps.treatmentAvailability ? { treatmentAi: await deps.treatmentAvailability() } : {}) } } : {}) };
  }
  function update(scope: Scope, id: string, change: (turn: StudioChatStoredTurn) => void) {
    const current = deps.load(scope), next = structuredClone(current), turn = next.turns.find(turn => turn.turnId === id);
    if (!turn) return fail("CHAT_TURN_MISSING", "This exact conversation turn is unavailable.");
    change(turn); return deps.commit(current, next);
  }
  return {
    read,
    prepareSceneDraft(scope: Scope, scene: StudioChatSceneSelection): ScenePlanDraftContext {
      if (!deps.sceneEditorActor || !deps.sceneContext) return fail("CHAT_SCENE_EDIT_UNAVAILABLE", "Operator-authored scene drafts are not enabled in this runtime.");
      const record = deps.load(scope), context = deps.sceneContext(scope, scene, SCENE_PLAN_MANUAL_INSTRUCTION, choices(record), null);
      // This is a read, not a reservation or a saved placeholder. It deliberately
      // calls neither inference nor model availability, and creates no ledger.
      return validateScenePlanDraftContext({ format: "studio-scene-plan-draft-context-v1", ...scope, revision: record.revision, input: structuredClone(context.input), binding: structuredClone(context.binding), bindingDigest: digest(context.binding) }, digest);
    },
    async execute(raw: StudioChatAction, key: string, signal?: AbortSignal): Promise<StudioChatView> {
      const input = validateStudioChatAction(raw), scope = { projectId: input.projectId, shotId: input.shotId };
      if (!/^[a-zA-Z0-9_-]{8,128}$/u.test(key)) return fail("CHAT_INVALID_KEY", "Use one bounded request identity for this explicit action.");
      if (signal?.aborted) return fail("CHAT_CANCELLED", "The request was cancelled before admission.");
      const record = deps.load(scope), keyHash = digest(key), requestDigest = digest(input), previous = record.commands.find(command => command.keyHash === keyHash);
      if (previous) {
        if (previous.requestDigest !== requestDigest) return fail("CHAT_REQUEST_CONFLICT", "This request identity belongs to different inputs.");
        return read(scope); // A replay is a read, never inference or execution.
      }
      if (input.expectedRevision !== record.revision) return fail("CHAT_REVISION_CONFLICT", "The conversation changed. Refresh before a new explicit action.");
      const slot = `${input.projectId}:${input.shotId}`;
      if (running.has(slot)) return fail("CHAT_BUSY", "This conversation already has an active request. Nothing was queued.");
      if (record.commands.length >= STUDIO_CHAT_LIMITS.commands || ["message", "plan-scene", "edit-scene", "create-scene-draft", "create-scene-baseline", "generate-scene-treatment"].includes(input.action) && record.turns.length >= STUDIO_CHAT_LIMITS.turns) return fail("CHAT_CAPACITY", "This bounded conversation is full. Saved history is preserved; no request was admitted.");
      // Reserve both the admission and bounded terminal/error snapshots before
      // inference or native work. An almost-full record cannot consume a call
      // and discover only afterwards that its result has nowhere durable to go.
      if (record.revision + 3 > STUDIO_CHAT_LIMITS.revisions || Buffer.byteLength(JSON.stringify(record)) + 24576 > STUDIO_CHAT_LIMITS.recordBytes) return fail("CHAT_CAPACITY", "This conversation cannot reserve safe space for the next result. Existing history is retained; no attempt was admitted.");
      running.add(slot);
      let turnId: string | null = null, persisted = false;
      try {
        if (input.action === "create-scene-baseline") {
          if (!deps.sceneEditorActor || !deps.sceneContext) return fail("CHAT_SCENE_EDIT_UNAVAILABLE", "Reviewed baseline planning is not enabled in this runtime. No model request was made.");
          const context = deps.sceneContext(scope, input.scene, SCENE_PLAN_MANUAL_INSTRUCTION, choices(record), null);
          if (digest(context.binding) !== input.bindingDigest) return fail("CHAT_SCENE_STALE", "The reviewed source or approved context changed. The baseline was not silently rebound.");
          if (record.turns.some(t => t.sceneProposal && isBaselineScenePlanProposal(t.sceneProposal) && !t.sceneProposal.editorRevision && ["ready", "approved"].includes(t.state) && digest(t.sceneProposal.binding) === input.bindingDigest)) return fail("CHAT_SCENE_DRAFT_EXISTS", "A current baseline for this exact reviewed source is already saved. Read that baseline instead of duplicating it.");
          turnId = digest({ ...scope, key });
          const proposal = bindBaselineScenePlanProposal({ context, requestId: turnId, actor: deps.sceneEditorActor, authoredAt: input.requestedAt, shotId: scope.shotId });
          const next = structuredClone(record);
          next.turns.push({ turnId, userText: proposal.input.instruction, assistantText: proposal.response.summary, kind: "scene-proposal", state: "ready", createdAt: input.requestedAt, selectionDigest: studioChatSelectionDigest(input.selection), proposal: null, operation: null, error: null, selection: structuredClone(input.selection), sessionId, contextDigest: digest(context.binding), sceneProposal: proposal });
          next.commands.push({ keyHash, requestDigest, turnId, action: input.action });
          deps.commit(record, next); persisted = true;
          return read(scope);
        }
        if (input.action === "generate-scene-treatment") {
          if (!deps.sceneContext || !deps.treatmentPreflight || !deps.treatmentInfer) return fail("CHAT_SCENE_UNAVAILABLE", "Optional AI treatment is not configured. The saved baseline remains available for manual work.");
          const parent = record.turns.find(t => t.turnId === input.turnId);
          if (!parent?.sceneProposal || parent.sceneProposal.response.format !== "studio-scene-baseline-plan-v1" || !["ready", "approved"].includes(parent.state) || parent.sceneProposal.proposalDigest !== input.parentProposalDigest) return fail("CHAT_SCENE_EDIT_PARENT", "Choose the exact unrejected supervised baseline or revision. Rejected treatment is not inherited.");
          if (!sceneCurrent(scope, parent.sceneProposal, record)) return fail("CHAT_SCENE_STALE", "The baseline source, reviewed layout or approved context changed. No treatment was requested.");
          if (digest(input.selection) !== digest(parent.selection)) return fail("CHAT_SELECTION_CHANGED", "Optional treatment must keep its exact saved project selection.");
          const request = { input: parent.sceneProposal.input, binding: parent.sceneProposal.binding, response: parent.sceneProposal.response };
          deps.treatmentPreflight(request);
          if (Buffer.byteLength(JSON.stringify(record)) + Buffer.byteLength(JSON.stringify(request)) + 65536 + 8192 > STUDIO_CHAT_LIMITS.recordBytes) return fail("CHAT_CAPACITY", "This conversation cannot retain the complete baseline and bounded treatment result. No model request was admitted.");
          turnId = digest({ ...scope, key });
          const next = structuredClone(record);
          next.turns.push({ turnId, userText: parent.userText, assistantText: "", kind: "scene-proposal", state: "pending", createdAt: input.requestedAt, selectionDigest: parent.selectionDigest, proposal: null, operation: null, error: null, selection: structuredClone(parent.selection), sessionId, contextDigest: parent.contextDigest });
          next.commands.push({ keyHash, requestDigest, turnId, action: input.action }); deps.commit(record, next); persisted = true;
          const result = await deps.treatmentInfer({ ...request, requestId: turnId, signal });
          if (signal?.aborted) return fail("CHAT_CANCELLED", "Treatment arrived after cancellation. Its admitted attempt remains counted; the baseline and saved work are unchanged.");
          const freshRecord = deps.load(scope), freshParent = freshRecord.turns.find(t => t.turnId === parent.turnId);
          if (!freshParent?.sceneProposal || !["ready", "approved"].includes(freshParent.state) || freshParent.sceneProposal.proposalDigest !== input.parentProposalDigest || !sceneCurrent(scope, freshParent.sceneProposal, freshRecord)) return fail("CHAT_SCENE_STALE", "The baseline or approved context changed during treatment. The response grants no authority.");
          const proposal = bindSceneTreatmentProposal({ parent: parent.sceneProposal, response: result.response, requestId: turnId, provenance: result.provenance });
          update(scope, turnId, saved => { saved.sceneProposal = proposal; saved.assistantText = proposal.response.summary; saved.state = "ready"; });
          return read(scope);
        }
        if (input.action === "create-scene-draft") {
          if (!deps.sceneEditorActor || !deps.sceneContext) return fail("CHAT_SCENE_EDIT_UNAVAILABLE", "Operator-authored scene drafts are not enabled in this runtime. No model request or edit was made.");
          const context = deps.sceneContext(scope, input.scene, SCENE_PLAN_MANUAL_INSTRUCTION, choices(record), null);
          if (digest(context.binding) !== input.bindingDigest) return fail("CHAT_SCENE_STALE", "The reviewed source or approved context changed since this draft was opened. It was not silently rebound or saved.");
          turnId = digest({ ...scope, key });
          const proposal = bindOperatorScenePlanProposal({ context, response: input.response, requestId: turnId, actor: deps.sceneEditorActor, authoredAt: input.requestedAt, reason: input.reason, shotId: scope.shotId });
          if (record.turns.some(t => t.sceneProposal && isOperatorScenePlanProposal(t.sceneProposal) && !t.sceneProposal.editorRevision && ["ready", "approved"].includes(t.state) && digest(t.sceneProposal.binding) === input.bindingDigest && digest(t.sceneProposal.response) === digest(proposal.response))) return fail("CHAT_SCENE_DRAFT_EXISTS", "This exact unrejected operator draft is already saved. Read the existing result; a new key cannot duplicate it.");
          const next = structuredClone(record);
          next.turns.push({ turnId, userText: SCENE_PLAN_MANUAL_INSTRUCTION, assistantText: proposal.response.summary, kind: "scene-proposal", state: "ready", createdAt: input.requestedAt, selectionDigest: studioChatSelectionDigest(input.selection), proposal: null, operation: null, error: null, selection: structuredClone(input.selection), sessionId, contextDigest: digest(context.binding), sceneProposal: proposal });
          next.commands.push({ keyHash, requestDigest, turnId, action: input.action });
          deps.commit(record, next); persisted = true;
          return read(scope);
        }
        if (input.action === "edit-scene") {
          if (!deps.sceneEditorActor || !deps.sceneContext) return fail("CHAT_SCENE_EDIT_UNAVAILABLE", "Edited scene drafts are not enabled in this application runtime. No model request or edit was made.");
          const parent = record.turns.find(t => t.turnId === input.turnId);
          if (!parent?.sceneProposal || !["ready", "approved"].includes(parent.state) || parent.sceneProposal.proposalDigest !== input.parentProposalDigest) return fail("CHAT_SCENE_EDIT_PARENT", "Select the exact unrejected saved parent draft. Editing cannot restore a rejected proposal or inherit approval.");
          if (!sceneCurrent(scope, parent.sceneProposal, record)) return fail("CHAT_SCENE_STALE", "The parent source, reviewed layout or approved context changed. An edit cannot silently rebind it.");
          if (digest(input.selection) !== digest(parent.selection)) return fail("CHAT_SELECTION_CHANGED", "The edited descendant must retain its parent's exact selection.");
          turnId = digest({ ...scope, key });
          const proposal = bindEditedScenePlanProposal({ parent: parent.sceneProposal, response: input.response, requestId: turnId, actor: deps.sceneEditorActor, editedAt: input.requestedAt, reason: input.reason });
          if (record.turns.some(t => t.sceneProposal?.editorRevision?.parentProposalDigest === parent.sceneProposal!.proposalDigest && digest(t.sceneProposal.response) === digest(proposal.response))) return fail("CHAT_SCENE_EDIT_EXISTS", "This exact edited content is already saved from that parent. Read the existing revision; a new key cannot duplicate it.");
          const next = structuredClone(record);
          next.turns.push({ turnId, userText: parent.userText, assistantText: proposal.response.summary, kind: "scene-proposal", state: "ready", createdAt: input.requestedAt, selectionDigest: parent.selectionDigest, proposal: null, operation: null, error: null, selection: structuredClone(parent.selection), sessionId, contextDigest: parent.contextDigest, sceneProposal: proposal });
          next.commands.push({ keyHash, requestDigest, turnId, action: input.action });
          // One atomic append; commit checks full record capacity before writing.
          // No inference, approval, choice, native or editorial mutator is called.
          deps.commit(record, next); persisted = true;
          return read(scope);
        }
        if (input.action === "plan-scene") {
          if (!deps.sceneContext || !deps.scenePreflight || !deps.sceneInfer) return fail("CHAT_SCENE_UNAVAILABLE", "Reviewed-scene planning is not configured. No request was admitted.");
          const previous = input.previousTurnId === null ? null : record.turns.find(t => t.turnId === input.previousTurnId);
          if (input.previousTurnId !== null && (!previous?.sceneProposal || !["ready", "approved"].includes(previous.state) || !sceneCurrent(scope, previous.sceneProposal, record))) return fail("CHAT_SCENE_FOLLOWUP_STALE", "Choose a current, unrejected scene proposal for an explicit follow-up. Rejected suggestions are never inherited.");
          const context = deps.sceneContext(scope, input.scene, input.text.trim(), choices(record), previous?.sceneProposal?.response ?? null);
          if (previous?.sceneProposal && (previous.sceneProposal.binding.sceneId !== input.scene.headingRecordId || !scenePlanBindingMatches(previous.sceneProposal.binding, context.binding))) return fail("CHAT_SCENE_FOLLOWUP_STALE", "The follow-up must keep the same exact reviewed scene and approved context.");
          deps.scenePreflight(context.input);
          // A full 64KiB result, exact scene input and terminal receipt must fit
          // the existing conversation cap before admitting any model request.
          if (Buffer.byteLength(JSON.stringify(record)) + Buffer.byteLength(JSON.stringify(context)) + 65536 + 8192 > STUDIO_CHAT_LIMITS.recordBytes) return fail("CHAT_CAPACITY", "This conversation cannot retain the complete scene and bounded result. Saved history is preserved; no request was admitted.");
          turnId = digest({ ...scope, key });
          const next = structuredClone(record);
          next.turns.push({ turnId, userText: input.text.trim(), assistantText: "", kind: "scene-proposal", state: "pending", createdAt: input.requestedAt, selectionDigest: studioChatSelectionDigest(input.selection), proposal: null, operation: null, error: null, selection: structuredClone(input.selection), sessionId, contextDigest: digest(context.binding) });
          next.commands.push({ keyHash, requestDigest, turnId, action: input.action }); deps.commit(record, next); persisted = true;
          const result = await deps.sceneInfer({ input: context.input, requestId: turnId, signal });
          if (signal?.aborted) return fail("CHAT_CANCELLED", "The scene response arrived after cancellation. The admitted attempt remains counted; no approval was granted.");
          const fresh = deps.sceneContext(scope, input.scene, input.text.trim(), choices(deps.load(scope)), previous?.sceneProposal?.response ?? null);
          if (!scenePlanBindingMatches(context.binding, fresh.binding)) return fail("CHAT_SCENE_STALE", "The reviewed source or approved production context changed during planning. The response is not actionable.");
          const proposal = bindScenePlanProposal({ context, response: result.response, requestId: turnId, provenance: result.provenance, shotId: scope.shotId });
          update(scope, turnId, saved => { saved.sceneProposal = proposal; saved.assistantText = result.response.summary; saved.state = "ready"; });
          return read(scope);
        }
        if (input.action === "message") {
          const context = await deps.context(scope, input.selection, true);
          turnId = digest({ ...scope, key });
          const turn: StudioChatStoredTurn = { turnId, userText: input.text.trim(), assistantText: "", kind: "reply", state: "pending", createdAt: input.requestedAt, selectionDigest: studioChatSelectionDigest(input.selection), proposal: null, operation: null, error: null, selection: structuredClone(input.selection), sessionId, contextDigest: context.bindingDigest };
          const next = structuredClone(record);
          for (const old of next.turns) if (old.state === "ready" && !old.sceneProposal) { old.state = "stale"; old.error = "A newer message replaced this unprepared review. No approval was retained."; }
          next.turns.push(turn); next.commands.push({ keyHash, requestDigest, turnId, action: input.action }); deps.commit(record, next); persisted = true;
          const operation = [...record.turns].reverse().map(t => deps.operation(scope, t)).find(Boolean) ?? null;
          const modelContext: StudioChatModelContext = { ...context.model, operation: operation ? { jobId: operation.jobId, state: operation.state, materialName: operation.materialName, before: operation.before, after: operation.after, sourceVersion: operation.source.version, outputVersion: operation.output?.version ?? null, reopened: operation.reopened, onlyIntendedChange: operation.onlyIntendedChange } : null };
          const candidates = record.turns.filter(t => t.assistantText && t.state !== "pending" && t.kind !== "scene-proposal").flatMap(t => [{ role: "user" as const, text: t.userText }, { role: "assistant" as const, text: t.assistantText }]);
          const history: { role: "user" | "assistant"; text: string }[] = []; let bytes = 0;
          for (const item of candidates.reverse()) { const size = Buffer.byteLength(item.text); if (history.length >= 12 || bytes + size > 8192) break; history.unshift(item); bytes += size; }
          const result = await deps.infer({ context: modelContext, history, instruction: turn.userText, requestId: turnId, signal });
          if (signal?.aborted) return fail("CHAT_CANCELLED", "The response arrived after cancellation. It grants no approval; the admitted attempt remains counted.");
          const fresh = await deps.context(scope, input.selection, true);
          if (fresh.bindingDigest !== context.bindingDigest) return fail("CHAT_STALE", "The selected source or saved editorial revision changed during planning. No proposal is actionable.");
          if (result.response.kind === "edit-proposal") {
            if (!deps.prepareEdit || !result.response.edit || !context.model.editorial?.enabled) return fail("CHAT_EDIT_UNAVAILABLE", "Reviewed timeline edits are unavailable. Nothing was changed.");
            assertStudioChatEditInstruction(turn.userText, result.response.edit, context.model.editorial.selected?.layerType);
            const proposal = deps.prepareEdit(scope, input.selection, result.response.edit, turnId, input.requestedAt);
            update(scope, turnId, saved => { saved.kind = "edit-proposal"; saved.assistantText = result.response.text; saved.state = "ready"; saved.editProposal = proposal; });
          } else if (result.response.kind === "video-proposal") {
            if (!deps.prepareVideo || !result.response.video || !context.model.video?.enabled) return fail("CHAT_VIDEO_UNAVAILABLE", "The qualified local video workflow is unavailable. No generation was submitted.");
            if (!input.selection.image) return fail("CHAT_VIDEO_SELECTION_REQUIRED", "Select the exact saved project PNG before requesting motion.");
            const proposal = await deps.prepareVideo(scope, input.selection, result.response.video, `chat_video_${turnId}`, input.requestedAt);
            update(scope, turnId, saved => { saved.kind = "video-proposal"; saved.assistantText = result.response.text; saved.state = "ready"; saved.videoProposal = proposal; });
          } else if (result.response.kind === "image-proposal") {
            if (!deps.prepareImage || !result.response.image || !context.model.image?.enabled) return fail("CHAT_IMAGE_UNAVAILABLE", "The local image workflow is not configured. No engine job was submitted.");
            if (result.response.image.operation === "image-to-image" && !input.selection.image) return fail("CHAT_IMAGE_SELECTION_REQUIRED", "Select one displayed project image explicitly before requesting its revision.");
            const proposal = await deps.prepareImage(scope, input.selection, result.response.image, `chat_image_${turnId}`, input.requestedAt);
            update(scope, turnId, saved => { saved.kind = "image-proposal"; saved.assistantText = result.response.text; saved.state = "ready"; saved.imageProposal = proposal; });
          } else if (result.response.kind === "proposal") {
            if (!input.selection.material || !result.response.colourHex) return fail("CHAT_SELECTION_REQUIRED", "Choose one inspected eligible material. Nothing was prepared.");
            const adopted = await deps.adopt(materialInput(scope, turn, input.requestedAt), `chat_proposal_${turnId}`, { response: { outcome: "proposal", operation: "material-base-colour", colourHex: result.response.colourHex, reason: result.response.text.slice(0, 512).trim() }, provenance: result.provenance }) as { proposalId: string; proposalDigest: string; source: { assetId: string; version: number; sha256: string }; material: { targetId: string; name: string }; currentColourSrgb: string; colourSrgb: string; explanation: string };
            update(scope, turnId, saved => { saved.kind = "proposal"; saved.assistantText = result.response.text; saved.state = "ready"; saved.proposal = { proposalId: adopted.proposalId, proposalDigest: adopted.proposalDigest, source: { ...adopted.source, label: context.sourceLabel ?? "Selected native source" }, material: adopted.material, currentColourSrgb: adopted.currentColourSrgb, colourSrgb: adopted.colourSrgb, explanation: adopted.explanation }; });
          } else update(scope, turnId, saved => { saved.kind = result.response.kind; saved.assistantText = result.response.text; saved.state = "answered"; });
          return read(scope);
        }
        const turn = record.turns.find(turn => turn.turnId === input.turnId);
        if (!turn || !turn.proposal && !turn.imageProposal && !turn.videoProposal && !turn.editProposal && !turn.sceneProposal) return fail("CHAT_PROPOSAL_MISSING", "This exact reviewed proposal is unavailable.");
        turnId = turn.turnId;
        const current = observed(scope, turn, turn.imageProposal && deps.imageOperations ? await deps.imageOperations(scope) : [], turn.videoProposal && deps.videoOperations ? await deps.videoOperations(scope) : []);
        if (turn.sceneProposal) {
          if (!["reject", "approve-scene", "save-scene-choice"].includes(input.action)) return fail("CHAT_WRONG_OPERATION", "A scene plan grants no native, media, timeline or render execution authority.");
          const next = structuredClone(record), saved = next.turns.find(t => t.turnId === turnId)!;
          if (input.action === "reject") {
            if (!["ready", "stale"].includes(current.state) || turn.sceneApproval) return fail("CHAT_NOT_READY", "Only a pending scene review can be rejected. Historical approval is retained.");
            saved.state = "rejected"; saved.error = null;
          } else {
            if (!sceneCurrent(scope, turn.sceneProposal, record)) return fail("CHAT_SCENE_STALE", "The source, layout or approved context changed. Approval cannot transfer to new material.");
            if (input.action === "approve-scene") {
              if (current.state !== "ready" || turn.sceneApproval) return fail("CHAT_NOT_READY", "This exact plan was already reviewed. Nothing was repeated.");
              const coverage = turn.sceneProposal.response.format === "studio-scene-baseline-plan-v1" ? supervisedPlanCoverage(turn.sceneProposal.response, turn.sceneProposal.input) : scenePlanCoverage(turn.sceneProposal.response, turn.sceneProposal.input);
              if (coverage.unassignedIds.length || coverage.blockingDecisionCount) return fail("CHAT_SCENE_REVIEW_INCOMPLETE", "Resolve unassigned source material and blocking questions before new planning approval. Source references still do not establish semantic completeness.");
              saved.state = "approved"; saved.sceneApproval = { at: input.requestedAt, revision: record.revision + 1, proposalDigest: turn.sceneProposal.proposalDigest };
            } else if (input.action === "save-scene-choice") {
              if (current.state !== "approved" || !turn.sceneApproval) return fail("CHAT_NOT_APPROVED", "Review and approve the exact plan before explicitly saving a production choice.");
              if (turn.sceneChoices?.some(choice => choice.suggestionIndex === input.suggestionIndex)) return fail("CHAT_CHOICE_EXISTS", "This exact production choice is already saved. It was not duplicated.");
              const choice = makeScenePlanChoice({ proposal: turn.sceneProposal, turnId, suggestionIndex: input.suggestionIndex, approvedAt: input.requestedAt, approvalRevision: record.revision + 1 });
              saved.sceneChoices = [...saved.sceneChoices ?? [], choice];
            }
          }
          next.commands.push({ keyHash, requestDigest, turnId, action: input.action }); deps.commit(record, next); persisted = true;
          return read(scope);
        }
        if (input.action === "approve-scene" || input.action === "save-scene-choice") return fail("CHAT_WRONG_OPERATION", "Scene-plan review cannot approve a native, media or editorial operation.");
        if (input.action === "use-video") {
          if (!turn.videoProposal || current.state !== "completed" || !current.videoOperation?.output || !input.selection.compositionId || !deps.useVideo) return fail("CHAT_VIDEO_NOT_SAVED", "Choose a validated saved video and a composition before admitting its Take.");
          await deps.context(scope, input.selection, false);
          const next = structuredClone(record); next.commands.push({ keyHash, requestDigest, turnId, action: input.action }); deps.commit(record, next); persisted = true;
          await deps.useVideo(scope, turn.videoProposal, input.selection.compositionId, `chat_video_take_${turnId}`, input.requestedAt); return read(scope);
        }
        if (input.action === "cancel-image") {
          if (!turn.imageProposal || !current.imageOperation || !["QUEUED", "RUNNING"].includes(current.imageOperation.state) || !deps.cancelImage) return fail("CHAT_IMAGE_NOT_PENDING", "Only an owned pending image can be cancelled. Running work is never globally interrupted; uncertain work must be reconciled.");
          const next = structuredClone(record); next.commands.push({ keyHash, requestDigest, turnId, action: input.action }); deps.commit(record, next); persisted = true;
          await deps.cancelImage(scope, turn.imageProposal, `chat_image_cancel_${turnId}`, input.requestedAt);
          return read(scope);
        }
        if (input.action === "use-image") {
          if (!turn.imageProposal || current.state !== "completed" || !current.imageOperation?.output || !input.selection.compositionId || !deps.useImage) return fail("CHAT_IMAGE_NOT_SAVED", "Choose a completed saved image and a composition before using its Take. No generation was submitted.");
          await deps.context(scope, input.selection, false);
          const next = structuredClone(record); next.commands.push({ keyHash, requestDigest, turnId, action: input.action }); deps.commit(record, next); persisted = true;
          await deps.useImage(scope, turn.imageProposal, input.selection.compositionId, `chat_image_take_${turnId}`, input.requestedAt);
          return read(scope);
        }
        if (studioChatSelectionDigest(input.selection) !== turn.selectionDigest) return fail("CHAT_STALE", "The source, material or editorial selection changed. This proposal cannot target the new selection.");
        if (turn.editProposal) {
          if (!["apply-edit", "reject"].includes(input.action) || current.state !== "ready" || turn.sessionId !== sessionId) return fail("CHAT_NOT_READY", "This timeline review is stale, rejected or already consumed. Read its saved result; no retry is permitted.");
          if (input.action === "apply-edit") {
            const fresh = await deps.context(scope, turn.selection, true);
            if (!fresh.model.editorial?.enabled || fresh.bindingDigest !== turn.contextDigest) return fail("CHAT_STALE", "The saved layer or working-copy revision changed after review. Request a new review; no automatic rebase was made.");
            if (!deps.applyEdit || !deps.observeEdit) return fail("CHAT_EDIT_UNAVAILABLE", "The canonical editorial command is unavailable. Nothing was changed.");
          }
          const next = structuredClone(record), saved = next.turns.find(t => t.turnId === turnId)!;
          saved.state = input.action === "reject" ? "rejected" : "applying";
          next.commands.push({ keyHash, requestDigest, turnId, action: input.action }); deps.commit(record, next); persisted = true;
          if (input.action === "reject") return read(scope);
          const receipt = deps.applyEdit!(scope, turn.editProposal);
          update(scope, turnId, t => { t.state = "completed"; t.editOperation = receipt; t.error = null; });
          return read(scope);
        }
        if (turn.videoProposal) {
          if (!["generate-video", "reject"].includes(input.action) || current.state !== "ready" || turn.sessionId !== sessionId) return fail("CHAT_NOT_READY", "This video review is stale, rejected or already consumed. No automatic retry is permitted.");
          if (input.action === "generate-video") { const fresh = await deps.context(scope, turn.selection, true); if (!fresh.model.video?.enabled || fresh.bindingDigest !== turn.contextDigest) return fail("CHAT_STALE", "The source image or video configuration changed after review."); if (!deps.approveVideo) return fail("CHAT_VIDEO_UNAVAILABLE", "The qualified video workflow is unavailable."); }
          const next = structuredClone(record); next.turns.find(t => t.turnId === turnId)!.state = input.action === "reject" ? "rejected" : "applying"; next.commands.push({ keyHash, requestDigest, turnId, action: input.action }); deps.commit(record, next); persisted = true;
          if (input.action === "reject") { await deps.rejectVideo?.(scope, turn.videoProposal, `chat_video_reject_${turnId}`, input.requestedAt); return read(scope); }
          await deps.approveVideo!(scope, turn.videoProposal, `chat_video_generate_${turnId}`, input.requestedAt); return read(scope);
        }
        if (turn.imageProposal) {
          if (!["generate", "reject"].includes(input.action) || current.state !== "ready" || turn.sessionId !== sessionId) return fail("CHAT_NOT_READY", "This image review is stale, rejected or already consumed. No automatic retry is permitted.");
          if (input.action === "generate") {
            const fresh = await deps.context(scope, turn.selection, true);
            if (!fresh.model.image?.enabled || fresh.bindingDigest !== turn.contextDigest) return fail("CHAT_STALE", "The exact image, generation configuration or selected context changed after review.");
            if (!deps.approveImage) return fail("CHAT_IMAGE_UNAVAILABLE", "The qualified image workflow is not available.");
          }
          const next = structuredClone(record), saved = next.turns.find(t => t.turnId === turnId)!;
          saved.state = input.action === "reject" ? "rejected" : "applying";
          next.commands.push({ keyHash, requestDigest, turnId, action: input.action }); deps.commit(record, next); persisted = true;
          if (input.action === "reject") { await deps.rejectImage?.(scope, turn.imageProposal, `chat_image_reject_${turnId}`, input.requestedAt); return read(scope); }
          await deps.approveImage!(scope, turn.imageProposal, `chat_image_generate_${turnId}`, input.requestedAt);
          return read(scope);
        }
        if (input.action === "generate" || input.action === "generate-video" || input.action === "apply-edit" || !turn.proposal) return fail("CHAT_WRONG_OPERATION", "Media or timeline approval cannot execute a native material proposal.");
        if (input.action === "reject") {
          if (current.state !== "ready") return fail("CHAT_NOT_READY", "Only an unprepared current proposal can be rejected here. Existing native operations are retained.");
          const next = structuredClone(record); next.turns.find(t => t.turnId === turnId)!.state = "rejected"; next.commands.push({ keyHash, requestDigest, turnId, action: "reject" }); deps.commit(record, next); persisted = true;
          // Even an expired transient review remains durably rejected; no native action occurs.
          try { await deps.review({ action: "ai-reject", ...materialInput(scope, turn, input.requestedAt), proposalId: turn.proposal.proposalId, proposalDigest: turn.proposal.proposalDigest }, `chat_reject_${turnId}`); } catch { /* Rejecting cannot grant authority. */ }
          return read(scope);
        }
        if (input.action === "prepare") {
          if (current.state !== "ready" || turn.sessionId !== sessionId) return fail("CHAT_NOT_READY", "This proposal is stale, consumed or already prepared. Request a fresh review explicitly.");
          const fresh = await deps.context(scope, turn.selection, true);
          if (fresh.bindingDigest !== turn.contextDigest) return fail("CHAT_STALE", "The exact source or dependency context changed after review.");
        } else if (current.state !== "prepared" || !current.operation) return fail("CHAT_NOT_PREPARED", "Only the exact saved prepared native operation can be explicitly applied. Nothing was replayed.");
        // Persist the user's explicit command BEFORE any canonical side effect.
        const next = structuredClone(record), saved = next.turns.find(t => t.turnId === turnId)!;
        saved.state = input.action === "prepare" ? "stale" : "applying";
        saved.error = "The exact approved operation is being resolved. Use saved status; never assume completion.";
        next.commands.push({ keyHash, requestDigest, turnId, action: input.action }); deps.commit(record, next); persisted = true;
        if (input.action === "prepare") {
          await deps.review({ action: "ai-prepare", ...materialInput(scope, turn, input.requestedAt), proposalId: turn.proposal.proposalId, proposalDigest: turn.proposal.proposalDigest, approved: true }, `chat_prepare_${turnId}`);
          const operation = deps.operation(scope, turn);
          if (!operation || operation.state !== "PREPARED") return fail("CHAT_PREPARATION_UNCONFIRMED", "Preparation did not yield the exact saved native operation. Nothing will be applied automatically.");
          update(scope, turnId, t => { t.state = "prepared"; t.operation = operation; t.error = null; });
        } else {
          await deps.apply(scope, current.operation!, `chat_apply_${turnId}`, input.requestedAt);
          update(scope, turnId, t => { t.state = "applying"; t.operation = deps.operation(scope, turn); t.error = null; });
        }
        return read(scope);
      } catch (error) {
        if (persisted && turnId) {
          try {
            const saved = deps.load(scope).turns.find(turn => turn.turnId === turnId);
            // A later status/availability read is not part of the already
            // committed planning result or review. Never rewrite success as
            // failure (or erase a rejection) merely because readback failed.
            if (saved?.kind !== "scene-proposal" || saved.state === "pending") update(scope, turnId, turn => { turn.state = signal?.aborted ? "interrupted" : "failed"; turn.error = cleanError(error); });
          } catch { /* Immutable command retained. Read canonical operation; never retry. */ }
        }
        if (error instanceof StudioChatError) throw error;
        throw new StudioChatError("CHAT_OPERATION_FAILED", cleanError(error));
      } finally { running.delete(slot); }
    },
  };
}
