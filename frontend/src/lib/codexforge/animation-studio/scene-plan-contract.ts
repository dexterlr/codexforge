/** Browser-safe scene-plan data contract. No transport, crypto, execution or storage.
 * Server persistence supplies its existing canonical hasher for digest verification. */
export const SCENE_PLAN_LIMITS = Object.freeze({ inputBytes: 65_536, responseBytes: 65_536, sourceBytes: 16_384, records: 128, instruction: 2048, shots: 6, shotPurpose: 160, shotDescription: 600, assets: 12, suggestions: 8, unresolved: 12, continuity: 20, availableAssets: 32, capabilities: 16 });
export type ScenePlanRecordType = "heading" | "action" | "character" | "character-extension" | "dialogue" | "parenthetical" | "text" | "blank" | "unsupported";
export type ScenePlanSourceRecord = { id: string; type: ScenePlanRecordType; text: string; groupId: string; speakerId: string | null; dialogueId: string | null; reason: string | null };
export type ScenePlanContinuity = { id: string; category: string; name: string; text: string; origin: { kind: "user-supplied" | "approved-section-choice" | "approved-production-choice"; revision: number; turnId: string | null; proposalDigest: string | null } };
export type ScenePlanAsset = { id: string; kind: "character" | "environment" | "prop" | "sound" | "other"; label: string; version: number; contentHash: string };
export type ScenePlanCapability = { id: string; label: string; status: "implemented" | "not-connected"; operations: string[]; limitation: string };
export type ScenePlanSuggestionKind = "camera" | "lighting" | "staging" | "sound" | "design";
export type ScenePlanResponse = {
  format: "studio-scene-production-plan-v1" | "studio-scene-baseline-plan-v1";
  summary: string;
  shots: { purpose: string; description: string; sourceIds: string[]; assetIndexes: number[] }[];
  assets: { kind: ScenePlanAsset["kind"]; name: string; requirement: string; sourceIds: string[]; continuityRefs: string[]; availability: "existing" | "needs-creation" | "unresolved"; existingAssetRef: string | null }[];
  suggestions: { kind: ScenePlanSuggestionKind; text: string; sourceIds: string[]; shotIndexes: number[] }[];
  unresolved: { question: string; sourceIds: string[]; blocking: boolean }[];
};
export type ScenePlanInput = { format: "studio-scene-plan-input-v1"; scene: { title: string; records: ScenePlanSourceRecord[] }; continuity: ScenePlanContinuity[]; assets: ScenePlanAsset[]; capabilities: ScenePlanCapability[]; instruction: string; previousProposal: ScenePlanResponse | null };
export type ScenePlanBinding = { format: "studio-scene-plan-binding-v1"; projectId: string; sourceVersion: number; sourceSha256: string; layoutVersion: number; layoutId: string; layoutBinding: string; parserVersion: string; mode: "text" | "fountain"; sceneId: string; recordIds: string[]; continuityVersion: number; continuityDigest: string; assetsDigest: string; capabilitiesDigest: string; approvedChoicesDigest: string };
export type ScenePlanProvenance = { adapterId: string; model: string; modelDigest: string; requestDigest: string; responseDigest: string };
/** Local operator identifies this application's existing loopback operator role,
 * not an authenticated named person or proof of physical human interaction. */
export type ScenePlanEditorActor = { kind: "test-operator" | "local-operator"; id: string };
export type ScenePlanChangedField = { path: string; beforeDigest: string | null; afterDigest: string | null };
export type ScenePlanEditorRevision = { format: "studio-scene-plan-editor-revision-v1"; parentTurnId: string; parentProposalDigest: string; actor: ScenePlanEditorActor; editedAt: string; reason: string; changes: ScenePlanChangedField[] };
export const SCENE_PLAN_MANUAL_INSTRUCTION = "Operator-authored production plan.";
export const SCENE_PLAN_BASELINE_SUMMARY = "Baseline coverage from reviewed source. Add and review production treatment before approval.";
export const SCENE_PLAN_BASELINE_REASON = "Created complete baseline coverage from the selected reviewed source; no AI request.";
export type ScenePlanOperatorProvenance = { kind: "operator-authored"; actor: ScenePlanEditorActor; authoredAt: string; reason: string };
type ScenePlanProposalFields = { projectId: string; shotId: string; binding: ScenePlanBinding; input: ScenePlanInput; response: ScenePlanResponse; requestId: string; proposalDigest: string; editorRevision?: ScenePlanEditorRevision; treatmentParent?: { turnId: string; proposalDigest: string } };
/** Origin stays immutable across edited descendants. The separate operator version
 * never fabricates a model, model request, parent or inferred response. */
