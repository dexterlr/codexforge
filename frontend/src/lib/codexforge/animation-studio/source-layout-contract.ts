/** Deterministic document layout only: never story interpretation or execution.
 * Server consumers use the existing canonical hash; clients import types only.
 * Source ranges always address the unchanged original, including CR/LF bytes. */
import type { StudioId } from "./domain";
import { assertStudioId } from "./workspace";
import { ProductionPlanError } from "./production-plan-contract";
import { hashJarvisChatCanonicalJson as digest, hashJarvisChatSha256 as sha, serializeJarvisChatCanonicalJson as canonical } from "../jarvis-chat/jarvis-chat-crypto";

export const SOURCE_LAYOUT_PARSER_VERSION = "fountain-subset-v1" as const;
export const SOURCE_LAYOUT_TYPES = ["heading", "action", "character", "character-extension", "dialogue", "parenthetical", "text", "blank", "unsupported"] as const;
export type SourceLayoutMode = "fountain" | "text";
export type SourceLayoutType = typeof SOURCE_LAYOUT_TYPES[number];
export type SourceLayoutIdentity = { projectId: StudioId<"project">; sourceVersion: number; sourceSha256: string; parserVersion: typeof SOURCE_LAYOUT_PARSER_VERSION; mode: SourceLayoutMode };
export type SourceLayoutRecord = {
  id: string; type: SourceLayoutType; start: number; end: number; startByte: number; endByte: number;
  lineStart: number; lineEnd: number; groupId: string; speakerId: string | null; dialogueId: string | null; reason: string | null;
};
export type SourceLayoutDocument = {
  format: "studio-source-layout-v1"; binding: string; identity: SourceLayoutIdentity;
  sourceLength: number; sourceBytes: number; records: SourceLayoutRecord[]; warnings: string[];
};
export type SourceLayoutAssignment = Pick<SourceLayoutRecord, "id" | "type" | "groupId" | "speakerId" | "dialogueId">;
export type SourceLayoutProvenance = { kind: "parser-interpretation" | "user-correction"; requestedAt: string; reviewedAt: string | null };
export type SourceLayoutOverlay = {
  format: "studio-source-layout-overlay-v1"; id: string; layoutBinding: string; identity: SourceLayoutIdentity;
  version: number; assignments: SourceLayoutAssignment[]; provenance: SourceLayoutProvenance; reviewStatus: "draft" | "reviewed";
};
export const SOURCE_LAYOUT_SCOPE = Object.freeze([
  "Full original UTF-8 text up to16KiB; no AI-request chunking. Original CRLF, CR, LF, tabs and Unicode are preserved. Existing import policy rejects BOM and invalid Unicode rather than stripping bytes.",
  "Fountain subset: blank-line scene headings and character cues, . forced headings, ! forced action, @ forced character, one inline character extension, multiline dialogue, simple standalone parentheticals and a line of two or more spaces within dialogue.",
  "Notes, boneyards, title material, sections/synopses, transitions, lyrics, dual dialogue, emphasis/escape markup and unsupported or malformed parenthetical syntax remain visible source-linked unsupported records. No styling is rendered.",
  "Uppercase text can be ambiguous under Fountain rules. Review the interpretation; use explicit corrections. Ordinary text mode never infers screenplay elements. Layout approval is not semantic story completeness."
]);
const fail = (message: string): never => { throw new ProductionPlanError("PLAN_LAYOUT_INVALID", message); };
const byteLength = (value: string) => new TextEncoder().encode(value).byteLength;
function exact(value: unknown, keys: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return fail("Use ordinary source-layout objects.");
  const properties = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).length !== Object.keys(properties).length || Object.keys(properties).sort().join() !== keys.split(",").sort().join()
    || Object.values(properties).some(p => !("value" in p) || !p.enumerable)) return fail("Unknown, missing or unsafe source-layout fields.");
  return value as Record<string, unknown>;
}
function array(value: unknown, maximum: number): unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return fail("Use a source-layout array.");
  const length = Object.getOwnPropertyDescriptor(value, "length")?.value;
  if (!Number.isSafeInteger(length) || length < 0 || length > maximum || Reflect.ownKeys(value).length !== length + 1) return fail("Source-layout array exceeds its source-bound capacity or is sparse.");
  for (let n = 0; n < length; n++) { const p = Object.getOwnPropertyDescriptor(value, String(n)); if (!p || !("value" in p) || !p.enumerable) return fail("Unsafe source-layout array entry."); }
  return value;
}
function positive(value: unknown): asserts value is number { if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) fail("Use a positive version number."); }
function stamp(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) fail("Use an exact UTC layout timestamp.");
}
function sourceText(value: unknown): asserts value is string {
  if (typeof value !== "string" || !value.trim() || byteLength(value) > 16_384
    || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufeff]/u.test(value)) fail("Layout requires unchanged, nonblank, valid UTF-8 source of at most16KiB. BOM/control text is not silently removed.");
}
type PhysicalLine = { start: number; bodyEnd: number; end: number; n: number; body: string };
function sourceLines(text: string): PhysicalLine[] {
  const result: PhysicalLine[] = []; let start = 0, n = 1;
  for (let at = 0; at < text.length; at++) if (text[at] === "\r" || text[at] === "\n") {
    const bodyEnd = at; if (text[at] === "\r" && text[at + 1] === "\n") at++;
    result.push({ start, bodyEnd, end: at + 1, n: n++, body: text.slice(start, bodyEnd) }); start = at + 1;
  }
  if (start < text.length) result.push({ start, bodyEnd: text.length, end: text.length, n, body: text.slice(start) });
  return result;
}
const blank = (line: PhysicalLine | undefined) => !line || /^[ \t]*$/u.test(line.body);
const simpleParenthetical = (text: string) => /^\([^()\r\n]+\)$/u.test(text);
function cueParts(body: string): { extensionAt: number | null; forced: boolean } | null {
  const trimmed = body.trim(), forced = trimmed.startsWith("@"), content = forced ? trimmed.slice(1) : trimmed;
  const opening = content.indexOf("(");
  const name = (opening < 0 ? content : content.slice(0, opening)).trimEnd();
  if (!name || !/\p{L}/u.test(name) || /[\[\]{}<>:=~^!*\\/]/u.test(name) || (!forced && name !== name.toUpperCase())) return null;
  if (opening >= 0 && !simpleParenthetical(content.slice(opening))) return null;
  return { forced, extensionAt: opening < 0 ? null : body.indexOf("(") };
}
type PendingRecord = Omit<SourceLayoutRecord, "id" | "groupId" | "speakerId" | "dialogueId"> & { group: number; speaker: number | null; dialogue: number | null };

