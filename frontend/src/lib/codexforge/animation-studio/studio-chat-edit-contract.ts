import type { StudioId } from "./domain";
import type { LayerV2, StudioAudioPropertiesV2 } from "./editorial-v2-contract";
import type { StudioTextProperties } from "./composition-contract";
import { makeEditorialRational, validateEditorialRational, type EditorialRational } from "./editorial-time";
import { cloneStudioJson } from "./validation";
import { assertStudioId } from "./workspace";

/** Model output contains values only. Saved identities and commands are server-owned. */
export type StudioChatEditIntent =
  | { kind: "title-text"; text: string }
  | { kind: "audio-gain"; mode: "relative" | "absolute"; gainDb: number }
  | { kind: "move-layer"; mode: "absolute"; seconds: string }
  | { kind: "move-layer"; mode: "relative"; direction: "earlier" | "later"; seconds: string };
export interface StudioChatEditScope { projectId: StudioId<"project">; shotId: StudioId<"shot"> }
export interface StudioChatEditSelection {
  compositionId: string | null; layerId: string | null;
  editorial?: { expectedRevision: number; expectedCompositionRevision: number } | null;
}
interface CommandEnvelope {
  projectId: StudioId<"project">; compositionId: string; layerId: string;
  expectedRevision: number; expectedCompositionRevision: number; requestedAt: string;
}
export type StudioChatEditCommand = CommandEnvelope & (
  | { operation: "SET_LAYER_PROPERTIES"; changes: { text: StudioTextProperties } | { audio: StudioAudioPropertiesV2 } }
  | { operation: "MOVE_LAYER_TIME"; start: EditorialRational }
);
export interface StudioChatEditProposal extends StudioChatEditScope {
  format: "studio-chat-edit-proposal-v1"; turnId: string;
  compositionId: string; layerId: string; layerType: LayerV2["type"]; layerName: string;
  expectedRevision: number; expectedCompositionRevision: number;
  expectedHeadDigest: string; beforeLayerDigest: string;
  intent: StudioChatEditIntent; before: string; after: string; preserved: string[];
  command: StudioChatEditCommand; idempotencyKey: string; actor: "studio-chat-editorial"; proposalDigest: string;
}
export interface StudioChatEditReceipt {
  format: "studio-chat-edit-receipt-v1"; proposalDigest: string;
  operation: "SET_LAYER_PROPERTIES" | "MOVE_LAYER_TIME";
  appliedRevision: number; appliedCompositionRevision: number; appliedAt: string; commitHash: string;
  compositionId: string; layerId: string; before: string; after: string;
  currentRevision: number; currentCompositionRevision: number; currentMatchesApplied: boolean;
  providerRequests: 0; generationAllowed: false;
}
export interface StudioChatEditContext {
  layerName: string; layerType: LayerV2["type"];
  currentText: string | null; currentGainDb: number | null;
  currentStartSeconds: string; durationSeconds: string; sourceOffsetSeconds: string;
  compositionDurationSeconds: string; supported: ("title-text" | "audio-gain" | "move-layer")[];
}
export class StudioChatEditError extends Error {
  constructor(readonly code: "CHAT_EDIT_INVALID" | "CHAT_EDIT_SELECTION" | "CHAT_EDIT_STALE" | "CHAT_EDIT_UNCONFIRMED", message: string) { super(message); this.name = "StudioChatEditError"; }
}
const invalid = (message = "Use one explicit title-text, audio-gain or exact layer-move request."): never => { throw new StudioChatEditError("CHAT_EDIT_INVALID", message); };
function exact(value: unknown, keys: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join() !== keys.split(",").sort().join()) return invalid();
  return value as Record<string, unknown>;
}
function integer(value: unknown): asserts value is number { if (!Number.isSafeInteger(value) || typeof value !== "number" || value < 1 || Object.is(value, -0)) invalid(); }
function text(value: unknown, maximum = 256): asserts value is string { if (typeof value !== "string" || !value.trim() || value.length > maximum || /[\u0000-\u001f\u007f]/u.test(value)) invalid(); }
function hash(value: unknown): asserts value is string { if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)) invalid(); }
function id(value: unknown, prefix: string): asserts value is string { if (typeof value !== "string" || value.length > 128 || !new RegExp(`^${prefix}_[a-z0-9]+(?:_[a-z0-9]+)*$`, "u").test(value)) invalid(); }
function time(value: unknown): asserts value is string { if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) invalid(); }