export type ScenePlanModelProposal = ScenePlanProposalFields & { format: "studio-scene-plan-proposal-v1"; provenance: ScenePlanProvenance };
export type ScenePlanOperatorProposal = ScenePlanProposalFields & { format: "studio-scene-plan-operator-proposal-v1"; provenance: ScenePlanOperatorProvenance };
export type ScenePlanBaselineProposal = ScenePlanProposalFields & { format: "studio-scene-baseline-proposal-v1"; provenance: { kind: "application-baseline"; actor: ScenePlanEditorActor; authoredAt: string; reason: string } };
export type ScenePlanProposal = ScenePlanModelProposal | ScenePlanOperatorProposal | ScenePlanBaselineProposal;
export function isOperatorScenePlanProposal(proposal: ScenePlanProposal): proposal is ScenePlanOperatorProposal { return proposal.format === "studio-scene-plan-operator-proposal-v1"; }
export function isBaselineScenePlanProposal(proposal: ScenePlanProposal): proposal is ScenePlanBaselineProposal { return proposal.format === "studio-scene-baseline-proposal-v1"; }
export type ScenePlanDraftContext = { format: "studio-scene-plan-draft-context-v1"; projectId: string; shotId: string; revision: number; input: ScenePlanInput; binding: ScenePlanBinding; bindingDigest: string };
export type ScenePlanChoice = { format: "studio-scene-plan-choice-v1"; turnId: string; requestId: string; proposalDigest: string; suggestionIndex: number; text: string; kind: ScenePlanSuggestionKind; sourceIds: string[]; approvedAt: string; approvalRevision: number; binding: ScenePlanBinding };
export type ReviewedSceneSelection = { layoutVersion: number; headingRecordId: string };
export type ReviewedSceneOption = { selection: ReviewedSceneSelection; title: string; recordCount: number; sourceBytes: number; unsupportedCount: number };
export class ScenePlanError extends Error { constructor(readonly code: string, message: string) { super(message); this.name = "ScenePlanError"; } }
const fail = (message: string, code = "SCENE_PLAN_INVALID"): never => { throw new ScenePlanError(code, message); };
const utf8 = (text: string) => new TextEncoder().encode(text).length;
const hashPattern = /^[a-f0-9]{64}$/u;
const recordTypes: readonly string[] = ["heading", "action", "character", "character-extension", "dialogue", "parenthetical", "text", "blank", "unsupported"];
const assetKinds = ["character", "environment", "prop", "sound", "other"] as const;
const suggestionKinds = ["camera", "lighting", "staging", "sound", "design"] as const;
function exact(value: unknown, keys: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Object.getOwnPropertySymbols(value).length) return fail("Use an exact plain-data scene-plan object.");
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Object.keys(descriptors).sort().join() !== keys.split(",").sort().join() || Object.values(descriptors).some(d => !("value" in d) || !d.enumerable)) return fail("Unknown, missing or non-data scene-plan fields.");
  return value as Record<string, unknown>;
}
function array(value: unknown, maximum: number, minimum = 0): unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length < minimum || value.length > maximum || Reflect.ownKeys(value).length !== value.length + 1 || Object.keys(value).length !== value.length) return fail("A scene-plan list is missing, sparse or outside its bound.");
  for (let i = 0; i < value.length; i++) if (!Object.hasOwn(value, i) || !("value" in Object.getOwnPropertyDescriptor(value, String(i))!)) return fail("Scene-plan lists must contain own data entries.");
  return value;
}
function text(value: unknown, max: number, source = false): asserts value is string {
  if (typeof value !== "string" || value.length > max || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value) || (source ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufeff]/u : /[\u0000-\u001f\u007f]/u).test(value)) return fail("Scene-plan text is malformed or outside its bound.");
  if (!source && (!value || value.trim() !== value || /[<>`]/u.test(value) || /(?:[a-z]:[\\/]|\\\\|(?:https?|file):\/\/)/iu.test(value))) return fail("Use complete plain planning text without paths, links or markup.");
}
function integer(value: unknown, max: number, min = 0): asserts value is number { if (typeof value !== "number" || !Number.isSafeInteger(value) || Object.is(value, -0) || value < min || value > max) return fail("A scene-plan index or version is outside its bound."); }
function hash(value: unknown): asserts value is string { if (typeof value !== "string" || !hashPattern.test(value)) return fail("An exact server-owned identity is required."); }
function ref(value: unknown): asserts value is string { if (typeof value !== "string" || !/^[a-zA-Z0-9_:-]{1,128}$/u.test(value)) return fail("Use a bounded existing reference identity."); }
function refs(value: unknown, known: Set<string>, max = 128, min = 1): string[] { const result = array(value, max, min); const seen = new Set<string>(); for (const id of result) { if (typeof id !== "string" || !known.has(id) || seen.has(id)) return fail("A source, continuity or asset reference is unknown or duplicated."); seen.add(id); } return result as string[]; }
function indexes(value: unknown, length: number, max: number, min = 0): number[] { const result = array(value, max, min), seen = new Set<number>(); for (const index of result) { integer(index, length - 1); if (seen.has(index)) return fail("A shot or asset reference is duplicated."); seen.add(index); } return result as number[]; }
function stamp(value: unknown): asserts value is string { if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) return fail("An exact approval time is required."); }
function comparable(value: unknown): string { if (Array.isArray(value)) return "[" + value.map(comparable).join(",") + "]"; if (value && typeof value === "object") return "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + comparable((value as Record<string, unknown>)[k])).join(",") + "}"; return JSON.stringify(value); }
function boundedJson(value: unknown, maximum: number): void { if (utf8(JSON.stringify(value)) > maximum) return fail("The complete scene-plan representation exceeds its byte bound; nothing was truncated.", "SCENE_PLAN_CAPACITY"); }

export function validateScenePlanInput(value: unknown): ScenePlanInput {
  const input = exact(value, "format,scene,continuity,assets,capabilities,instruction,previousProposal");
  if (input.format !== "studio-scene-plan-input-v1") return fail("Unknown scene input version.");
  text(input.instruction, SCENE_PLAN_LIMITS.instruction);
  const scene = exact(input.scene, "title,records"); text(scene.title, 256);
  const records = array(scene.records, SCENE_PLAN_LIMITS.records, 1), sourceIds = new Set<string>(); let sourceBytes = 0;
  for (const value of records) {
    const r = exact(value, "id,type,text,groupId,speakerId,dialogueId,reason"); hash(r.id); hash(r.groupId); if (sourceIds.has(r.id) || !recordTypes.includes(r.type as string)) return fail("Duplicate record or unknown reviewed type."); sourceIds.add(r.id);
    text(r.text, SCENE_PLAN_LIMITS.sourceBytes, true); sourceBytes += utf8(r.text);
    for (const id of [r.speakerId, r.dialogueId]) if (id !== null) hash(id);
    if (r.reason !== null) text(r.reason, 600);
  }
  if (sourceBytes > SCENE_PLAN_LIMITS.sourceBytes || !(records[0] as ScenePlanSourceRecord).text.trim() || (records[0] as ScenePlanSourceRecord).type !== "heading") return fail("Select a complete reviewed heading-based scene within the preserved source capacity.", "SCENE_PLAN_CAPACITY");
  const byId = new Map((records as ScenePlanSourceRecord[]).map(r => [r.id, r]));
  const groups = new Set<string>(); let lastGroup = "";
  for (const r of records as ScenePlanSourceRecord[]) {
    if (r.groupId !== lastGroup) { if (groups.has(r.groupId) || r.groupId !== r.id) return fail("Reviewed groups must remain contiguous and begin at their first source record."); groups.add(r.groupId); lastGroup = r.groupId; }
    if (!sourceIds.has(r.groupId) || r.speakerId !== null && (!sourceIds.has(r.speakerId) || byId.get(r.speakerId)?.type !== "character" || r.speakerId === r.id) || r.dialogueId !== null && (!sourceIds.has(r.dialogueId) || byId.get(r.dialogueId)?.type !== "dialogue" || r.dialogueId === r.id)) return fail("Reviewed relationships must resolve within the selected scene.");
    if (!["dialogue", "parenthetical", "character-extension"].includes(r.type) && r.speakerId !== null || r.type !== "parenthetical" && r.dialogueId !== null) return fail("A reviewed relationship conflicts with its record type.");
    if (["dialogue", "parenthetical", "character-extension"].includes(r.type) && (r.speakerId === null || byId.get(r.speakerId)?.groupId !== r.groupId) || r.type === "parenthetical" && (r.dialogueId === null || byId.get(r.dialogueId)?.groupId !== r.groupId || byId.get(r.dialogueId)?.speakerId !== r.speakerId)) return fail("Reviewed dialogue and delivery relationships must retain their explicit group and speaker.");
  }
  for (const groupId of groups) {
    const members = (records as ScenePlanSourceRecord[]).filter(r => r.groupId === groupId);
    if (members.some(r => ["character", "character-extension", "dialogue", "parenthetical"].includes(r.type))) {
      if (members[0].type !== "character" || members.filter(r => r.type === "character").length !== 1 || !members.some(r => r.type === "dialogue") || members.some(r => !["character", "character-extension", "dialogue", "parenthetical"].includes(r.type))) return fail("Reviewed dialogue groups retain one leading cue and explicit dialogue, without unrelated records.");
    } else if (members.some(r => r.type !== members[0].type)) return fail("Reviewed non-dialogue groups cannot silently mix element types.");
  }
  const continuityIds = new Set<string>();
  for (const value of array(input.continuity, SCENE_PLAN_LIMITS.continuity)) {
    const item = exact(value, "id,category,name,text,origin"); ref(item.id); text(item.category, 32); text(item.name, 80); text(item.text, 600); if (continuityIds.has(item.id)) return fail("Duplicate approved-continuity reference."); continuityIds.add(item.id);
    const origin = exact(item.origin, "kind,revision,turnId,proposalDigest"); integer(origin.revision, 256, 1);
    if (origin.kind === "user-supplied") { if (origin.turnId !== null || origin.proposalDigest !== null) return fail("User-supplied continuity cannot claim a proposal approval."); }
    else if (origin.kind === "approved-production-choice") { hash(origin.turnId); hash(origin.proposalDigest); }
    else if (origin.kind === "approved-section-choice") { if (origin.turnId !== null) return fail("A historical section choice cannot invent a conversation turn."); hash(origin.proposalDigest); }
    else return fail("Only explicitly saved continuity or production choices are provided.");
  }
  const assetIds = new Set<string>();
  for (const value of array(input.assets, SCENE_PLAN_LIMITS.availableAssets)) { const item = exact(value, "id,kind,label,version,contentHash"); ref(item.id); if (!assetKinds.includes(item.kind as ScenePlanAsset["kind"]) || assetIds.has(item.id)) return fail("Unknown or duplicate available asset."); assetIds.add(item.id); text(item.label, 256); integer(item.version, 1_000_000, 1); hash(item.contentHash); }
  const capabilityIds = new Set<string>();
  for (const value of array(input.capabilities, SCENE_PLAN_LIMITS.capabilities)) { const item = exact(value, "id,label,status,operations,limitation"); ref(item.id); if (capabilityIds.has(item.id) || item.status !== "implemented" && item.status !== "not-connected") return fail("Invalid capability snapshot."); capabilityIds.add(item.id); text(item.label, 128); text(item.limitation, 1200); for (const operation of array(item.operations, 12)) text(operation, 256); if (item.status === "not-connected" && (item.operations as unknown[]).length) return fail("An unconnected tool cannot advertise available execution operations."); }
  if (input.previousProposal !== null) validateScenePlanResponseInner(input.previousProposal, input as unknown as ScenePlanInput);
  boundedJson(value, SCENE_PLAN_LIMITS.inputBytes); return value as ScenePlanInput;
}

function validateScenePlanResponseInner(value: unknown, input: ScenePlanInput): ScenePlanResponse {
  const response = exact(value, "format,summary,shots,assets,suggestions,unresolved");
  if (response.format !== "studio-scene-production-plan-v1" && response.format !== "studio-scene-baseline-plan-v1") return fail("Unknown production-proposal version."); text(response.summary, 320);
  const ids = new Set(input.scene.records.map(r => r.id)), continuity = new Set(input.continuity.map(c => c.id)), available = new Map(input.assets.map(a => [a.id, a]));
  const shots = array(response.shots, SCENE_PLAN_LIMITS.shots, response.format === "studio-scene-baseline-plan-v1" ? 0 : 1), assets = array(response.assets, SCENE_PLAN_LIMITS.assets), suggestions = array(response.suggestions, SCENE_PLAN_LIMITS.suggestions), unresolved = array(response.unresolved, SCENE_PLAN_LIMITS.unresolved);
  for (const value of shots) { const shot = exact(value, "purpose,description,sourceIds,assetIndexes"); text(shot.purpose, SCENE_PLAN_LIMITS.shotPurpose); text(shot.description, SCENE_PLAN_LIMITS.shotDescription); refs(shot.sourceIds, ids); indexes(shot.assetIndexes, assets.length, SCENE_PLAN_LIMITS.assets); }
  for (const value of assets) {
    const asset = exact(value, "kind,name,requirement,sourceIds,continuityRefs,availability,existingAssetRef"); if (!assetKinds.includes(asset.kind as ScenePlanAsset["kind"])) return fail("Unknown production asset category."); text(asset.name, 80); text(asset.requirement, 320); refs(asset.sourceIds, ids); refs(asset.continuityRefs, continuity, SCENE_PLAN_LIMITS.continuity, 0);
    if (asset.availability === "existing") { if (typeof asset.existingAssetRef !== "string" || !available.has(asset.existingAssetRef) || available.get(asset.existingAssetRef)?.kind !== asset.kind) return fail("An existing asset must resolve to the actual provided inventory and kind."); }
    else if (asset.availability === "needs-creation" || asset.availability === "unresolved") { if (asset.existingAssetRef !== null) return fail("An uncreated or unresolved asset cannot claim an existing reference."); }
    else return fail("Unknown asset availability.");
  }
  for (const value of suggestions) { const suggestion = exact(value, "kind,text,sourceIds,shotIndexes"); if (!suggestionKinds.includes(suggestion.kind as ScenePlanSuggestionKind)) return fail("Unknown creative-suggestion category."); text(suggestion.text, 600); refs(suggestion.sourceIds, ids); indexes(suggestion.shotIndexes, shots.length, SCENE_PLAN_LIMITS.shots, 1); }
  for (const value of unresolved) { const item = exact(value, "question,sourceIds,blocking"); text(item.question, 320); refs(item.sourceIds, ids); if (typeof item.blocking !== "boolean") return fail("Unresolved decisions need an explicit blocking flag."); }
  boundedJson(value, SCENE_PLAN_LIMITS.responseBytes); return value as ScenePlanResponse;
}
export function validateScenePlanResponse(value: unknown, input: ScenePlanInput): ScenePlanResponse { validateScenePlanInput(input); return validateScenePlanResponseInner(value, input); }
export function parseScenePlanResponse(raw: string, input: ScenePlanInput): ScenePlanResponse {
  if (typeof raw !== "string" || utf8(raw) > SCENE_PLAN_LIMITS.responseBytes || raw.charCodeAt(0) === 0xfeff) return fail("The complete model response is outside its bound.");
  let value: unknown; try { value = JSON.parse(raw); } catch { return fail("The model response is not one complete JSON value."); }
  // Historical scene planning never acquires the application-owned baseline
  // protocol merely by returning its discriminant. Treatment has its own parser.
  if (!value || typeof value !== "object" || (value as { format?: unknown }).format !== "studio-scene-production-plan-v1") return fail("The model response does not match the scene-planning protocol.");
  // JSON.parse alone loses duplicate keys. Inspect bounded lexical keys without repair.
  const scopes: (Set<string> | null)[] = [];
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]; if (c === "{" || c === "[") { scopes.push(c === "{" ? new Set() : null); if (scopes.length > 32) return fail("Response nesting exceeds its bound."); }
    else if (c === "}" || c === "]") scopes.pop();
    else if (c === '"') { const start = i++; while (i < raw.length) { if (raw[i] === "\\") i += 2; else if (raw[i] === '"') break; else i++; } let next = i + 1; while (/\s/u.test(raw[next] || "x")) next++; if (raw[next] === ":") { const key = JSON.parse(raw.slice(start, i + 1)); const keys = scopes.at(-1); if (!keys || keys.has(key)) return fail("Duplicate model-response fields are rejected."); keys.add(key); } }
  }
  return validateScenePlanResponse(value, input);
}
export function scenePlanCoverage(response: ScenePlanResponse, input: ScenePlanInput) {
  validateScenePlanResponse(response, input);
  const production = new Set([...response.shots.flatMap(s => s.sourceIds), ...response.assets.flatMap(a => a.sourceIds)]), unresolved = new Set(response.unresolved.flatMap(u => u.sourceIds));
  const required = input.scene.records.filter(r => r.type !== "blank" && r.text.trim());
  return { requiredIds: required.map(r => r.id), assignedIds: required.filter(r => production.has(r.id)).map(r => r.id), unresolvedIds: required.filter(r => unresolved.has(r.id)).map(r => r.id), unassignedIds: required.filter(r => !production.has(r.id) && !unresolved.has(r.id)).map(r => r.id), blockingDecisionCount: response.unresolved.filter(u => u.blocking).length, semanticCompleteness: false as const, executionAuthority: false as const };
}
export function validateScenePlanBinding(value: unknown): ScenePlanBinding {
  const b = exact(value, "format,projectId,sourceVersion,sourceSha256,layoutVersion,layoutId,layoutBinding,parserVersion,mode,sceneId,recordIds,continuityVersion,continuityDigest,assetsDigest,capabilitiesDigest,approvedChoicesDigest");
  if (b.format !== "studio-scene-plan-binding-v1" || typeof b.projectId !== "string" || !/^project_[a-z0-9_]{1,96}$/u.test(b.projectId) || b.mode !== "text" && b.mode !== "fountain") return fail("Invalid server-owned scene binding.");
  integer(b.sourceVersion, 128, 1); integer(b.layoutVersion, 128, 1); integer(b.continuityVersion, 128); text(b.parserVersion, 80);
  for (const key of ["sourceSha256", "layoutId", "layoutBinding", "sceneId", "continuityDigest", "assetsDigest", "capabilitiesDigest", "approvedChoicesDigest"]) hash(b[key]);
  const ids = array(b.recordIds, SCENE_PLAN_LIMITS.records, 1); ids.forEach(hash); if (new Set(ids).size !== ids.length || ids[0] !== b.sceneId) return fail("The selected scene must bind its exact ordered records."); return value as ScenePlanBinding;
}
const editableLists = {
  shots: { maximum: SCENE_PLAN_LIMITS.shots, fields: ["purpose", "description", "sourceIds", "assetIndexes"] },
  assets: { maximum: SCENE_PLAN_LIMITS.assets, fields: ["kind", "name", "requirement", "sourceIds", "continuityRefs", "availability", "existingAssetRef"] },
  suggestions: { maximum: SCENE_PLAN_LIMITS.suggestions, fields: ["kind", "text", "sourceIds", "shotIndexes"] },
  unresolved: { maximum: SCENE_PLAN_LIMITS.unresolved, fields: ["question", "sourceIds", "blocking"] },
} as const;
// One summary plus every field of each bounded response item. References stay one
// substantive field; new/removed items stay one item rather than fabricated edits.
const maximumChangedFields = 177;
function validChangedPath(path: unknown): path is string {
  if (path === "response.summary") return true;
  if (typeof path !== "string") return false;
  const match = /^response\.(shots|assets|suggestions|unresolved)\[(0|[1-9]\d*)\](?:\.([a-zA-Z]+))?$/u.exec(path);
  if (!match) return false;
  const list = editableLists[match[1] as keyof typeof editableLists];
  return Number(match[2]) < list.maximum && (match[3] === undefined || (list.fields as readonly string[]).includes(match[3]));
}
export function validateScenePlanEditorRevision(value: unknown): ScenePlanEditorRevision {
  const revision = exact(value, "format,parentTurnId,parentProposalDigest,actor,editedAt,reason,changes");
  if (revision.format !== "studio-scene-plan-editor-revision-v1") return fail("Unknown editor-authored scene revision version.");
  hash(revision.parentTurnId); hash(revision.parentProposalDigest); stamp(revision.editedAt); text(revision.reason, 600);
  validateScenePlanEditorActor(revision.actor);
  const seen = new Set<string>();
  for (const entry of array(revision.changes, maximumChangedFields, 1)) {
    const change = exact(entry, "path,beforeDigest,afterDigest");
    if (!validChangedPath(change.path) || seen.has(change.path)) return fail("Editor provenance must identify distinct bounded response fields.");
    seen.add(change.path);
    if (change.beforeDigest !== null) hash(change.beforeDigest);
    if (change.afterDigest !== null) hash(change.afterDigest);
    if (change.beforeDigest === change.afterDigest) return fail("An editor change must identify an actual added, removed or changed value.");
  }
  return value as ScenePlanEditorRevision;
}
function validateScenePlanEditorActor(value: unknown): void {
  const actor = exact(value, "kind,id");
  if (actor.kind !== "test-operator" && actor.kind !== "local-operator") return fail("A scene edit requires an explicit supported operator origin.");
  ref(actor.id);
  if (actor.kind === "local-operator" && actor.id !== "local-studio-operator") return fail("The local operator role cannot claim an authenticated personal identity.");
}
/** Preview is read-only. Its digest is an exact freshness binding, not an approval
 * token. The server reconstructs the context before any explicit draft save. */
export function validateScenePlanDraftContext(value: unknown, hashCanonical?: (value: unknown) => string): ScenePlanDraftContext {
  const c = exact(value, "format,projectId,shotId,revision,input,binding,bindingDigest");
  const binding = validateScenePlanBinding(c.binding), input = validateScenePlanInput(c.input);
  if (c.format !== "studio-scene-plan-draft-context-v1" || c.projectId !== binding.projectId || typeof c.shotId !== "string" || !/^shot_[a-z0-9_]{1,96}$/u.test(c.shotId) || input.instruction !== SCENE_PLAN_MANUAL_INSTRUCTION || input.previousProposal !== null || comparable(binding.recordIds) !== comparable(input.scene.records.map(r => r.id))) return fail("The manual draft must use this exact reviewed source context.");
  integer(c.revision, 256); hash(c.bindingDigest);
  if (hashCanonical && hashCanonical(binding) !== c.bindingDigest) return fail("The draft context identity differs from its exact source binding.");
  return value as ScenePlanDraftContext;
}
/** Compare already validated responses; no trimming, repair, reference remapping or
 * approval occurs. The complete parent and descendant make each digest auditable. */
export function scenePlanChangedFields(before: ScenePlanResponse, after: ScenePlanResponse, hashCanonical: (value: unknown) => string): ScenePlanChangedField[] {
  for (const response of [before, after]) {
    exact(response, "format,summary,shots,assets,suggestions,unresolved");
    if (!["studio-scene-production-plan-v1", "studio-scene-baseline-plan-v1"].includes(response.format) || response.format !== before.format) return fail("An editor revision cannot change the response contract.");
    text(response.summary, 320);
  }
  const changes: ScenePlanChangedField[] = [];
  function compare(path: string, oldValue: unknown, newValue: unknown) {
    if (comparable(oldValue) === comparable(newValue)) return;
    const beforeDigest = oldValue === undefined ? null : hashCanonical(oldValue), afterDigest = newValue === undefined ? null : hashCanonical(newValue);
    if (beforeDigest !== null) hash(beforeDigest); if (afterDigest !== null) hash(afterDigest);
    changes.push({ path, beforeDigest, afterDigest });
  }
  compare("response.summary", before.summary, after.summary);
  for (const key of Object.keys(editableLists) as (keyof typeof editableLists)[]) {
    const spec = editableLists[key], left = array(before[key], spec.maximum), right = array(after[key], spec.maximum);
    const values = (items: unknown[]) => items.map(item => exact(item, spec.fields.join(",")));
    const oldItems = values(left), newItems = values(right);
    for (let index = 0; index < Math.max(left.length, right.length); index++) {
      const path = `response.${key}[${index}]`;
      if (!oldItems[index] || !newItems[index]) compare(path, oldItems[index], newItems[index]);
      else for (const field of spec.fields) compare(`${path}.${field}`, oldItems[index][field], newItems[index][field]);
    }
  }
  return changes;
}
/** Exact digest payload shared with server binder; absent editor metadata preserves
 * every historical model-proposal digest byte-for-byte. The model never authors it. */
export function scenePlanProposalDigestPayload(proposal: Omit<ScenePlanProposal, "proposalDigest"> | ScenePlanProposal) { const { format, projectId, shotId, binding, input, response, requestId, provenance } = proposal; return { format, projectId, shotId, binding, input, response, requestId, provenance, ...(Object.hasOwn(proposal, "editorRevision") ? { editorRevision: proposal.editorRevision } : {}), ...(Object.hasOwn(proposal, "treatmentParent") ? { treatmentParent: proposal.treatmentParent } : {}) }; }
export function validateScenePlanProposal(value: unknown, hashCanonical?: (value: unknown) => string): ScenePlanProposal {
  const p = exact(value, "format,projectId,shotId,binding,input,response,requestId,proposalDigest,provenance" + (value && typeof value === "object" && Object.hasOwn(value, "editorRevision") ? ",editorRevision" : "") + (value && typeof value === "object" && Object.hasOwn(value, "treatmentParent") ? ",treatmentParent" : ""));
  const binding = validateScenePlanBinding(p.binding), input = validateScenePlanInput(p.input); validateScenePlanResponseInner(p.response, input);
  if (!["studio-scene-plan-proposal-v1", "studio-scene-plan-operator-proposal-v1", "studio-scene-baseline-proposal-v1"].includes(String(p.format)) || p.projectId !== binding.projectId || typeof p.shotId !== "string" || !/^shot_[a-z0-9_]{1,96}$/u.test(p.shotId) || comparable(binding.recordIds) !== comparable(input.scene.records.map(r => r.id))) return fail("Proposal scope and exact reviewed input do not agree.");
  hash(p.requestId); hash(p.proposalDigest);
  const baseline = (p.response as ScenePlanResponse).format === "studio-scene-baseline-plan-v1";
  if (p.format === "studio-scene-plan-operator-proposal-v1" || p.format === "studio-scene-baseline-proposal-v1") {
    const provenance = exact(p.provenance, "kind,actor,authoredAt,reason");
    if (provenance.kind !== (p.format === "studio-scene-baseline-proposal-v1" ? "application-baseline" : "operator-authored") || input.instruction !== SCENE_PLAN_MANUAL_INSTRUCTION || input.previousProposal !== null || baseline !== (p.format === "studio-scene-baseline-proposal-v1") || Object.hasOwn(p, "treatmentParent")) return fail("A local-origin draft cannot claim a model response, inherited model context or a different workflow.");
    validateScenePlanEditorActor(provenance.actor); stamp(provenance.authoredAt); text(provenance.reason, 600);
  } else {
    const provenance = exact(p.provenance, "adapterId,model,modelDigest,requestDigest,responseDigest"); text(provenance.adapterId, 128); text(provenance.model, 128); hash(provenance.modelDigest); hash(provenance.requestDigest); hash(provenance.responseDigest);
  }
  if (p.format === "studio-scene-plan-proposal-v1") {
    if (baseline !== Object.hasOwn(p, "treatmentParent")) return fail("Optional treatment must identify its saved baseline parent.");
    if (baseline) { const parent = exact(p.treatmentParent, "turnId,proposalDigest"); hash(parent.turnId); hash(parent.proposalDigest); if (parent.turnId === p.requestId) return fail("Treatment must be a separate unapproved proposal."); }
  }
  if (p.format === "studio-scene-baseline-proposal-v1" && !Object.hasOwn(p, "editorRevision") && comparable(p.response) !== comparable({ format: "studio-scene-baseline-plan-v1", summary: SCENE_PLAN_BASELINE_SUMMARY, shots: [], assets: [], suggestions: [], unresolved: [] })) return fail("Application baseline creation cannot manufacture or conceal a treatment.");
  if (p.format === "studio-scene-baseline-proposal-v1" && (p.provenance as { reason: string }).reason !== SCENE_PLAN_BASELINE_REASON) return fail("Application baseline origin must retain its exact creation record.");
  if (Object.hasOwn(p, "editorRevision")) validateScenePlanEditorRevision(p.editorRevision);
  if (hashCanonical && hashCanonical(scenePlanProposalDigestPayload(value as ScenePlanProposal)) !== p.proposalDigest) return fail("Stored proposal identity does not match its exact content.");
  return value as ScenePlanProposal;
}
/** Persistence also verifies an earlier parent turn and its admissible state. This
 * function proves content lineage only; it grants no review or execution authority. */
export function validateScenePlanEditedParent(value: unknown, parentValue: unknown, hashCanonical: (value: unknown) => string): ScenePlanProposal {
  const proposal = validateScenePlanProposal(value, hashCanonical), parent = validateScenePlanProposal(parentValue, hashCanonical), edit = proposal.editorRevision;
  if (!edit || edit.parentTurnId !== parent.requestId || edit.parentProposalDigest !== parent.proposalDigest || proposal.requestId === parent.requestId || proposal.projectId !== parent.projectId || proposal.shotId !== parent.shotId) return fail("The edited revision must identify a distinct descendant of its exact parent proposal.");
  for (const field of ["format", "input", "binding", "provenance", "treatmentParent"] as const) if (comparable(proposal[field]) !== comparable(parent[field])) return fail("An editor revision cannot rewrite the parent source, continuity, context or originating provenance.");
  const changes = scenePlanChangedFields(parent.response, proposal.response, hashCanonical);
  if (!changes.length || comparable(changes) !== comparable(edit.changes)) return fail("Recorded editor changes do not match the complete parent and descendant content.");
  return proposal;
}
/** Optional AI is a new proposal about the same complete application-owned work.
 * It cannot replace source, user asset state or the saved parent. */
export function validateSceneTreatmentParent(value: unknown, parentValue: unknown, hashCanonical: (value: unknown) => string): ScenePlanProposal {
  const proposal = validateScenePlanProposal(value, hashCanonical), parent = validateScenePlanProposal(parentValue, hashCanonical);
  if (proposal.format !== "studio-scene-plan-proposal-v1" || !proposal.treatmentParent || proposal.editorRevision || proposal.treatmentParent.turnId !== parent.requestId || proposal.treatmentParent.proposalDigest !== parent.proposalDigest || proposal.requestId === parent.requestId || parent.response.format !== "studio-scene-baseline-plan-v1") return fail("Treatment must retain a distinct exact baseline parent.");
  for (const field of ["projectId", "shotId", "input", "binding"] as const) if (comparable(proposal[field]) !== comparable(parent[field])) return fail("Treatment cannot replace the saved source or context.");
  if (comparable(proposal.response.assets) !== comparable(parent.response.assets) || comparable(proposal.response.unresolved.slice(0, parent.response.unresolved.length)) !== comparable(parent.response.unresolved)) return fail("Treatment cannot erase operator asset state or unresolved decisions.");
  return proposal;
}
export function validateScenePlanChoice(value: unknown, proposal?: ScenePlanProposal): ScenePlanChoice {
  const choice = exact(value, "format,turnId,requestId,proposalDigest,suggestionIndex,text,kind,sourceIds,approvedAt,approvalRevision,binding");
  if (choice.format !== "studio-scene-plan-choice-v1" || !suggestionKinds.includes(choice.kind as ScenePlanSuggestionKind)) return fail("Invalid explicit production-choice origin.");
  hash(choice.turnId); hash(choice.requestId); hash(choice.proposalDigest); integer(choice.suggestionIndex, SCENE_PLAN_LIMITS.suggestions - 1); integer(choice.approvalRevision, 256, 1); stamp(choice.approvedAt); text(choice.text, 600); const binding = validateScenePlanBinding(choice.binding); refs(choice.sourceIds, new Set(binding.recordIds));
  if (proposal) { const p = validateScenePlanProposal(proposal), suggestion = p.response.suggestions[choice.suggestionIndex]; if (!suggestion || p.requestId !== choice.requestId || p.proposalDigest !== choice.proposalDigest || comparable(p.binding) !== comparable(binding) || suggestion.text !== choice.text || suggestion.kind !== choice.kind || comparable(suggestion.sourceIds) !== comparable(choice.sourceIds)) return fail("Saved production choice must match the exact approved proposal item."); }
  return value as ScenePlanChoice;
}
export function scenePlanResponseSchema(): Record<string, unknown> {
  const string = (maxLength: number) => ({ type: "string", minLength: 1, maxLength });
  const object = (properties: Record<string, unknown>) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
  const list = (items: unknown, maxItems: number, minItems = 0) => ({ type: "array", minItems, maxItems, items });
  const references = (max = 128, min = 1) => ({ ...list({ type: "string", pattern: "^[a-f0-9]{64}$" }, max, min), uniqueItems: true });
  const positions = (max: number, min = 0) => ({ ...list({ type: "integer", minimum: 0, maximum: max - 1 }, max, min), uniqueItems: true });
  return object({ format: { type: "string", enum: ["studio-scene-production-plan-v1"] }, summary: string(320), shots: list(object({ purpose: string(160), description: string(600), sourceIds: references(), assetIndexes: positions(12) }), 6, 1), assets: list(object({ kind: { type: "string", enum: assetKinds }, name: string(80), requirement: string(320), sourceIds: references(), continuityRefs: { ...list({ type: "string", pattern: "^[a-zA-Z0-9_-]{1,128}$" }, 20), uniqueItems: true }, availability: { type: "string", enum: ["existing", "needs-creation", "unresolved"] }, existingAssetRef: { type: ["string", "null"], maxLength: 128 } }), 12), suggestions: list(object({ kind: { type: "string", enum: suggestionKinds }, text: string(600), sourceIds: references(), shotIndexes: positions(6, 1) }), 8), unresolved: list(object({ question: string(320), sourceIds: references(), blocking: { type: "boolean" } }), 12) });
}