export function parseSourceLayout(input: { projectId: StudioId<"project">; sourceVersion: number; text: string; mode: SourceLayoutMode }): SourceLayoutDocument {
  const raw = exact(input, "projectId,sourceVersion,text,mode");
  try { assertStudioId(raw.projectId, "project"); } catch { return fail("Layout requires the saved project identity."); }
  positive(raw.sourceVersion); sourceText(raw.text);
  if (raw.mode !== "fountain" && raw.mode !== "text") return fail("Choose Fountain or ordinary text explicitly.");
  const text = raw.text, identity: SourceLayoutIdentity = { projectId: raw.projectId as StudioId<"project">, sourceVersion: raw.sourceVersion,
    sourceSha256: sha(text), parserVersion: SOURCE_LAYOUT_PARSER_VERSION, mode: raw.mode };
  const binding = digest(identity), offsets = new Array<number>(text.length + 1).fill(-1);
  let unitAt = 0, bytes = 0; offsets[0] = 0;
  for (const character of text) { unitAt += character.length; bytes += byteLength(character); offsets[unitAt] = bytes; }
  const lines = sourceLines(text), records: PendingRecord[] = [];
  let activeCue: number | null = null, special: "note" | "boneyard" | null = null;
  const firstMaterial = lines.findIndex(line => !blank(line));
  const titleStart = raw.mode === "fountain" && /^[A-Za-z][A-Za-z ]*:/u.test(lines[firstMaterial]?.body.trimStart() ?? "") ? firstMaterial : -1;
  let title = false, unsupportedContinuation: string | null = null;
  const add = (line: PhysicalLine, type: SourceLayoutType, reason: string | null = null, start = line.start, end = line.end, group?: number, speaker: number | null = null) => {
    const index = records.length;
    records.push({ type, start, end, startByte: offsets[start], endByte: offsets[end], lineStart: line.n, lineEnd: line.n,
      group: group ?? index, speaker, dialogue: null, reason });
    return index;
  };
  const simple = (line: PhysicalLine, type: SourceLayoutType, reason: string | null = null) => {
    const previous = records.at(-1), same = previous && previous.type === type && previous.reason === reason && previous.end === line.start;
    if (same && type === "blank") {
      previous.end = line.end; previous.endByte = offsets[line.end]; previous.lineEnd = line.n;
      return records.length - 1;
    }
    return add(line, type, reason, line.start, line.end, same ? previous.group : undefined);
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index], trimmed = line.body.trim(), beforeBlank = blank(lines[index - 1]), afterBlank = blank(lines[index + 1]);
    if (raw.mode === "text") { simple(line, trimmed ? "text" : "blank"); continue; }
    if (index === titleStart) title = true;
    if (special) {
      simple(line, "unsupported", special === "note" ? "Fountain note retained without interpretation." : "Fountain boneyard/comment retained without removal.");
      if (line.body.includes(special === "note" ? "]]" : "*/")) special = null;
      activeCue = null; continue;
    }
    if (title) {
      if (trimmed) { simple(line, "unsupported", "Title-page material retained; this subset does not interpret title fields."); continue; }
      title = false;
    }
    if (unsupportedContinuation) {
      if (trimmed) { simple(line, "unsupported", unsupportedContinuation); continue; }
      unsupportedContinuation = null;
    }
    const noteAt = line.body.indexOf("[["), commentAt = line.body.indexOf("/*");
    if (noteAt >= 0 || commentAt >= 0) {
      const note = noteAt >= 0 && (commentAt < 0 || noteAt < commentAt), markerAt = note ? noteAt : commentAt;
      if (line.body.indexOf(note ? "]]" : "*/", markerAt + 2) < 0) special = note ? "note" : "boneyard";
      simple(line, "unsupported", note ? "Fountain note retained without interpretation." : "Fountain boneyard/comment retained without removal."); activeCue = null; continue;
    }
    if (activeCue !== null && /^ {2,}$/u.test(line.body)) { add(line, "dialogue", null, line.start, line.end, activeCue, activeCue); continue; }
    if (!trimmed) { simple(line, "blank"); activeCue = null; continue; }
    if (/^[#=~>]/u.test(trimmed) || /\^$/u.test(trimmed) || /[\[\]_*\\]/u.test(trimmed)
      || beforeBlank && afterBlank && /^[^a-z]*TO:$/u.test(line.body.trimStart())) {
      if (activeCue !== null || /\^$/u.test(trimmed)) unsupportedContinuation = "Continuation of unsupported dialogue syntax retained without inferred block associations.";
      simple(line, "unsupported", "Retained Fountain section, synopsis, page break, lyric, transition, dual-dialogue or markup syntax outside this subset."); activeCue = null; continue;
    }
    if (trimmed.startsWith("!")) { simple(line, "action"); activeCue = null; continue; }
    const forcedHeading = /^\.[\p{L}\p{N}]/u.test(trimmed);
    const headingLike = /^(?:INT\.?\/EXT|INT|EXT|EST|I\/E)(?:\.|\s)/iu.test(trimmed);
    if (forcedHeading || headingLike) {
      if (forcedHeading || beforeBlank && afterBlank) add(line, "heading");
      else simple(line, "unsupported", "Heading-like text lacks this subset's Fountain blank-line separation; review or correct its type.");
      activeCue = null; continue;
    }
    const cue = cueParts(line.body);
    if (cue?.forced && !afterBlank) {
      const split = cue.extensionAt === null ? line.end : line.start + cue.extensionAt;
      activeCue = add(line, "character", null, line.start, split);
      if (split < line.end) add(line, "character-extension", null, split, line.end, activeCue, activeCue);
      continue;
    }
    if (activeCue !== null) {
      if (simpleParenthetical(trimmed)) add(line, "parenthetical", null, line.start, line.end, activeCue, activeCue);
      else if (trimmed.startsWith("(") || trimmed.endsWith(")")) { simple(line, "unsupported", "Unsupported or malformed standalone parenthetical retained."); activeCue = null; }
      else add(line, "dialogue", null, line.start, line.end, activeCue, activeCue);
      continue;
    }
    if (cue && (cue.forced || beforeBlank) && !afterBlank) {
      const split = cue.extensionAt === null ? line.end : line.start + cue.extensionAt;
      activeCue = add(line, "character", null, line.start, split);
      if (split < line.end) add(line, "character-extension", null, split, line.end, activeCue, activeCue);
      continue;
    }
    if (trimmed.startsWith("@") || trimmed.startsWith("(") || /^[\p{Lu}\p{Lt}][^\n]*\([^)]*\):/u.test(trimmed))
      simple(line, "unsupported", "Unsupported/orphaned cue, extension or inline dialogue notation retained for correction.");
    else simple(line, "action");
  }
  const groupDialogues = new Map<number, number[]>();
  for (const [index, record] of records.entries()) if (record.type === "dialogue") {
    if (!groupDialogues.has(record.group)) groupDialogues.set(record.group, []);
    groupDialogues.get(record.group)!.push(index);
  }
  for (const [index, record] of records.entries()) if (["character", "character-extension", "parenthetical"].includes(record.type)) {
    const dialogues = groupDialogues.get(record.group) ?? [];
    if (!dialogues.length) { record.type = "unsupported"; record.reason = "Cue block has no supported dialogue; source retained for correction."; record.speaker = null; }
    else if (record.type === "parenthetical") record.dialogue = (dialogues.find(n => n > index) ?? dialogues.at(-1))!;
  }
  const ids = records.map(record => digest({ format: "studio-source-layout-record-v1", binding, start: record.start, end: record.end }));
  const result: SourceLayoutDocument = { format: "studio-source-layout-v1", binding, identity, sourceLength: text.length, sourceBytes: bytes,
    records: records.map(({ group, speaker, dialogue, ...record }, index) => ({ ...record, id: ids[index], groupId: ids[group],
      speakerId: speaker === null ? null : ids[speaker], dialogueId: dialogue === null ? null : ids[dialogue] })),
    warnings: [...SOURCE_LAYOUT_SCOPE] };
  return result;
}