/** Parse exact seconds without floating-point rounding. No frame-rate assumptions. */
export function studioChatEditSeconds(value: string): EditorialRational {
  if (typeof value !== "string" || value.length > 33 || !/^(?:\d+(?:\.\d{1,9})?|\d+\/\d+)$/u.test(value)) return invalid("Use explicit nonnegative decimal or fractional seconds.");
  const parts = value.includes("/") ? value.split("/") : value.includes(".") ? [value.replace(".", ""), "1" + "0".repeat(value.split(".")[1].length)] : [value, "1"];
  const n = BigInt(parts[0]), d = BigInt(parts[1]);
  if (n > BigInt(Number.MAX_SAFE_INTEGER) || d > BigInt(Number.MAX_SAFE_INTEGER) || d === BigInt(0)) return invalid("The exact requested time exceeds the supported representation.");
  return makeEditorialRational(Number(n), Number(d));
}
export function studioChatEditTimeLabel(value: EditorialRational): string { const t = validateEditorialRational(value); return t.denominator === 1 ? String(t.numerator) : `${t.numerator}/${t.denominator}`; }
export function validateStudioChatEditIntent(value: unknown): StudioChatEditIntent {
  const input = cloneStudioJson(value), raw = input as Record<string, unknown>;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid();
  if (raw.kind === "title-text") { exact(raw, "kind,text"); text(raw.text); return { kind: "title-text", text: raw.text }; }
  if (raw.kind === "audio-gain") {
    exact(raw, "kind,mode,gainDb");
    if ((raw.mode !== "relative" && raw.mode !== "absolute") || typeof raw.gainDb !== "number" || !Number.isFinite(raw.gainDb) || Object.is(raw.gainDb, -0) || raw.gainDb < (raw.mode === "absolute" ? -60 : -72) || raw.gainDb > (raw.mode === "absolute" ? 12 : 72) || (raw.mode === "relative" && raw.gainDb === 0)) return invalid("Specify relative dB change or an absolute gain from -60 to 12 dB.");
    return { kind: "audio-gain", mode: raw.mode, gainDb: raw.gainDb };
  }
  if (raw.kind === "move-layer") {
    exact(raw, raw.mode === "relative" ? "kind,mode,direction,seconds" : "kind,mode,seconds");
    if ((raw.mode !== "relative" && raw.mode !== "absolute") || typeof raw.seconds !== "string" || (raw.mode === "relative" && raw.direction !== "earlier" && raw.direction !== "later")) return invalid();
    const seconds = studioChatEditSeconds(raw.seconds);
    if (raw.mode === "relative" && seconds.numerator === 0) return invalid("A relative move must change the exact start.");
    const normalized = studioChatEditTimeLabel(seconds);
    return raw.mode === "relative" ? { kind: "move-layer", mode: "relative", direction: raw.direction as "earlier" | "later", seconds: normalized } : { kind: "move-layer", mode: "absolute", seconds: normalized };
  }
  return invalid();
}

/** Whole-instruction grammar, not keyword/fragment extraction. Quoted title text
 * may contain conjunctions; everything outside that one value must match. */
