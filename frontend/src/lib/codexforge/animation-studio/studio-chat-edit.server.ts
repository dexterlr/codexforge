import "server-only";
import { hashJarvisChatCanonicalJson as digest, serializeJarvisChatCanonicalJson as canonical } from "@/lib/codexforge/jarvis-chat/jarvis-chat-crypto";
import { editorialAddTime, editorialCompareTime, editorialSubtractTime } from "./editorial-time";
import { validateCompositionV2, type CompositionV2, type LayerV2 } from "./editorial-v2-contract";
import type { StudioRepository } from "./store.server";
import { assertStudioId } from "./workspace";
import {
  StudioChatEditError, studioChatEditSeconds, studioChatEditTimeLabel,
  validateStudioChatEditIntent, validateStudioChatEditProposal, validateStudioChatEditReceipt,
  type StudioChatEditCommand, type StudioChatEditContext, type StudioChatEditIntent,
  type StudioChatEditProposal, type StudioChatEditReceipt, type StudioChatEditScope, type StudioChatEditSelection,
} from "./studio-chat-edit-contract";

type Repository = Pick<StudioRepository, "reviewEditorialV2Composition" | "editEditorialV2Layer" | "readEditorialV2LayerReceipt">;
const ACTOR = "studio-chat-editorial" as const;
const fail = (code: StudioChatEditError["code"], message: string): never => { throw new StudioChatEditError(code, message); };
const clone = <T>(value: T): T => JSON.parse(canonical(value)) as T;
function selected(repo: Repository, scope: StudioChatEditScope, selection: StudioChatEditSelection, requireEditable = true) {
  assertStudioId(scope.projectId, "project"); assertStudioId(scope.shotId, "shot");
  if (!selection.compositionId || !selection.layerId || !selection.editorial) return fail("CHAT_EDIT_SELECTION", "Select one layer in an explicitly loaded saved working copy before proposing an edit.");
  const view = repo.reviewEditorialV2Composition(scope.projectId, selection.compositionId), composition = view.composition;
  if (composition.projectId !== scope.projectId || composition.shotId !== scope.shotId || composition.kind !== "SHOT") return fail("CHAT_EDIT_SELECTION", "The selected layer must belong to this project's saved shot composition.");
  if (view.revision !== selection.editorial.expectedRevision || composition.revision !== selection.editorial.expectedCompositionRevision) return fail("CHAT_EDIT_STALE", "The saved timeline changed. Reload and request a fresh proposal; no automatic rebase was made.");
  const layer = composition.layers.find(item => item.layerId === selection.layerId);
  if (!layer) return fail("CHAT_EDIT_SELECTION", "The explicitly selected saved layer is no longer available.");
  if (requireEditable && (layer.locked || layer.type === "NESTED_COMPOSITION")) return fail("CHAT_EDIT_SELECTION", "Choose one unlocked direct title, audio, image or video layer. Nested compositions are not edited through chat.");
  return { view, composition, layer };
}
export function contextStudioChatEdit(repo: Repository, scope: StudioChatEditScope, selection: StudioChatEditSelection): StudioChatEditContext | null {
  if (!selection.compositionId || !selection.layerId || !selection.editorial) return null;
  const { composition, layer } = selected(repo, scope, selection, false);
  // An ineligible timeline target does not disable unrelated established chat,
  // image/video or native-material workflows. Preparation still fails closed.
  if (layer.locked || layer.type === "NESTED_COMPOSITION") return null;
  return {
    layerName: layer.name, layerType: layer.type, currentText: layer.type === "TEXT" ? layer.text.text : null,
    currentGainDb: layer.type === "AUDIO" ? layer.audio.gainDb : null,
    currentStartSeconds: studioChatEditTimeLabel(layer.start), durationSeconds: studioChatEditTimeLabel(layer.duration),
    sourceOffsetSeconds: studioChatEditTimeLabel(layer.sourceOffset), compositionDurationSeconds: studioChatEditTimeLabel(composition.duration),
    supported: [...(layer.type === "TEXT" ? ["title-text" as const] : layer.type === "AUDIO" ? ["audio-gain" as const] : []), "move-layer"],
  };
}
function editPlan(composition: CompositionV2, layer: LayerV2, intent: StudioChatEditIntent, envelope: Omit<StudioChatEditCommand, "operation" | "changes" | "start">) {
  let command: StudioChatEditCommand, before: string, after: string, preserved: string[];
  if (intent.kind === "title-text") {
    if (layer.type !== "TEXT") return fail("CHAT_EDIT_SELECTION", "Title text can only change the explicitly selected TEXT layer.");
    if (layer.text.text === intent.text) return fail("CHAT_EDIT_INVALID", "The selected title already contains that exact text.");
    command = { ...envelope, operation: "SET_LAYER_PROPERTIES", changes: { text: { ...layer.text, text: intent.text } } };
    before = layer.text.text; after = intent.text;
    preserved = ["Font, size, colour and transform", "Timing, source identity and layer order", "All other layers and media"];
  } else if (intent.kind === "audio-gain") {
    if (layer.type !== "AUDIO") return fail("CHAT_EDIT_SELECTION", "Gain can only change the explicitly selected AUDIO layer.");
    // Decimal addition is reduced in integer decimal space, not rounded as a
    // convenience. Canonical gain remains the existing finite-number property.
    const gain = intent.mode === "absolute" ? intent.gainDb : exactGainSum(layer.audio.gainDb, intent.gainDb);
    if (!Number.isFinite(gain) || gain < -60 || gain > 12) return fail("CHAT_EDIT_INVALID", "The proposed gain is outside the supported -60 to 12 dB range.");
    if (gain === layer.audio.gainDb) return fail("CHAT_EDIT_INVALID", "The selected audio already has that gain.");
    command = { ...envelope, operation: "SET_LAYER_PROPERTIES", changes: { audio: { ...layer.audio, gainDb: gain } } };
    before = `${layer.audio.gainDb} dB`; after = `${gain} dB (${intent.mode === "relative" ? `${intent.gainDb > 0 ? "+" : ""}${intent.gainDb} dB relative` : "absolute"})`;
    preserved = ["Mute and both exact fades", "Duration, start and source offset", "Source identity, layer order and other layers"];
  } else {
    const seconds = studioChatEditSeconds(intent.seconds);
    let start;
    try { start = intent.mode === "absolute" ? seconds : intent.direction === "earlier" ? editorialSubtractTime(layer.start, seconds) : editorialAddTime(layer.start, seconds); }
    catch { return fail("CHAT_EDIT_INVALID", "The exact move would cross timeline zero or exceed the supported time representation."); }
    if (editorialCompareTime(start, layer.start) === 0) return fail("CHAT_EDIT_INVALID", "The layer already starts at that exact time.");
    if (editorialCompareTime(editorialAddTime(start, layer.duration), composition.duration) > 0) return fail("CHAT_EDIT_INVALID", "The entire moved layer must remain inside the saved composition.");
    command = { ...envelope, operation: "MOVE_LAYER_TIME", start };
    before = `${studioChatEditTimeLabel(layer.start)} seconds`; after = `${studioChatEditTimeLabel(start)} seconds (${intent.mode === "relative" ? `${intent.seconds} seconds ${intent.direction}` : "absolute start"})`;
    preserved = ["Exact duration and source offset", "Source identity and layer order", "Properties, other layers and composition duration"];
  }
  const expected = predictedComposition(composition, command);
  return { command, before, after, preserved, expected };
}
function exactGainSum(left: number, right: number): number {
  // Canonical gains can be arbitrary finite numbers. To avoid silently rounding
  // an unrepresentable decimal sum, support ordinary decimal saved values only.
  const decimal = (value: number) => {
    const raw = String(value);
    if (!/^-?\d+(?:\.\d{1,12})?$/u.test(raw)) return fail("CHAT_EDIT_INVALID", "This saved gain needs an explicit absolute dB request rather than relative decimal adjustment.");
    const places = raw.includes(".") ? raw.split(".")[1].length : 0;
    return { coefficient: BigInt(raw.replace(".", "")), places };
  };
  const a = decimal(left), b = decimal(right), places = Math.max(a.places, b.places), scale = BigInt(10) ** BigInt(places);
  const sum = a.coefficient * (BigInt(10) ** BigInt(places - a.places)) + b.coefficient * (BigInt(10) ** BigInt(places - b.places));
  const negative = sum < BigInt(0), absolute = negative ? -sum : sum, digits = absolute.toString().padStart(places + 1, "0");
  const rendered = `${negative ? "-" : ""}${places ? digits.slice(0, -places) + "." + digits.slice(-places) : digits}`;
  const result = Number(rendered), roundTrip = decimal(result);
  if (roundTrip.coefficient * scale !== sum * (BigInt(10) ** BigInt(roundTrip.places))) return fail("CHAT_EDIT_INVALID", "The relative gain cannot be represented exactly by the existing gain property.");
  return result;
}
function predictedComposition(original: CompositionV2, command: StudioChatEditCommand): CompositionV2 {
  const expected = clone(original), layer = expected.layers.find(item => item.layerId === command.layerId);
  if (!layer) return fail("CHAT_EDIT_SELECTION", "The reviewed layer is no longer available.");
  if (command.operation === "MOVE_LAYER_TIME") layer.start = command.start;
  else Object.assign(layer, command.changes);
  layer.version++; layer.updatedAt = command.requestedAt; expected.revision++;
  return validateCompositionV2(expected);
}
function proposalDigest(value: Omit<StudioChatEditProposal, "proposalDigest">): string { return digest(value); }
function verifiedProposal(value: StudioChatEditProposal): StudioChatEditProposal {
  const proposal = validateStudioChatEditProposal(value), { proposalDigest: binding, ...body } = proposal;
  if (proposalDigest(body) !== binding || proposal.idempotencyKey !== operationKey(proposal.projectId, proposal.shotId, proposal.turnId)) return fail("CHAT_EDIT_INVALID", "The saved edit proposal identity differs; no command was sent.");
  return proposal;
}
function operationKey(projectId: string, shotId: string, turnId: string): string { return "chat_edit_" + digest({ format: "studio-chat-editorial-command-key-v1", projectId, shotId, turnId }); }
export function prepareStudioChatEdit(repo: Repository, scope: StudioChatEditScope, selection: StudioChatEditSelection, input: StudioChatEditIntent, turnId: string, at: string): StudioChatEditProposal {
  const intent = validateStudioChatEditIntent(input), { view, composition, layer } = selected(repo, scope, selection);
  if (!turnId || turnId.length > 128 || /[\u0000-\u001f\u007f]/u.test(turnId) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(at) || !Number.isFinite(Date.parse(at)) || new Date(at).toISOString() !== at || at < view.at) return fail("CHAT_EDIT_INVALID", "The proposal needs a current exact timestamp and stable turn identity.");
  const planned = editPlan(composition, layer, intent, { projectId: scope.projectId, compositionId: composition.compositionId, layerId: layer.layerId, expectedRevision: view.revision, expectedCompositionRevision: composition.revision, requestedAt: at });
  const body: Omit<StudioChatEditProposal, "proposalDigest"> = {
    format: "studio-chat-edit-proposal-v1", ...scope, turnId, compositionId: composition.compositionId,
    layerId: layer.layerId, layerType: layer.type, layerName: layer.name,
    expectedRevision: view.revision, expectedCompositionRevision: composition.revision, expectedHeadDigest: view.headDigest,
    beforeLayerDigest: digest(layer), intent, before: planned.before, after: planned.after, preserved: planned.preserved,
    command: planned.command, idempotencyKey: operationKey(scope.projectId, scope.shotId, turnId), actor: ACTOR,
  };
  return validateStudioChatEditProposal({ ...body, proposalDigest: proposalDigest(body) });
}
function checkAgainstComposition(proposal: StudioChatEditProposal, composition: CompositionV2) {
  const layer = composition.layers.find(item => item.layerId === proposal.layerId);
  if (composition.projectId !== proposal.projectId || composition.shotId !== proposal.shotId || composition.compositionId !== proposal.compositionId || composition.revision !== proposal.expectedCompositionRevision || !layer || layer.locked || layer.name !== proposal.layerName || layer.type !== proposal.layerType || digest(layer) !== proposal.beforeLayerDigest) return fail("CHAT_EDIT_STALE", "The reviewed layer or composition differs. Request a fresh proposal; no automatic rebase was made.");
  const planned = editPlan(composition, layer, proposal.intent, { projectId: proposal.projectId, compositionId: proposal.compositionId, layerId: proposal.layerId, expectedRevision: proposal.expectedRevision, expectedCompositionRevision: proposal.expectedCompositionRevision, requestedAt: proposal.command.requestedAt });
  if (canonical(planned.command) !== canonical(proposal.command) || planned.before !== proposal.before || planned.after !== proposal.after || canonical(planned.preserved) !== canonical(proposal.preserved)) return fail("CHAT_EDIT_INVALID", "The stored review and exact canonical command do not agree.");
  return planned;
}
export function observeStudioChatEdit(repo: Repository, input: StudioChatEditProposal): StudioChatEditReceipt | null {
  const proposal = verifiedProposal(input), receipt = repo.readEditorialV2LayerReceipt(proposal.command, proposal.idempotencyKey, proposal.actor);
  if (receipt === null) return null;
  const planned = checkAgainstComposition(proposal, receipt.beforeComposition);
  if (receipt.revision !== proposal.expectedRevision + 1 || receipt.operation !== proposal.command.operation || receipt.at !== proposal.command.requestedAt || canonical(receipt.afterComposition) !== canonical(planned.expected)) return fail("CHAT_EDIT_UNCONFIRMED", "The canonical receipt does not prove exactly the reviewed edit. No success is assumed.");
  const currentLayer = receipt.currentComposition.layers.find(item => item.layerId === proposal.layerId), appliedLayer = receipt.afterComposition.layers.find(item => item.layerId === proposal.layerId)!;
  // Undo/Redo deliberately changes version/timestamps. Compare the actual layer
  // content separately from its original immutable historical receipt.
  const content = (layer: LayerV2) => { const { version: _version, updatedAt: _at, ...rest } = layer; void _version; void _at; return rest; };
  return validateStudioChatEditReceipt({
    format: "studio-chat-edit-receipt-v1", proposalDigest: proposal.proposalDigest, operation: receipt.operation,
    appliedRevision: receipt.revision, appliedCompositionRevision: receipt.afterComposition.revision, appliedAt: receipt.at, commitHash: receipt.commitHash,
    compositionId: proposal.compositionId, layerId: proposal.layerId, before: proposal.before, after: proposal.after,
    currentRevision: receipt.currentRevision, currentCompositionRevision: receipt.currentComposition.revision,
    currentMatchesApplied: !!currentLayer && canonical(content(currentLayer)) === canonical(content(appliedLayer)),
    providerRequests: 0, generationAllowed: false,
  });
}
export function applyStudioChatEdit(repo: Repository, input: StudioChatEditProposal): StudioChatEditReceipt {
  const proposal = verifiedProposal(input), alreadyCommitted = observeStudioChatEdit(repo, proposal);
  if (alreadyCommitted) return alreadyCommitted;
  const current = repo.reviewEditorialV2Composition(proposal.projectId, proposal.compositionId);
  if (current.revision !== proposal.expectedRevision || current.headDigest !== proposal.expectedHeadDigest) return fail("CHAT_EDIT_STALE", "The saved timeline changed since review. Reload and request a fresh proposal; nothing was applied.");
  checkAgainstComposition(proposal, current.composition);
  // One dispatch only. A thrown/ambiguous acknowledgement remains interrupted;
  // the next explicit refresh observes the receipt without retrying this call.
  repo.editEditorialV2Layer(proposal.command, proposal.idempotencyKey, proposal.actor);
  const verified = observeStudioChatEdit(repo, proposal);
  if (!verified) return fail("CHAT_EDIT_UNCONFIRMED", "The command returned without a reachable canonical receipt. No success or retry is assumed.");
  return verified;
}
