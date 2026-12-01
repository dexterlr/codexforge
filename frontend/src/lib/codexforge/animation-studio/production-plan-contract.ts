/** Planning documents only. These contracts grant no job, gate, render or edit authority.
 * Runtime hashing is server-only; client components import types only. */
import type { StudioId } from "./domain";
import { assertStudioId } from "./workspace";
import { cloneStudioJson } from "./validation";
import { assertCreatorJsonHasUniqueObjectKeys, CreatorDuplicateJsonKeyError } from "../creator/creator-contract.server";
import { hashJarvisChatCanonicalJson as digest, hashJarvisChatSha256 as sha, serializeJarvisChatCanonicalJson as canonical } from "../jarvis-chat/jarvis-chat-crypto";
import { validateSourceBreakdownResponse, resolveSourceBreakdown, type SourceBreakdownResponse } from "./production-plan-breakdown";

export const PRODUCTION_PLAN_LIMITS = Object.freeze({ sourceBytes: 16_384, sections: 64, sectionLines: 8, sectionBytes: 256, continuity: 4, continuityBytes: 384, instructionBytes: 160, titleBytes: 64, revisions: 128, receipts: 128, recordBytes: 131_072 });
export type ProductionPlanLine = { n: number; text: string };
export type ProductionPlanSection = { index: number; lines: ProductionPlanLine[] };
export type ProductionPlanSource = { fileName: string; title: string; text: string; sha256: string; sections: ProductionPlanSection[]; planningCapacityExceeded?: true };
export type ProductionPlanContinuity = { category: "character" | "environment" | "prop" | "rule"; name: string; fact: string };
export type ProductionPlanContinuityEntry = ProductionPlanContinuity;
export type ProductionPlanModelInput = { source: { title: string; lines: ProductionPlanLine[] }; continuity: ProductionPlanContinuity[]; instruction: string; requestId: string; signal?: AbortSignal };
export type ProductionPlanModelResponse = { kind: "plan" | "clarification"; summary: string; characters: { name: string; detail: string; line: number | null }[]; environments: { name: string; detail: string; line: number | null }[]; props: { name: string; detail: string; line: number | null }[]; beats: { text: string; line: number | null }[]; risks: { text: string; line: number | null }[] };
export type ProductionPlanProvenance = { adapterId: string; model: string; modelDigest: string; requestDigest: string; responseDigest: string };
export type ProductionPlanChoiceGroup = "characters" | "environments" | "props" | "beats" | "risks" | "suggestions";
export type ProductionPlanContinuityOrigin = { kind: "user-supplied"; savedRevision: number } | { kind: "approved-choice"; savedRevision: number; sectionIndex: number; approvedPlanRevision: number; proposalDigest: string; group: ProductionPlanChoiceGroup; index: number };
export type ProductionPlanEvidence = {
  projectDigest: string;
  source: { sha256: string; version: number; sectionIndex: number; entries: { index: number; n: number; text: string }[] };
  continuity: { version: number; entries: (ProductionPlanContinuity & { index: number; origin: ProductionPlanContinuityOrigin })[] };
};
export type ProductionPlanSectionPlanV1 = { sectionIndex: number; contextDigest: string; proposalDigest: string; requestId: string; response: ProductionPlanModelResponse; provenance: ProductionPlanProvenance; review: "pending" | "accepted" | "rejected" };
export type ProductionPlanSectionPlan = { sectionIndex: number; contextDigest: string; proposalDigest: string; requestId: string; interpretation: ProductionPlanModelResponse; evidence: ProductionPlanEvidence; provenance: ProductionPlanProvenance; review: "pending" | "accepted" | "rejected"; reviewRevision: number | null };
export type ProductionPlanRecordV1 = {
  format: "studio-production-plan-v1"; projectId: StudioId<"project">; revision: number; previousHash: string | null;
  source: ProductionPlanSource | null; continuity: ProductionPlanContinuity[]; sectionPlans: ProductionPlanSectionPlanV1[];
  pending: { requestId: string; sectionIndex: number; contextDigest: string; sessionId: string } | null;
  lastError: string | null; receipts: { keyHash: string; requestDigest: string; action: ProductionPlanAction["action"] }[];
};
export type ProductionPlanRecordV2 = Omit<ProductionPlanRecordV1, "format" | "sectionPlans"> & {
  format: "studio-production-plan-v2"; sourceVersion: number; continuityVersion: number;
  continuityOrigins: ProductionPlanContinuityOrigin[]; sectionPlans: ProductionPlanSectionPlan[];
};
export type ProductionPlanSectionPlanV3 = Omit<ProductionPlanSectionPlan, "interpretation"> & { interpretation: SourceBreakdownResponse };
export type ProductionPlanRecordV3 = Omit<ProductionPlanRecordV2, "format" | "sectionPlans"> & { format: "studio-production-plan-v3"; sectionPlans: ProductionPlanSectionPlanV3[] };
export type ProductionPlanRecord = ProductionPlanRecordV1 | ProductionPlanRecordV2 | ProductionPlanRecordV3;
export function isProductionPlanRecordV2(value: ProductionPlanRecord): value is ProductionPlanRecordV2 { return value.format === "studio-production-plan-v2"; }
export function isProductionPlanRecordV3(value: ProductionPlanRecord): value is ProductionPlanRecordV3 { return value.format === "studio-production-plan-v3"; }
export function isVersionedProductionPlanRecord(value: ProductionPlanRecord): value is ProductionPlanRecordV2 | ProductionPlanRecordV3 { return value.format === "studio-production-plan-v2" || value.format === "studio-production-plan-v3"; }
type Common = { projectId: StudioId<"project">; expectedRevision: number; requestedAt: string };
export type ProductionPlanAction = (Common & { action: "import"; fileName: string; title: string; text: string }) | (Common & { action: "continuity"; entries: ProductionPlanContinuity[] }) | (Common & { action: "plan"; sectionIndex: number; instruction: string }) | (Common & { action: "review"; sectionIndex: number; proposalDigest: string; decision: "accepted" | "rejected" }) | (Common & { action: "choice"; sectionIndex: number; proposalDigest: string; group: ProductionPlanChoiceGroup; index: number });
export const PRODUCTION_PLAN_DIAGNOSTIC_BYTES = 512;
const diagnosticStages = ["response", "json", "snapshot", "schema", "text", "citation", "semantic"] as const;
const diagnosticReasons = ["response_type", "response_bytes", "bom", "malformed_json", "duplicate_json_key", "json_scan_failed", "snapshot_error", "missing_field", "unexpected_fields", "wrong_type", "unsupported_enum", "empty_text", "trimmed_text", "invalid_unicode", "control_text", "text_length", "forbidden_output_syntax", "array_length", "invalid_citation", "duplicate_entity_name", "clarification_entities", "execution_claim", "internal_validation"] as const;
const diagnosticTypes = ["string", "number", "boolean", "object", "array", "null", "undefined", "other", "integer-or-null"] as const;
type EntityGroup = "characters" | "environments" | "props";
type NoteGroup = "beats" | "risks";
export type ProductionPlanDiagnosticPath = "$" | "$.kind" | "$.summary" | `$.${EntityGroup | NoteGroup}` | `$.${EntityGroup}[]${"" | ".name" | ".detail" | ".line"}` | `$.${NoteGroup}[]${"" | ".text" | ".line"}`;
export type ProductionPlanValidationDiagnostic = Readonly<{ format: "studio-production-plan-validation-diagnostic-v1"; requestId: string; stage: typeof diagnosticStages[number]; reason: typeof diagnosticReasons[number]; path: ProductionPlanDiagnosticPath; expectedType?: typeof diagnosticTypes[number]; observedType?: typeof diagnosticTypes[number]; index?: number; observedLength?: number; limit?: number; unit?: "utf8-bytes" | "utf16-code-units" | "items" | "keys" }>;
const diagnosticPaths = new Set<string>(["$", "$.kind", "$.summary", ...["characters", "environments", "props", "beats", "risks"].flatMap(group => [`$.${group}`, `$.${group}[]`, ...(["beats", "risks"].includes(group) ? ["text", "line"] : ["name", "detail", "line"]).map(field => `$.${group}[].${field}`)])]);
const diagnosticErrors = new WeakMap<object, ProductionPlanValidationDiagnostic>();
function safeDiagnostic(value: unknown): ProductionPlanValidationDiagnostic | null {
  if (!value || typeof value !== "object" || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Object.getOwnPropertySymbols(value).length) return null;
  const properties = Object.getOwnPropertyDescriptors(value), allowed = ["format", "requestId", "stage", "reason", "path", "expectedType", "observedType", "index", "observedLength", "limit", "unit"];
  if (Object.keys(properties).some(key => !allowed.includes(key)) || Object.values(properties).some(item => !("value" in item) || !item.enumerable)) return null;
  const item = value as ProductionPlanValidationDiagnostic;
  if (item.format !== "studio-production-plan-validation-diagnostic-v1" || typeof item.requestId !== "string" || !/^[a-f0-9]{64}$/u.test(item.requestId) || !diagnosticStages.includes(item.stage) || !diagnosticReasons.includes(item.reason) || !diagnosticPaths.has(item.path)) return null;
  if ([item.expectedType, item.observedType].some(type => type !== undefined && !diagnosticTypes.includes(type)) || item.unit !== undefined && !["utf8-bytes", "utf16-code-units", "items", "keys"].includes(item.unit)) return null;
  if ([item.index, item.observedLength, item.limit].some(number => number !== undefined && (!Number.isSafeInteger(number) || number < 0 || Object.is(number, -0))) || item.index !== undefined && item.index > 2) return null;
  const copy = { ...item }; if (new TextEncoder().encode(JSON.stringify(copy)).byteLength > PRODUCTION_PLAN_DIAGNOSTIC_BYTES) return null;
  return Object.freeze(copy);
}
/** Reads only diagnostics created by this module, never arbitrary error fields. */
export function getProductionPlanValidationDiagnostic(error: unknown): ProductionPlanValidationDiagnostic | null { return error && typeof error === "object" ? diagnosticErrors.get(error) ?? null : null; }
export class ProductionPlanError extends Error {
  constructor(readonly code: string, message: string, diagnostic?: ProductionPlanValidationDiagnostic) {
    super(message); this.name = "ProductionPlanError";
    const safe = safeDiagnostic(diagnostic);
    if (safe) { diagnosticErrors.set(this, safe); Object.defineProperty(this, "diagnostic", { value: safe, enumerable: false, writable: false, configurable: false }); }
  }
}
type DiagnosticContext = { requestId: string; issue?: ProductionPlanValidationDiagnostic };
type DiagnosticDetails = Pick<ProductionPlanValidationDiagnostic, "expectedType" | "observedType" | "index" | "observedLength" | "limit" | "unit">;
function observe(context: DiagnosticContext | undefined, stage: ProductionPlanValidationDiagnostic["stage"], reason: ProductionPlanValidationDiagnostic["reason"], path: ProductionPlanDiagnosticPath, details: DiagnosticDetails = {}): void {
  if (context && !context.issue) context.issue = { format: "studio-production-plan-validation-diagnostic-v1", requestId: context.requestId, stage, reason, path, ...details };
}
function valueType(value: unknown): ProductionPlanValidationDiagnostic["observedType"] { return value === null ? "null" : Array.isArray(value) ? "array" : ["string", "number", "boolean", "object", "undefined"].includes(typeof value) ? typeof value as "string" | "number" | "boolean" | "object" | "undefined" : "other"; }
const invalid = (message = "Use the bounded production-planning fields. No execution authority is accepted."): never => { throw new ProductionPlanError("PLAN_INVALID", message); };
const byteLength = (text: string) => new TextEncoder().encode(text).byteLength;
function exact(value: unknown, keys: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join() !== keys.split(",").sort().join()) return invalid("Unknown or missing planning fields.");
  return value as Record<string, unknown>;
}
function validUnicode(value: string): boolean { return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value); }
function plain(value: unknown, maximum: number, bytes = false): asserts value is string {
  if (typeof value !== "string" || !value.length || value.trim() !== value || !validUnicode(value) || /[\u0000-\u001f\u007f]/u.test(value) || (bytes ? byteLength(value) : value.length) > maximum) invalid("Planning text is empty, malformed or exceeds its bound.");
}
function integer(value: unknown, maximum: number, minimum = 0): asserts value is number { if (!Number.isSafeInteger(value) || typeof value !== "number" || Object.is(value, -0) || value < minimum || value > maximum) invalid(); }
function hash(value: unknown): asserts value is string { if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)) invalid("An exact SHA-256 binding is required."); }
function projectId(value: unknown): asserts value is StudioId<"project"> { try { assertStudioId(value, "project"); } catch { invalid("A saved project identity is required."); } }
function stamp(value: unknown): asserts value is string { if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) invalid("Use one exact UTC request timestamp."); }
function continuity(value: unknown): ProductionPlanContinuity[] {
  if (!Array.isArray(value) || value.length > PRODUCTION_PLAN_LIMITS.continuity) return invalid("Use at most four continuity entries.");
  let bytes = 0;
  const result = value.map(item => {
    const entry = exact(item, "category,name,fact");
    if (!["character", "environment", "prop", "rule"].includes(String(entry.category))) invalid();
    plain(entry.name, 32); plain(entry.fact, 160);
    bytes += byteLength(String(entry.category)) + byteLength(entry.name) + byteLength(entry.fact);
    return entry as ProductionPlanContinuity;
  });
  if (bytes > PRODUCTION_PLAN_LIMITS.continuityBytes) invalid("Continuity category, name and fact text together exceed 384 UTF-8 bytes.");
  return result;
}
export function validateProductionPlanContinuity(value: unknown): ProductionPlanContinuity[] { return continuity(cloneStudioJson(value)); }
function sourceFields(value: unknown) {
  const input = exact(value, "fileName,title,text");
  plain(input.fileName, 128);
  if (/[\\/:<>"|?*]/u.test(input.fileName) || !/\.(?:txt|md|fountain)$/iu.test(input.fileName) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./iu.test(input.fileName)) invalid("Choose a plain-text .txt, .md or .fountain basename, not a path.");
  plain(input.title, PRODUCTION_PLAN_LIMITS.titleBytes, true);
  if (typeof input.text !== "string" || !input.text.trim() || !validUnicode(input.text) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufeff]/u.test(input.text) || byteLength(input.text) > PRODUCTION_PLAN_LIMITS.sourceBytes) invalid("Source must be nonempty unambiguous UTF-8 text of at most 16 KiB.");
  return input as { fileName: string; title: string; text: string };
}
/** Preserve every source character in text; sections preserve every non-newline
 * character, including empty lines and tabs. Long lines retain their original n. */
export function buildProductionPlanSource(value: { fileName: string; title: string; text: string }): ProductionPlanSource {
  const input = sourceFields(cloneStudioJson(value));
  const sections: ProductionPlanSection[] = [];
  let lines: ProductionPlanLine[] = [], bytes = 0;
  const append = (n: number, text: string) => {
    const size = byteLength(text);
    if (lines.length === PRODUCTION_PLAN_LIMITS.sectionLines || bytes + size > PRODUCTION_PLAN_LIMITS.sectionBytes) { sections.push({ index: sections.length, lines }); lines = []; bytes = 0; }
    lines.push({ n, text }); bytes += size;
  };
  input.text.split(/\r\n|\r|\n/u).forEach((line, index) => {
    let fragment = "", fragmentBytes = 0;
    for (const character of line) {
      const size = byteLength(character);
      if (fragmentBytes + size > PRODUCTION_PLAN_LIMITS.sectionBytes) { append(index + 1, fragment); fragment = ""; fragmentBytes = 0; }
      fragment += character; fragmentBytes += size;
    }
    append(index + 1, fragment);
  });
  if (lines.length) sections.push({ index: sections.length, lines });
  // Document layout uses the complete immutable text, not the AI request chunks.
  // An oversized chunk map is explicitly unavailable, never silently truncated.
  // Existing accepted source records retain their exact representation.
  if (sections.length > PRODUCTION_PLAN_LIMITS.sections) return { ...input, sha256: sha(input.text), sections: [], planningCapacityExceeded: true };
  return { ...input, sha256: sha(input.text), sections };
}
export function validateProductionPlanSource(value: unknown): ProductionPlanSource {
  const snapshot = cloneStudioJson(value);
  const raw = exact(snapshot, "fileName,title,text,sha256,sections" + (snapshot && typeof snapshot === "object" && Object.hasOwn(snapshot, "planningCapacityExceeded") ? ",planningCapacityExceeded" : ""));
  const expected = buildProductionPlanSource({ fileName: raw.fileName as string, title: raw.title as string, text: raw.text as string });
  if (canonical(raw) !== canonical(expected)) invalid("Saved source text, hash or deterministic sections do not agree.");
  return expected;
}
export function validateProductionPlanAction(value: unknown): ProductionPlanAction {
  const raw = cloneStudioJson(value) as Record<string, unknown>, common = "action,projectId,expectedRevision,requestedAt";
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid();
  projectId(raw.projectId); integer(raw.expectedRevision, PRODUCTION_PLAN_LIMITS.revisions); stamp(raw.requestedAt);
  if (raw.action === "import") { exact(raw, common + ",fileName,title,text"); const fields = sourceFields({ fileName: raw.fileName, title: raw.title, text: raw.text }); buildProductionPlanSource(fields); }
  else if (raw.action === "continuity") { exact(raw, common + ",entries"); continuity(raw.entries); }
  else if (raw.action === "plan") { exact(raw, common + ",sectionIndex,instruction"); integer(raw.sectionIndex, PRODUCTION_PLAN_LIMITS.sections - 1); plain(raw.instruction, PRODUCTION_PLAN_LIMITS.instructionBytes, true); }
  else if (raw.action === "review") { exact(raw, common + ",sectionIndex,proposalDigest,decision"); integer(raw.sectionIndex, PRODUCTION_PLAN_LIMITS.sections - 1); hash(raw.proposalDigest); if (raw.decision !== "accepted" && raw.decision !== "rejected") invalid(); }
  else if (raw.action === "choice") { exact(raw, common + ",sectionIndex,proposalDigest,group,index"); integer(raw.sectionIndex, PRODUCTION_PLAN_LIMITS.sections - 1); hash(raw.proposalDigest); choicePosition(raw.group, raw.index); }
  else invalid();
  return raw as unknown as ProductionPlanAction;
}
export function validateProductionPlanModelInput(value: ProductionPlanModelInput): ProductionPlanModelInput {
  // AbortSignal is a capability, not serializable planning content.
  if (!value || typeof value !== "object" || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Object.getOwnPropertySymbols(value).length) invalid();
  const properties = Object.getOwnPropertyDescriptors(value);
  if (Object.keys(properties).sort().join() !== ["source", "continuity", "instruction", "requestId", ...(Object.hasOwn(properties, "signal") ? ["signal"] : [])].sort().join() || Object.values(properties).some(item => !("value" in item) || !item.enumerable)) invalid();
  const raw = exact(cloneStudioJson({ source: value.source, continuity: value.continuity, instruction: value.instruction, requestId: value.requestId }), "source,continuity,instruction,requestId");
  const source = exact(raw.source, "title,lines"); plain(source.title, PRODUCTION_PLAN_LIMITS.titleBytes, true);
  if (!Array.isArray(source.lines) || !source.lines.length || source.lines.length > PRODUCTION_PLAN_LIMITS.sectionLines) invalid("Select one bounded source section.");
  let previous = 0, bytes = 0;
  for (const item of source.lines as unknown[]) {
    const line = exact(item, "n,text"); integer(line.n, 16_385, 1);
    if (line.n < previous || typeof line.text !== "string" || !validUnicode(line.text) || /[\u0000-\u0008\u000a-\u001f\u007f]/u.test(line.text)) invalid("Source lines must retain their ordered original line numbers and text.");
    previous = line.n; bytes += byteLength(line.text as string);
  }
  if (bytes > PRODUCTION_PLAN_LIMITS.sectionBytes || !(source.lines as ProductionPlanLine[]).some(line => line.text.trim())) invalid("Choose a nonblank section of at most 256 UTF-8 text bytes.");
  continuity(raw.continuity); plain(raw.instruction, PRODUCTION_PLAN_LIMITS.instructionBytes, true); hash(raw.requestId);
  return { ...raw as unknown as ProductionPlanModelInput, ...(value.signal ? { signal: value.signal } : {}) };
}
function responseExact(value: unknown, keys: string, context: DiagnosticContext | undefined, path: ProductionPlanDiagnosticPath, index?: number): Record<string, unknown> {
  // Observe the same existing predicate; exact() remains the acceptance authority.
  if (!value || typeof value !== "object" || Array.isArray(value)) observe(context, "schema", "wrong_type", path, { expectedType: "object", observedType: valueType(value), index });
  else if (Object.keys(value).sort().join() !== keys.split(",").sort().join()) {
    const required = keys.split(","), missing = required.find(key => !Object.hasOwn(value, key));
    if (missing) observe(context, "schema", "missing_field", `${path}.${missing}` as ProductionPlanDiagnosticPath, { expectedType: missing === "line" ? "integer-or-null" : ["characters", "environments", "props", "beats", "risks"].includes(missing) ? "array" : "string", observedType: "undefined", index });
    else observe(context, "schema", "unexpected_fields", path, { expectedType: "object", observedType: "object", observedLength: Object.keys(value).length, limit: required.length, unit: "keys", index });
  }
  return exact(value, keys);
}
function outputText(value: unknown, maximum: number, context?: DiagnosticContext, path: ProductionPlanDiagnosticPath = "$", index?: number): asserts value is string {
  const details = { expectedType: "string" as const, observedType: valueType(value), index };
  if (typeof value !== "string") observe(context, "text", "wrong_type", path, details);
  else if (!value.length) observe(context, "text", "empty_text", path, { ...details, observedLength: 0, limit: 1, unit: "utf16-code-units" });
  else if (value.trim() !== value) observe(context, "text", "trimmed_text", path, details);
  else if (!validUnicode(value)) observe(context, "text", "invalid_unicode", path, details);
  else if (/[\u0000-\u001f\u007f]/u.test(value)) observe(context, "text", "control_text", path, details);
  else if (value.length > maximum) observe(context, "text", "text_length", path, { ...details, observedLength: value.length, limit: maximum, unit: "utf16-code-units" });
  plain(value, maximum);
  if (/[<>`]/u.test(value) || /(?:[a-z]:[\\/]|\\\\|(?:https?|file):\/\/)/iu.test(value) || /(?:^|\s)(?:[a-z]:|\/|[a-z0-9_.-]+[\\/])\S*/iu.test(value)) { observe(context, "text", "forbidden_output_syntax", path, details); invalid("Model text must be plain planning prose without paths, URLs, code or markup."); }
  // This planning-only lane cannot have performed production actions. Reject a
  // narrow set of explicit first-person completion/authority claims, not story
  // events or quoted character dialogue. This is not a semantic truth classifier.
  const unquoted = value.replace(/"[^"]*"|“[^”]*”|(?<!\p{L})'(?:[^']|(?<=\p{L})'(?=\p{L}))*'(?!\p{L})|‘(?:[^’]|(?<=\p{L})’(?=\p{L}))*’/gu, " ");
  if (/(?:^|[.!?]\s+)(?:I|we)(?:['’]ve| have)?\s+(?:(?:already|successfully|just)\s+)*(?:rendered|exported|generated|created|saved|updated|edited|changed|wrote|published|uploaded|downloaded|deleted|approved|accepted|rejected|executed|ran|started|completed|finished|queued|dispatched|scheduled)\s+(?:(?:the|a|an|your|our|this|that|these|those|final|new|updated|requested|production|studio|scene|video|audio)\s+){0,4}(?:movie|film|video|animation|render|export|project|scene|shot|take|asset|timeline|script|code|command|job|workflow|plan|proposal|approval|gate|file|image|audio|media)\b/iu.test(unquoted)) { observe(context, "semantic", "execution_claim", path, details); invalid("Planning output cannot claim production execution, completion or approval."); }
}
function modelResponse(value: unknown, lines: ProductionPlanLine[], context?: DiagnosticContext): ProductionPlanModelResponse {
  const raw = responseExact(value, "kind,summary,characters,environments,props,beats,risks", context, "$");
  if (raw.kind !== "plan" && raw.kind !== "clarification") { observe(context, "schema", typeof raw.kind === "string" ? "unsupported_enum" : "wrong_type", "$.kind", { expectedType: "string", observedType: valueType(raw.kind) }); invalid("Only a plan or clarification is a planning result."); }
  outputText(raw.summary, 160, context, "$.summary"); const citations = new Set(lines.map(line => line.n));
  const cite = (value: unknown, path: ProductionPlanDiagnosticPath, index: number) => { if (value !== null && (!Number.isSafeInteger(value) || !citations.has(value as number))) { observe(context, "citation", typeof value === "number" ? "invalid_citation" : "wrong_type", path, { expectedType: "integer-or-null", observedType: valueType(value), index }); invalid("A citation must name a supplied source line, or null for a tentative suggestion."); } };
  for (const [key, maximum] of [["characters", 2], ["environments", 1], ["props", 2], ["beats", 3], ["risks", 2]] as const) {
    const values = raw[key]; if (!Array.isArray(values) || values.length > maximum) { observe(context, "schema", Array.isArray(values) ? "array_length" : "wrong_type", `$.${key}`, { expectedType: "array", observedType: valueType(values), ...(Array.isArray(values) ? { observedLength: values.length, limit: maximum, unit: "items" as const } : {}) }); invalid("The planning result exceeds its bounded item count."); }
    // Identity is per entity category, not the whole object or a cross-group key.
    // Reject duplicate names; never merge, rename or otherwise coerce model data.
    const names = new Set<string>();
    for (const [index, value] of (values as unknown[]).entries()) {
      const entity = key === "characters" || key === "environments" || key === "props";
      const item = responseExact(value, entity ? "name,detail,line" : "text,line", context, `$.${key}[]`, index);
      if (entity) {
        outputText(item.name, 32, context, `$.${key}[].name` as ProductionPlanDiagnosticPath, index); outputText(item.detail, 80, context, `$.${key}[].detail` as ProductionPlanDiagnosticPath, index);
        const name = item.name.toLowerCase();
        if (names.has(name)) { observe(context, "semantic", "duplicate_entity_name", `$.${key}[].name` as ProductionPlanDiagnosticPath, { expectedType: "string", observedType: "string", index }); invalid("Entity names must be unique ignoring case within each category."); }
        names.add(name);
      } else outputText(item.text, 80, context, `$.${key}[].text` as ProductionPlanDiagnosticPath, index);
      cite(item.line, `$.${key}[].line`, index);
    }
  }
  if (raw.kind === "clarification" && [raw.characters, raw.environments, raw.props, raw.beats].some(value => (value as unknown[]).length)) { const key = (["characters", "environments", "props", "beats"] as const).find(key => (raw[key] as unknown[]).length)!; observe(context, "semantic", "clarification_entities", `$.${key}`, { observedLength: (raw[key] as unknown[]).length, limit: 0, unit: "items" }); invalid("Clarification cannot contain an actionable scene plan."); }
  return raw as unknown as ProductionPlanModelResponse;
}
export function parseProductionPlanModelResponse(text: string, input: ProductionPlanModelInput): ProductionPlanModelResponse {
  const context = validateProductionPlanModelInput(input);
  const diagnostic: DiagnosticContext = { requestId: context.requestId };
  try {
    if (typeof text !== "string" || byteLength(text) > 8192 || text.charCodeAt(0) === 0xfeff) {
      observe(diagnostic, "response", typeof text !== "string" ? "response_type" : byteLength(text) > 8192 ? "response_bytes" : "bom", "$", { expectedType: "string", observedType: valueType(text), ...(typeof text === "string" ? { observedLength: byteLength(text), limit: 8192, unit: "utf8-bytes" as const } : {}) });
      invalid("The model result exceeds the bounded JSON response contract.");
    }
    try { assertCreatorJsonHasUniqueObjectKeys(text); }
    catch (error) {
      let reason: ProductionPlanValidationDiagnostic["reason"] = error instanceof CreatorDuplicateJsonKeyError ? "duplicate_json_key" : "json_scan_failed";
      // Classification only after the unchanged scanner rejects; never recover
      // or accept a JSON fragment/document that the existing path rejected.
      if (reason !== "duplicate_json_key") { try { JSON.parse(text); } catch { reason = "malformed_json"; } }
      observe(diagnostic, "json", reason, "$"); throw error;
    }
    let parsed: unknown; try { parsed = JSON.parse(text); } catch (error) { observe(diagnostic, "json", "malformed_json", "$"); throw error; }
    let snapshot: unknown; try { snapshot = cloneStudioJson(parsed); } catch (error) { observe(diagnostic, "snapshot", "snapshot_error", "$", { observedType: valueType(parsed) }); throw error; }
    return modelResponse(snapshot, context.source.lines, diagnostic);
  } catch { observe(diagnostic, "schema", "internal_validation", "$"); throw new ProductionPlanError("invalid_production_plan", "The local model result failed the bounded planning schema, plain-text or source-citation checks. No plan was accepted.", diagnostic.issue); }
}
export function productionPlanContextDigest(source: ProductionPlanSource, sectionIndex: number, entries: ProductionPlanContinuity[], projectDigest: string): string {
  const saved = validateProductionPlanSource(source); integer(sectionIndex, saved.sections.length - 1); hash(projectDigest);
  return digest({ sourceSha256: saved.sha256, title: saved.title, fileName: saved.fileName, section: saved.sections[sectionIndex], continuity: validateProductionPlanContinuity(entries), projectDigest });
}
/** New live responses use an explicit version; historical parsers remain exact. */
export function parseSourceBreakdownModelResponse(text: string, input: ProductionPlanModelInput): SourceBreakdownResponse {
  const context = validateProductionPlanModelInput(input);
  try {
    if (typeof text !== "string" || byteLength(text) > 8192 || text.charCodeAt(0) === 0xfeff) invalid();
    assertCreatorJsonHasUniqueObjectKeys(text);
    return validateSourceBreakdownResponse(cloneStudioJson(JSON.parse(text)), context.source.lines);
  } catch {
    throw new ProductionPlanError("invalid_production_plan", "The local model result failed the versioned source-breakdown structure, plain-text or source-span checks. No result was repaired or accepted.", { format: "studio-production-plan-validation-diagnostic-v1", requestId: context.requestId, stage: "schema", reason: "internal_validation", path: "$" });
  }
}
export function productionPlanProposalDigest(response: ProductionPlanModelResponse | SourceBreakdownResponse, contextDigest: string): string { hash(contextDigest); return digest({ contextDigest, response: cloneStudioJson(response) }); }
const choiceCaps = { characters: 2, environments: 1, props: 2, beats: 3, risks: 2, suggestions: 3 } as const;
function choicePosition(group: unknown, index: unknown): void {
  if (typeof group !== "string" || !Object.hasOwn(choiceCaps, group)) invalid("Choose one exact interpretation item.");
  integer(index, choiceCaps[group as ProductionPlanChoiceGroup] - 1);
}
function continuityOrigin(value: unknown, revision: number, format?: "studio-production-plan-v2" | "studio-production-plan-v3"): ProductionPlanContinuityOrigin {
  if (!value || typeof value !== "object") invalid("Saved continuity requires application-owned provenance.");
  const kind = (value as { kind?: unknown }).kind;
  const entry = exact(value, kind === "user-supplied" ? "kind,savedRevision" : "kind,savedRevision,sectionIndex,approvedPlanRevision,proposalDigest,group,index");
  integer(entry.savedRevision, revision, 1);
  if (kind === "approved-choice") {
    integer(entry.sectionIndex, PRODUCTION_PLAN_LIMITS.sections - 1); integer(entry.approvedPlanRevision, (entry.savedRevision as number) - 1, 1);
    hash(entry.proposalDigest); choicePosition(entry.group, entry.index);
    if (format === "studio-production-plan-v2" && entry.group === "suggestions"
      || format === "studio-production-plan-v3" && entry.group !== "suggestions") invalid("The saved choice group does not belong to this planning record version.");
  } else if (kind !== "user-supplied") invalid("Unknown continuity provenance.");
  return entry as ProductionPlanContinuityOrigin;
}
export function productionPlanChoiceEntry(plan: ProductionPlanSectionPlan | ProductionPlanSectionPlanV3, group: ProductionPlanChoiceGroup, index: number): ProductionPlanContinuity {
  choicePosition(group, index);
  if ("format" in plan.interpretation) {
    if (group !== "suggestions") return invalid("Choose one exact requirement-linked suggestion.");
    const item = plan.interpretation.suggestions[index];
    if (!item) return invalid("Choose one existing suggestion.");
    return validateProductionPlanContinuity([{ category: item.category === "beat" || item.category === "risk" ? "rule" : item.category, name: item.name, fact: item.text }])[0];
  }
  if (group === "suggestions") return invalid("Legacy interpretations have no source-breakdown suggestions.");
  const item = plan.interpretation[group][index];
  if (!item) return invalid("Choose one existing interpretation item.");
  const entry: ProductionPlanContinuity = "name" in item
    ? { category: group === "characters" ? "character" : group === "environments" ? "environment" : "prop", name: item.name, fact: item.detail }
    : { category: "rule", name: `${group === "beats" ? "Beat" : "Risk"} ${index + 1}`, fact: item.text };
  return validateProductionPlanContinuity([entry])[0];
}
/** Evidence is resolved from saved application state, never copied from model prose. */
export function buildProductionPlanEvidence(record: Pick<ProductionPlanRecordV2, "source" | "sourceVersion" | "continuity" | "continuityVersion" | "continuityOrigins">, sectionIndex: number, projectDigest: string): ProductionPlanEvidence {
  if (!record.source) return invalid("Evidence requires saved source.");
  const source = validateProductionPlanSource(record.source); integer(sectionIndex, source.sections.length - 1); hash(projectDigest);
  integer(record.sourceVersion, PRODUCTION_PLAN_LIMITS.revisions, 1); integer(record.continuityVersion, PRODUCTION_PLAN_LIMITS.revisions);
  const entries = validateProductionPlanContinuity(record.continuity);
  if (record.continuityOrigins.length !== entries.length) invalid("Continuity values and provenance must align.");
  return { projectDigest, source: { sha256: source.sha256, version: record.sourceVersion, sectionIndex, entries: source.sections[sectionIndex].lines.map((line, index) => ({ index, ...line })) },
    continuity: { version: record.continuityVersion, entries: entries.map((entry, index) => ({ index, ...entry, origin: continuityOrigin(cloneStudioJson(record.continuityOrigins[index]), PRODUCTION_PLAN_LIMITS.revisions) })) } };
}
function evidenceContextDigest(source: ProductionPlanSource, evidence: ProductionPlanEvidence): string {
  return digest({ format: "studio-production-plan-context-v2", fileName: source.fileName, title: source.title, evidence });
}
export function productionPlanContextDigestV2(record: Pick<ProductionPlanRecordV2, "source" | "sourceVersion" | "continuity" | "continuityVersion" | "continuityOrigins">, sectionIndex: number, projectDigest: string): string {
  return evidenceContextDigest(record.source!, buildProductionPlanEvidence(record, sectionIndex, projectDigest));
}
export function emptyProductionPlanV1(projectIdValue: StudioId<"project">): ProductionPlanRecordV1 {
  projectId(projectIdValue);
  return { format: "studio-production-plan-v1", projectId: projectIdValue, revision: 0, previousHash: null, source: null, continuity: [], sectionPlans: [], pending: null, lastError: null, receipts: [] };
}
export function emptyProductionPlanV2(projectIdValue: StudioId<"project">): ProductionPlanRecordV2 {
  return { ...emptyProductionPlanV1(projectIdValue), format: "studio-production-plan-v2", sourceVersion: 0, continuityVersion: 0, continuityOrigins: [], sectionPlans: [] };
}
export function emptyProductionPlan(projectIdValue: StudioId<"project">): ProductionPlanRecordV3 {
  return { ...emptyProductionPlanV2(projectIdValue), format: "studio-production-plan-v3", sectionPlans: [] };
}
function validateProductionPlanRecordV1(value: unknown): ProductionPlanRecordV1 {
  const raw = exact(cloneStudioJson(value), "format,projectId,revision,previousHash,source,continuity,sectionPlans,pending,lastError,receipts");
  if (raw.format !== "studio-production-plan-v1") invalid("Unknown planning record version.");
  projectId(raw.projectId); integer(raw.revision, PRODUCTION_PLAN_LIMITS.revisions);
  if (raw.revision <= 1 ? raw.previousHash !== null : raw.previousHash === null) invalid("Planning revision and predecessor disagree.");
  if (raw.previousHash !== null) hash(raw.previousHash);
  const source = raw.source === null ? null : validateProductionPlanSource(raw.source); continuity(raw.continuity);
  if (!Array.isArray(raw.sectionPlans) || raw.sectionPlans.length > PRODUCTION_PLAN_LIMITS.sections) invalid();
  const seen = new Set<number>();
  for (const value of raw.sectionPlans as unknown[]) {
    const plan = exact(value, "sectionIndex,contextDigest,proposalDigest,requestId,response,provenance,review");
    if (!source) invalid("A section plan requires its saved source.");
    integer(plan.sectionIndex, source!.sections.length - 1); if (seen.has(plan.sectionIndex)) invalid("Only one current proposal per section is supported."); seen.add(plan.sectionIndex);
    hash(plan.contextDigest); hash(plan.proposalDigest); hash(plan.requestId);
    const response = modelResponse(plan.response, source!.sections[plan.sectionIndex].lines);
    if (productionPlanProposalDigest(response, plan.contextDigest) !== plan.proposalDigest) invalid("The exact proposal digest does not match its response and context.");
    if (!["pending", "accepted", "rejected"].includes(String(plan.review)) || plan.review === "accepted" && response.kind !== "plan") invalid("A clarification cannot be accepted as a production plan.");
    const provenance = exact(plan.provenance, "adapterId,model,modelDigest,requestDigest,responseDigest");
    plain(provenance.adapterId, 128); plain(provenance.model, 128); hash(provenance.modelDigest); hash(provenance.requestDigest); hash(provenance.responseDigest);
  }
  if (raw.pending !== null) {
    const pending = exact(raw.pending, "requestId,sectionIndex,contextDigest,sessionId");
    if (!source) invalid(); integer(pending.sectionIndex, source!.sections.length - 1); hash(pending.requestId); hash(pending.contextDigest); plain(pending.sessionId, 128);
  }
  if (raw.lastError !== null) plain(raw.lastError, 600);
  if (!Array.isArray(raw.receipts) || raw.receipts.length > PRODUCTION_PLAN_LIMITS.receipts) invalid();
  const keys = new Set<string>();
  for (const value of raw.receipts as unknown[]) { const receipt = exact(value, "keyHash,requestDigest,action"); hash(receipt.keyHash); hash(receipt.requestDigest); if (keys.has(receipt.keyHash) || !["import", "continuity", "plan", "review"].includes(String(receipt.action))) invalid("Planning receipts must be unique supported requests."); keys.add(receipt.keyHash); }
  if (raw.revision === 0 && canonical(raw) !== canonical(emptyProductionPlanV1(raw.projectId))) invalid("Revision zero is only the empty planning document.");
  if (byteLength(canonical(raw)) > PRODUCTION_PLAN_LIMITS.recordBytes) invalid("The planning record exceeds its 128 KiB bound.");
  return raw as unknown as ProductionPlanRecordV1;
}
export function validateProductionPlanEvidence(value: unknown, record: ProductionPlanRecordV2 | ProductionPlanRecordV3, sectionIndex: number): ProductionPlanEvidence {
  const raw = exact(cloneStudioJson(value), "projectDigest,source,continuity"); hash(raw.projectDigest);
  if (!record.source) return invalid("Evidence requires its saved source.");
  integer(sectionIndex, record.source.sections.length - 1);
  const savedSource = exact(raw.source, "sha256,version,sectionIndex,entries");
  const expectedSource = { sha256: record.source.sha256, version: record.sourceVersion, sectionIndex, entries: record.source.sections[sectionIndex].lines.map((line, index) => ({ index, ...line })) };
  if (canonical(savedSource) !== canonical(expectedSource)) invalid("Source evidence must be the exact application-owned source entries and version.");
  const savedContinuity = exact(raw.continuity, "version,entries"); integer(savedContinuity.version, record.continuityVersion);
  if (!Array.isArray(savedContinuity.entries) || savedContinuity.entries.length > PRODUCTION_PLAN_LIMITS.continuity || savedContinuity.version === 0 && savedContinuity.entries.length) invalid("Invalid saved continuity snapshot.");
  const snapshotEntries = savedContinuity.entries as unknown[];
  const values = snapshotEntries.map((value, index) => {
    const entry = exact(value, "index,category,name,fact,origin");
    if (entry.index !== index) invalid("Continuity snapshot indexes must remain exact.");
    continuityOrigin(entry.origin, record.revision, record.format);
    return { category: entry.category, name: entry.name, fact: entry.fact };
  });
  validateProductionPlanContinuity(values);
  if (savedContinuity.version === record.continuityVersion && canonical(savedContinuity.entries) !== canonical(record.continuity.map((entry, index) => ({ index, ...entry, origin: record.continuityOrigins[index] })))) invalid("Current continuity version does not match its exact values and provenance.");
  return raw as unknown as ProductionPlanEvidence;
}
function validateProductionPlanRecordVersioned(value: unknown, format: "studio-production-plan-v2" | "studio-production-plan-v3"): ProductionPlanRecordV2 | ProductionPlanRecordV3 {
  const raw = exact(cloneStudioJson(value), "format,projectId,revision,previousHash,source,sourceVersion,continuity,continuityVersion,continuityOrigins,sectionPlans,pending,lastError,receipts");
  if (raw.format !== format) invalid("Unknown planning record version.");
  projectId(raw.projectId); integer(raw.revision, PRODUCTION_PLAN_LIMITS.revisions);
  if (raw.revision <= 1 ? raw.previousHash !== null : raw.previousHash === null) invalid("Planning revision and predecessor disagree.");
  if (raw.previousHash !== null) hash(raw.previousHash);
  const source = raw.source === null ? null : validateProductionPlanSource(raw.source);
  integer(raw.sourceVersion, raw.revision, source ? 1 : 0); if (!source && raw.sourceVersion !== 0) invalid("Absent source has no source version.");
  const entries = continuity(raw.continuity); integer(raw.continuityVersion, raw.revision);
  if (!Array.isArray(raw.continuityOrigins) || raw.continuityOrigins.length !== entries.length || raw.continuityVersion === 0 && entries.length) invalid("Continuity provenance and version must match the saved entries.");
  (raw.continuityOrigins as unknown[]).forEach(origin => continuityOrigin(origin, raw.revision as number, format));
  if (!Array.isArray(raw.sectionPlans) || raw.sectionPlans.length > PRODUCTION_PLAN_LIMITS.sections) invalid();
  const seen = new Set<number>(), record = raw as unknown as ProductionPlanRecordV2 | ProductionPlanRecordV3;
  for (const value of raw.sectionPlans as unknown[]) {
    const plan = exact(value, "sectionIndex,contextDigest,proposalDigest,requestId,interpretation,evidence,provenance,review,reviewRevision");
    if (!source) invalid("An interpretation requires its saved source.");
    integer(plan.sectionIndex, source!.sections.length - 1); if (seen.has(plan.sectionIndex)) invalid("Only one current interpretation per section is supported."); seen.add(plan.sectionIndex);
    hash(plan.contextDigest); hash(plan.proposalDigest); hash(plan.requestId);
    const interpretation = format === "studio-production-plan-v3" ? validateSourceBreakdownResponse(plan.interpretation, source!.sections[plan.sectionIndex].lines) : modelResponse(plan.interpretation, source!.sections[plan.sectionIndex].lines);
    const evidence = validateProductionPlanEvidence(plan.evidence, record, plan.sectionIndex);
    if (evidenceContextDigest(source!, evidence) !== plan.contextDigest || productionPlanProposalDigest(interpretation, plan.contextDigest) !== plan.proposalDigest) invalid("Interpretation, exact evidence and context bindings disagree.");
    if (!["pending", "accepted", "rejected"].includes(String(plan.review))) invalid("Unknown planning review state.");
    if (plan.review === "accepted" && ("format" in interpretation ? !resolveSourceBreakdown(interpretation, source!.sections[plan.sectionIndex].lines).readyForSemanticReview : interpretation.kind !== "plan")) invalid("An unresolved or unassigned breakdown cannot be accepted as source-complete.");
    if (plan.review === "pending") { if (plan.reviewRevision !== null) invalid("Pending interpretations have no review revision."); }
    else integer(plan.reviewRevision, raw.revision, 1);
    const provenance = exact(plan.provenance, "adapterId,model,modelDigest,requestDigest,responseDigest");
    plain(provenance.adapterId, 128); plain(provenance.model, 128); hash(provenance.modelDigest); hash(provenance.requestDigest); hash(provenance.responseDigest);
  }
  if (raw.pending !== null) {
    const pending = exact(raw.pending, "requestId,sectionIndex,contextDigest,sessionId");
    if (!source) invalid(); integer(pending.sectionIndex, source!.sections.length - 1); hash(pending.requestId); hash(pending.contextDigest); plain(pending.sessionId, 128);
  }
  if (raw.lastError !== null) plain(raw.lastError, 600);
  if (!Array.isArray(raw.receipts) || raw.receipts.length > PRODUCTION_PLAN_LIMITS.receipts) invalid();
  const keys = new Set<string>();
  for (const value of raw.receipts as unknown[]) {
    const receipt = exact(value, "keyHash,requestDigest,action"); hash(receipt.keyHash); hash(receipt.requestDigest);
    if (keys.has(receipt.keyHash) || !["import", "continuity", "plan", "review", "choice"].includes(String(receipt.action))) invalid("Planning receipts must be unique supported requests."); keys.add(receipt.keyHash);
  }
  if (raw.revision === 0 && canonical(raw) !== canonical(format === "studio-production-plan-v3" ? emptyProductionPlan(raw.projectId) : emptyProductionPlanV2(raw.projectId))) invalid("Revision zero is only the empty planning document.");
  if (byteLength(canonical(raw)) > PRODUCTION_PLAN_LIMITS.recordBytes) invalid("The planning record exceeds its 128 KiB bound.");
  return record;
}
/** V1 remains a verified, immutable historical format; it is never upgraded on read. */
export function validateProductionPlanRecord(value: unknown): ProductionPlanRecord {
  const format = value && typeof value === "object" ? (value as { format?: unknown }).format : null;
  if (format === "studio-production-plan-v1") return validateProductionPlanRecordV1(value);
  if (format === "studio-production-plan-v2" || format === "studio-production-plan-v3") return validateProductionPlanRecordVersioned(value, format);
  return invalid("Unknown planning record version.");
}