export function parseStudioChatEditInstruction(value: string): StudioChatEditIntent | null {
  if (typeof value !== "string" || value.length > 2048 || /[\r\n\u0000-\u001f\u007f]/u.test(value)) return null;
  const input = value.trim().replace(/^please\s+/iu, "").replace(/[.!]$/u, "").trim();
  let match = /^(?:change|set|replace)\s+(?:the\s+)?(?:selected\s+)?title(?:\s+text)?\s+(?:to|with)\s+(?:"([^"\r\n]+)"|'([^'\r\n]+)'|“([^”\r\n]+)”|‘([^’\r\n]+)’)$/iu.exec(input);
  if (match) { try { return validateStudioChatEditIntent({ kind: "title-text", text: match.slice(1).find(item => item !== undefined) }); } catch { return null; } }
  const target = "(?:the\\s+)?(?:selected\\s+)?(?:audio(?:\\s+(?:layer|gain))?|soundtrack(?:\\s+gain)?|music(?:\\s+gain)?)";
  match = new RegExp(`^(?:set|change)\\s+${target}\\s+(?:gain\\s+)?to\\s+([+-]?\\d+(?:\\.\\d{1,6})?)\\s*dB$`, "iu").exec(input);
  if (match) { try { return validateStudioChatEditIntent({ kind: "audio-gain", mode: "absolute", gainDb: Number(match[1]) }); } catch { return null; } }
  match = new RegExp(`^(lower|reduce|decrease|raise|increase)\\s+${target}\\s+(?:gain\\s+)?by\\s+(\\d+(?:\\.\\d{1,6})?)\\s*dB$`, "iu").exec(input);
  if (match) { try { return validateStudioChatEditIntent({ kind: "audio-gain", mode: "relative", gainDb: Number(match[2]) * (/^(?:lower|reduce|decrease)$/iu.test(match[1]) ? -1 : 1) }); } catch { return null; } }
  match = new RegExp(`^make\\s+${target}\\s+(\\d+(?:\\.\\d{1,6})?)\\s*dB\\s+(quieter|louder)$`, "iu").exec(input);
  if (match) { try { return validateStudioChatEditIntent({ kind: "audio-gain", mode: "relative", gainDb: Number(match[1]) * (match[2].toLowerCase() === "quieter" ? -1 : 1) }); } catch { return null; } }
  const words: Record<string, string> = { zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10" };
  const amount = "(\\d+(?:\\.\\d{1,9})?|\\d+\\/\\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten)", moveTarget = "(?:the\\s+)?(?:selected\\s+)?(?:layer|title(?:\\s+layer)?|audio(?:\\s+layer)?|soundtrack|video(?:\\s+layer)?|image(?:\\s+layer)?)", preserve = "(?:,?\\s+keeping\\s+its\\s+duration)?";
  match = new RegExp(`^move\\s+${moveTarget}\\s+(?:by\\s+)?${amount}\\s+seconds?\\s+(earlier|later)${preserve}$`, "iu").exec(input);
  if (match) { try { return validateStudioChatEditIntent({ kind: "move-layer", mode: "relative", direction: match[2].toLowerCase(), seconds: words[match[1].toLowerCase()] ?? match[1] }); } catch { return null; } }
  match = new RegExp(`^move\\s+${moveTarget}\\s+to\\s+${amount}\\s+seconds?${preserve}$`, "iu").exec(input);
  if (match) { try { return validateStudioChatEditIntent({ kind: "move-layer", mode: "absolute", seconds: words[match[1].toLowerCase()] ?? match[1] }); } catch { return null; } }
  return null;
}
export function assertStudioChatEditInstruction(text: string, intent: unknown, layerType?: LayerV2["type"]): StudioChatEditIntent {
  const parsed = parseStudioChatEditInstruction(text), candidate = validateStudioChatEditIntent(intent);
  if (parsed === null || JSON.stringify(parsed) !== JSON.stringify(candidate)) return invalid("Ask for exactly one supported edit, with an explicit value. Compound or ambiguous instructions cannot be reduced to a convenient fragment.");
  if (candidate.kind === "move-layer") {
    const named = /^\s*(?:please\s+)?move\s+(?:the\s+)?(?:selected\s+)?(title|audio|soundtrack|video|image)\b/iu.exec(text)?.[1]?.toLowerCase();
    const expected = named === "title" ? "TEXT" : named === "audio" || named === "soundtrack" ? "AUDIO" : named === "video" ? "VIDEO" : named === "image" ? "IMAGE" : null;
    if (expected !== null && layerType !== expected) return invalid("The named layer type must match the explicitly selected saved layer.");
  }
  return candidate;
}