export function validateSourceLayout(value: unknown, text: string): SourceLayoutDocument {
  const raw = exact(value, "format,binding,identity,sourceLength,sourceBytes,records,warnings");
  const identity = exact(raw.identity, "projectId,sourceVersion,sourceSha256,parserVersion,mode");
  const expected = parseSourceLayout({ projectId: identity.projectId as StudioId<"project">, sourceVersion: identity.sourceVersion as number, text, mode: identity.mode as SourceLayoutMode });
  if (typeof identity.sourceSha256 !== "string" || typeof identity.parserVersion !== "string" || typeof raw.format !== "string"
    || typeof raw.binding !== "string" || typeof raw.sourceLength !== "number" || typeof raw.sourceBytes !== "number") fail("Invalid layout identity or length fields.");
  array(raw.records, text.length).forEach(value => {
    const record = exact(value, "id,type,start,end,startByte,endByte,lineStart,lineEnd,groupId,speakerId,dialogueId,reason");
    for (const key of ["id", "type", "groupId"]) if (typeof record[key] !== "string") fail("Invalid layout record text field.");
    for (const key of ["speakerId", "dialogueId", "reason"]) if (record[key] !== null && typeof record[key] !== "string") fail("Invalid nullable layout field.");
    for (const key of ["start", "end", "startByte", "endByte", "lineStart", "lineEnd"]) if (typeof record[key] !== "number" || !Number.isSafeInteger(record[key]) || Object.is(record[key], -0)) fail("Invalid layout source coordinates.");
  });
  array(raw.warnings, SOURCE_LAYOUT_SCOPE.length).forEach(item => { if (typeof item !== "string") fail("Invalid layout scope warning."); });
  // Comparing with regenerated source-bound records prevents forged offsets,
  // IDs, byte coordinates, categories, relations or omitted source material.
  if (canonical(raw) !== canonical(expected)) fail("Saved parser layout does not match the unchanged original and parser/mode identity.");
  return expected;
}

