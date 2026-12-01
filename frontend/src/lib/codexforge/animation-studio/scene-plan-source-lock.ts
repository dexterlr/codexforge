/** Offline source-locked planning prototype. Pure data only: no runtime wiring,
 * model transport, persistence, approval or execution.
 *
 * Input and binding MUST come from the existing authoritative reviewed-source
 * resolver. Shape checks cannot authenticate an original script or its review.
 * Exact retention is not proof of semantic understanding or correct associations.
 */
import {
  ScenePlanError,
  validateScenePlanBinding,
  validateScenePlanInput,
  validateScenePlanResponse,
  type ScenePlanAsset,
  type ScenePlanBinding,
  type ScenePlanContinuity,
  type ScenePlanInput,
  type ScenePlanResponse,
  type ScenePlanSourceRecord,
} from "./scene-plan-contract";

// Bound for this derived offline artifact, NOT a model/request/input limit change.
export const SOURCE_LOCK_MAX_BYTES = 524_288;
type Digest = (value: unknown) => string;
type Dialogue = {
  dialogueId: string; speakerId: string; text: string;
  delivery: { id: string; text: string }[];
};
export type SourceLockedRequirement = {
  id: string; sourceOrder: number; kind: ScenePlanSourceRecord["type"];
  recordIds: string[]; records: ScenePlanSourceRecord[];
  originalText: string; speaker: { id: string; text: string } | null;
  extensions: { id: string; text: string }[]; dialogue: Dialogue[];
};
export type SourceLockedScenePlan = {
  format: "studio-scene-source-locked-plan-v1";
  binding: ScenePlanBinding; inputDigest: string;
  requirements: SourceLockedRequirement[];
  treatments: {
    shotIndex: number; purpose: string; description: string;
    proposedSourceIds: string[]; requirementIds: string[];
    proposedAssetIndexes: number[]; associationStatus: "unreviewed";
  }[];
  assets: {
    assetIndex: number; proposal: ScenePlanResponse["assets"][number];
    catalogueMatch: ScenePlanAsset | null;
    availabilityAuthority: "catalogue" | "none";
    associationStatus: "unreviewed";
  }[];
  continuity: ScenePlanContinuity[];
  suggestions: ScenePlanResponse["suggestions"];
  unresolved: ScenePlanResponse["unresolved"];
  proposedResponse: ScenePlanResponse | null;
  coverage: {
    requiredIds: string[]; proposedIds: string[]; unassignedIds: string[];
    partiallyCitedIds: string[]; unresolvedSourceIds: string[];
    semanticReviewRequiredIds: string[]; semanticCompleteness: false;
  };
  authority: {
    sourceRequirements: "server-resolved-reviewed-source";
    treatment: "unapproved-proposal"; approval: "not-approved";
    execution: false; automaticContinuity: false; automaticUse: false;
  };
  digest: string;
};
const fail = (message: string): never => { throw new ScenePlanError("SCENE_PLAN_SOURCE_LOCK_INVALID", message); };
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
function hash(digest: Digest, value: unknown): string {
  const result = digest(value);
  if (!/^[a-f0-9]{64}$/u.test(result)) return fail("A canonical SHA-256 data digest is required.");
  return result;
}
function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function comparable(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(comparable).join(",") + "]";
  if (value !== null && typeof value === "object") return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + comparable((value as Record<string, unknown>)[key])).join(",") + "}";
  return JSON.stringify(value);
}
/** Inspect descriptors before serialization: no getters, toJSON, sparse lists,
 * cycles or non-JSON values. Limits apply before recursive comparison/hash work. */