export function validateStudioChatEditProposal(value: unknown): StudioChatEditProposal {
  const raw = exact(cloneStudioJson(value), "format,turnId,projectId,shotId,compositionId,layerId,layerType,layerName,expectedRevision,expectedCompositionRevision,expectedHeadDigest,beforeLayerDigest,intent,before,after,preserved,command,idempotencyKey,actor,proposalDigest");
  if (raw.format !== "studio-chat-edit-proposal-v1" || raw.actor !== "studio-chat-editorial") return invalid();
  assertStudioId(raw.projectId, "project"); assertStudioId(raw.shotId, "shot"); id(raw.compositionId, "composition"); id(raw.layerId, "layer"); text(raw.turnId, 128); text(raw.layerName, 160); integer(raw.expectedRevision); integer(raw.expectedCompositionRevision); hash(raw.expectedHeadDigest); hash(raw.beforeLayerDigest); hash(raw.proposalDigest); text(raw.before, 1024); text(raw.after, 1024);
  if (!["TEXT", "AUDIO", "VIDEO", "IMAGE", "NESTED_COMPOSITION"].includes(String(raw.layerType)) || typeof raw.idempotencyKey !== "string" || !/^chat_edit_[a-f0-9]{64}$/u.test(raw.idempotencyKey)) return invalid();
  const intent = validateStudioChatEditIntent(raw.intent);
  if (Object.entries(intent).some(([key, value]) => (raw.intent as Record<string, unknown>)[key] !== value)) return invalid("Stored edit intent must use its normalized exact form.");
  if (!Array.isArray(raw.preserved) || raw.preserved.length < 1 || raw.preserved.length > 8) return invalid();
  raw.preserved.forEach(item => text(item, 256));
  const command = raw.command as Record<string, unknown>;
  exact(command, "projectId,compositionId,layerId,expectedRevision,expectedCompositionRevision,requestedAt,operation," + (intent.kind === "move-layer" ? "start" : "changes"));
  for (const key of ["projectId", "compositionId", "layerId", "expectedRevision", "expectedCompositionRevision"]) if (command[key] !== raw[key]) return invalid();
  time(command.requestedAt);
  if (intent.kind === "move-layer") { if (command.operation !== "MOVE_LAYER_TIME") return invalid(); validateEditorialRational(command.start); }
  else {
    if (command.operation !== "SET_LAYER_PROPERTIES" || raw.layerType !== (intent.kind === "title-text" ? "TEXT" : "AUDIO")) return invalid();
    const changes = exact(command.changes, intent.kind === "title-text" ? "text" : "audio");
    if (intent.kind === "title-text") {
      const properties = exact(changes.text, "text,fontRef,fontSizePx,color"); text(properties.text);
      if (properties.text !== intent.text || properties.fontRef !== "ARIAL_REGULAR" || !Number.isInteger(properties.fontSizePx) || Number(properties.fontSizePx) < 8 || Number(properties.fontSizePx) > 256 || typeof properties.color !== "string" || !/^#[A-F0-9]{6}$/u.test(properties.color)) return invalid();
    } else {
      const properties = exact(changes.audio, "gainDb,fadeIn,fadeOut,muted");
      if (typeof properties.gainDb !== "number" || !Number.isFinite(properties.gainDb) || properties.gainDb < -60 || properties.gainDb > 12 || typeof properties.muted !== "boolean") return invalid();
      validateEditorialRational(properties.fadeIn); validateEditorialRational(properties.fadeOut);
    }
  }
  return raw as unknown as StudioChatEditProposal;
}
export function validateStudioChatEditReceipt(value: unknown): StudioChatEditReceipt {
  const raw = exact(cloneStudioJson(value), "format,proposalDigest,operation,appliedRevision,appliedCompositionRevision,appliedAt,commitHash,compositionId,layerId,before,after,currentRevision,currentCompositionRevision,currentMatchesApplied,providerRequests,generationAllowed");
  if (raw.format !== "studio-chat-edit-receipt-v1" || !["SET_LAYER_PROPERTIES", "MOVE_LAYER_TIME"].includes(String(raw.operation)) || raw.providerRequests !== 0 || raw.generationAllowed !== false || typeof raw.currentMatchesApplied !== "boolean") return invalid();
  hash(raw.proposalDigest); hash(raw.commitHash); time(raw.appliedAt); id(raw.compositionId, "composition"); id(raw.layerId, "layer"); text(raw.before, 1024); text(raw.after, 1024);
  for (const key of ["appliedRevision", "appliedCompositionRevision", "currentRevision", "currentCompositionRevision"]) integer(raw[key]);
  if (Number(raw.currentRevision) < Number(raw.appliedRevision) || Number(raw.currentCompositionRevision) < Number(raw.appliedCompositionRevision)) return invalid();
  return raw as unknown as StudioChatEditReceipt;
}