export function sourceLayoutAssignments(layout: SourceLayoutDocument): SourceLayoutAssignment[] {
  return layout.records.map(({ id, type, groupId, speakerId, dialogueId }) => ({ id, type, groupId, speakerId, dialogueId }));
}
function assignmentsFor(base: SourceLayoutDocument, value: unknown): SourceLayoutAssignment[] {
  const values = array(value, base.records.length);
  if (values.length !== base.records.length) return fail("A layout overlay must account for every original record exactly once.");
  const assignments = values.map((value, index) => {
    const item = exact(value, "id,type,groupId,speakerId,dialogueId");
    if (item.id !== base.records[index].id || !SOURCE_LAYOUT_TYPES.includes(item.type as SourceLayoutType)
      || typeof item.groupId !== "string" || item.speakerId !== null && typeof item.speakerId !== "string"
      || item.dialogueId !== null && typeof item.dialogueId !== "string") return fail("Overlay IDs, order, type or association fields are invalid.");
    return { ...item } as SourceLayoutAssignment;
  });
  const byId = new Map(assignments.map(item => [item.id, item])), groups = new Map<string, SourceLayoutAssignment[]>();
  let lastGroup: string | null = null;
  for (const item of assignments) {
    if (item.groupId !== lastGroup) {
      if (groups.has(item.groupId) || item.groupId !== item.id) fail("A grouping must be contiguous and use its first stable record ID.");
      groups.set(item.groupId, []); lastGroup = item.groupId;
    }
    groups.get(item.groupId)!.push(item);
    if (["dialogue", "parenthetical", "character-extension"].includes(item.type)) {
      const speaker = item.speakerId === null ? null : byId.get(item.speakerId);
      if (!speaker || speaker.id === item.id || speaker.type !== "character" || speaker.groupId !== item.groupId) fail("Dialogue, extension and parenthetical need an explicit character in the same contiguous block.");
    } else if (item.speakerId !== null) fail("Only dialogue, extension and parenthetical records may name a speaker.");
    if (item.type === "parenthetical") {
      const dialogue = item.dialogueId === null ? null : byId.get(item.dialogueId);
      if (!dialogue || dialogue.id === item.id || dialogue.type !== "dialogue" || dialogue.groupId !== item.groupId || dialogue.speakerId !== item.speakerId) fail("Parenthetical association requires an explicit dialogue record for the same character and block.");
    } else if (item.dialogueId !== null) fail("Only a parenthetical may select a dialogue association.");
  }
  for (const items of groups.values()) {
    if (items.some(item => ["character", "character-extension", "dialogue", "parenthetical"].includes(item.type))) {
      if (items[0].type !== "character" || items.filter(item => item.type === "character").length !== 1
        || !items.some(item => item.type === "dialogue") || items.some(item => !["character", "character-extension", "dialogue", "parenthetical"].includes(item.type))) fail("A dialogue block must start with one character and contain associated dialogue, not unrelated material.");
    } else if (items.some(item => item.type !== items[0].type)) fail("Non-dialogue grouping cannot silently combine unlike element types.");
  }
  return assignments;
}
export function applySourceLayoutOverlay(base: SourceLayoutDocument, assignments: unknown, provenance: SourceLayoutProvenance, version: number, reviewStatus: "draft" | "reviewed" = "draft"): SourceLayoutOverlay {
  positive(version);
  const p = exact(provenance, "kind,requestedAt,reviewedAt"); stamp(p.requestedAt);
  if (p.kind !== "parser-interpretation" && p.kind !== "user-correction") fail("Layout provenance must distinguish parsing from a user correction.");
  if (reviewStatus !== "draft" && reviewStatus !== "reviewed") fail("Unsupported layout review status.");
  if (reviewStatus === "reviewed") {
    stamp(p.reviewedAt); if (p.kind !== "user-correction" || p.reviewedAt < p.requestedAt) fail("Only an explicit user review can approve this exact overlay.");
  } else if (p.reviewedAt !== null) fail("Draft layout cannot carry an approval timestamp.");
  const content = { format: "studio-source-layout-overlay-v1" as const, layoutBinding: base.binding, identity: { ...base.identity }, version,
    assignments: assignmentsFor(base, assignments), provenance: { ...p } as SourceLayoutProvenance, reviewStatus };
  if (p.kind === "parser-interpretation" && canonical(content.assignments) !== canonical(sourceLayoutAssignments(base))) fail("Parser provenance cannot conceal a user correction; retain the exact initial interpretation.");
  return { ...content, id: digest(content) };
}
export function validateSourceLayoutOverlay(value: unknown, base: SourceLayoutDocument, text: string): SourceLayoutOverlay {
  const verified = validateSourceLayout(base, text);
  const raw = exact(value, "format,id,layoutBinding,identity,version,assignments,provenance,reviewStatus");
  const identity = exact(raw.identity, "projectId,sourceVersion,sourceSha256,parserVersion,mode");
  if (typeof raw.format !== "string" || typeof raw.id !== "string" || typeof raw.layoutBinding !== "string"
    || Object.entries(identity).some(([key, value]) => typeof value !== (key === "sourceVersion" ? "number" : "string"))) fail("Invalid overlay source identity.");
  const expected = applySourceLayoutOverlay(verified, raw.assignments, raw.provenance as SourceLayoutProvenance, raw.version as number, raw.reviewStatus as "draft" | "reviewed");
  if (canonical(raw) !== canonical(expected)) fail("Layout overlay does not match its source/parser/mode version and explicit decisions.");
  return expected;
}
export function sourceLayoutIsStale(layout: SourceLayoutDocument | SourceLayoutOverlay, current: { projectId: string; sourceVersion: number; sourceSha256: string }): boolean {
  return layout.identity.projectId !== current.projectId || layout.identity.sourceVersion !== current.sourceVersion
    || layout.identity.sourceSha256 !== current.sourceSha256 || layout.identity.parserVersion !== SOURCE_LAYOUT_PARSER_VERSION;
}
export function reviewedSourceLayoutReference(base: SourceLayoutDocument, overlay: SourceLayoutOverlay, text: string) {
  const verified = validateSourceLayoutOverlay(overlay, base, text);
  if (verified.reviewStatus !== "reviewed") throw new ProductionPlanError("PLAN_LAYOUT_UNREVIEWED", "Review the exact source layout before referencing its records. This grants no model or execution authority.");
  return { format: "studio-reviewed-layout-reference-v1" as const, layoutBinding: base.binding, overlayId: verified.id, overlayVersion: verified.version,
    identity: { ...verified.identity }, recordIds: verified.assignments.map(item => item.id), semanticCompleteness: false as const, executionAuthority: false as const };
}