function boundedData(value: unknown): void {
  const ancestors = new Set<object>(); let nodes = 0, characters = 0;
  function visit(item: unknown, depth: number): void {
    if (++nodes > SOURCE_LOCK_MAX_BYTES || depth > 24) return fail("Source-lock data exceeds its structural bound.");
    if (item === null || typeof item === "boolean") return;
    if (typeof item === "string") {
      characters += item.length;
      if (characters > SOURCE_LOCK_MAX_BYTES) return fail("Source-lock data exceeds its byte bound; nothing was truncated.");
      return;
    }
    if (typeof item === "number" && Number.isFinite(item) && !Object.is(item, -0)) return;
    if (typeof item !== "object") return fail("Source-lock data must contain only plain JSON values.");
    if (ancestors.has(item)) return fail("Cyclic source-lock data is not supported.");
    const isArray = Array.isArray(item), proto = Object.getPrototypeOf(item);
    if (isArray ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) return fail("Source-lock data must contain plain objects and arrays.");
    const descriptors = Object.getOwnPropertyDescriptors(item), keys = Reflect.ownKeys(item);
    if (keys.some(key => typeof key !== "string")) return fail("Symbol fields are not supported.");
    if (isArray && (item.length > SOURCE_LOCK_MAX_BYTES || keys.length !== item.length + 1)) return fail("Sparse or extended source-lock lists are not supported.");
    ancestors.add(item);
    for (const key of keys as string[]) {
      if (isArray && key === "length") continue;
      const d = descriptors[key];
      if (!("value" in d) || !d.enumerable || key === "toJSON") return fail("Source-lock properties must be ordinary data fields.");
      if (isArray && (!/^(0|[1-9]\d*)$/u.test(key) || Number(key) >= item.length)) return fail("Invalid source-lock list entry.");
      characters += key.length;
      if (characters > SOURCE_LOCK_MAX_BYTES) return fail("Source-lock data exceeds its byte bound.");
      visit(d.value, depth + 1);
    }
    ancestors.delete(item);
  }
  visit(value, 0);
  if (new TextEncoder().encode(JSON.stringify(value)).length > SOURCE_LOCK_MAX_BYTES) return fail("Source-lock data exceeds its byte bound; nothing was truncated.");
}

/** Retains the complete reviewed groups, not just the records a proposal chose.
 * Group boundaries/types are supplied reviewed classifications, not new inference.
 * Concatenation inserts no separators: exact record text remains authoritative. */
function requirements(input: ScenePlanInput): SourceLockedRequirement[] {
  const groups: { sourceOrder: number; records: ScenePlanSourceRecord[] }[] = [];
  for (const [index, record] of input.scene.records.entries()) {
    const previous = groups.at(-1);
    if (previous?.records[0].groupId === record.groupId) previous.records.push(record);
    else groups.push({ sourceOrder: index, records: [record] });
  }
  // A reviewed "blank" label cannot erase non-whitespace source text. Retain
  // that contradictory classification and flag it for review below.
  return groups.filter(group => group.records.some(r => r.text.trim())).map(group => {
    const records = group.records, dialogue = records.filter(r => r.type === "dialogue").map(r => ({
      dialogueId: r.id, speakerId: r.speakerId!,
      text: r.text,
      delivery: records.filter(p => p.type === "parenthetical" && p.dialogueId === r.id).map(p => ({ id: p.id, text: p.text })),
    }));
    // One cue and its ordered extensions per reviewed group: repeating them on
    // each dialogue line would multiply valid source text into an oversized file.
    const cue = records.find(r => r.type === "character");
    return { id: records[0].groupId, sourceOrder: group.sourceOrder,
      kind: dialogue.length ? "dialogue" as const : records[0].type,
      recordIds: records.map(r => r.id), records, originalText: records.map(r => r.text).join(""),
      speaker: cue ? { id: cue.id, text: cue.text } : null,
      extensions: records.filter(r => r.type === "character-extension").map(r => ({ id: r.id, text: r.text })), dialogue };
  });
}

/** Browser display/coverage uses the same qualified grouping, without inventing
 * a digest or granting source-review authority. The server resolver owns input. */
export function scenePlanSourceRequirements(input: ScenePlanInput): SourceLockedRequirement[] {
  validateScenePlanInput(input);
  return freeze(requirements(clone(input)));
}

export function assembleSourceLockedScenePlan(
  currentInput: ScenePlanInput, currentBinding: ScenePlanBinding,
  responseOrNull: ScenePlanResponse | null, digest: Digest,
): SourceLockedScenePlan {
  // Validate the existing strict contract first; failed model output is never repaired.
  validateScenePlanInput(currentInput); validateScenePlanBinding(currentBinding);
  if (responseOrNull !== null) validateScenePlanResponse(responseOrNull, currentInput);
  if (currentBinding.sceneId !== currentInput.scene.records[0].id || comparable(currentBinding.recordIds) !== comparable(currentInput.scene.records.map(r => r.id)) || currentBinding.assetsDigest !== hash(digest, currentInput.assets) || currentBinding.capabilitiesDigest !== hash(digest, currentInput.capabilities)) return fail("Source-lock context does not match its current server binding.");
  // Continuity/source/layout digests use server-owned envelopes not present here;
  // do not pretend to re-authenticate those from a selected scene or flattened notes.
  const input = clone(currentInput), binding = clone(currentBinding), proposedResponse = clone(responseOrNull);
  const required = requirements(input), partiallyCited = new Set<string>();
  const treatments = (proposedResponse?.shots ?? []).map((shot, shotIndex) => {
    const ids = new Set(shot.sourceIds);
    const linked = required.filter(r => r.recordIds.some(id => ids.has(id)));
    for (const r of linked) if (!r.recordIds.every(id => ids.has(id))) partiallyCited.add(r.id);
    return { shotIndex, purpose: shot.purpose, description: shot.description,
      proposedSourceIds: shot.sourceIds, requirementIds: linked.map(r => r.id),
      proposedAssetIndexes: shot.assetIndexes, associationStatus: "unreviewed" as const };
  });
  const proposed = new Set(treatments.flatMap(t => t.requirementIds)), requiredIds = required.map(r => r.id);
  const body = {
    format: "studio-scene-source-locked-plan-v1" as const, binding, inputDigest: hash(digest, input),
    requirements: required, treatments,
    assets: (proposedResponse?.assets ?? []).map((proposal, assetIndex) => {
      // Strict response validation already requires the exact catalogue ID and kind.
      // Existence alone does not establish semantic relevance, rights or readiness.
      const catalogueMatch = proposal.availability === "existing" ? input.assets.find(a => a.id === proposal.existingAssetRef)! : null;
      return { assetIndex, proposal, catalogueMatch,
        availabilityAuthority: catalogueMatch ? "catalogue" as const : "none" as const,
        associationStatus: "unreviewed" as const };
    }),
    continuity: input.continuity, suggestions: proposedResponse?.suggestions ?? [],
    unresolved: proposedResponse?.unresolved ?? [], proposedResponse,
    coverage: {
      requiredIds, proposedIds: requiredIds.filter(id => proposed.has(id)),
      unassignedIds: requiredIds.filter(id => !proposed.has(id)),
      partiallyCitedIds: requiredIds.filter(id => partiallyCited.has(id)),
      unresolvedSourceIds: required.filter(r => r.kind === "unsupported" || r.kind === "text" || r.kind === "blank").map(r => r.id),
      semanticReviewRequiredIds: [...requiredIds], semanticCompleteness: false as const,
    },
    authority: {
      sourceRequirements: "server-resolved-reviewed-source" as const,
      treatment: "unapproved-proposal" as const, approval: "not-approved" as const,
      execution: false as const, automaticContinuity: false as const, automaticUse: false as const,
    },
  };
  boundedData(body);
  const artifact = { ...body, digest: hash(digest, body) };
  boundedData(artifact);
  return freeze(artifact);
}

/** Reopening is checked against CURRENT authoritative context and exact derived
 * data, not merely a self-reported digest. A valid digest grants no approval. */
export function validateSourceLockedScenePlan(
  value: unknown, currentInput: ScenePlanInput, currentBinding: ScenePlanBinding, digest: Digest,
): SourceLockedScenePlan {
  boundedData(value);
  if (!value || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, "proposedResponse")) return fail("A complete source-locked plan is required.");
  const proposed = (value as Record<string, unknown>).proposedResponse;
  if (proposed !== null) validateScenePlanResponse(proposed, currentInput);
  const expected = assembleSourceLockedScenePlan(currentInput, currentBinding, proposed as ScenePlanResponse | null, digest);
  if (comparable(value) !== comparable(expected)) return fail("Source-lock artifact is stale, modified or does not match its exact derived context.");
  return expected;
}
