/** Offline candidate only: the application creates required work BEFORE any
 * optional treatment. No transport, persistence, approval, history mutation or
 * execution is connected here. Inputs MUST come from buildScenePlanContext's
 * authoritative reviewed-source resolver; shape validation cannot authenticate
 * a script or its review. Whole reviewed groups are requirements/context, NOT
 * finished shots, inferred sub-actions or proof of semantic understanding.
 */
import {
  SCENE_PLAN_LIMITS, ScenePlanError, validateScenePlanResponse,
  type ScenePlanAsset, type ScenePlanBinding, type ScenePlanInput,
  type ScenePlanSuggestionKind,
} from "./scene-plan-contract";
import {
  SOURCE_LOCK_MAX_BYTES, assembleSourceLockedScenePlan,
  type SourceLockedRequirement, type SourceLockedScenePlan,
} from "./scene-plan-source-lock";

type Digest = (value: unknown) => string;
type WorkRefs = { requiredWorkIds: string[] };
export type ScenePlanSkeletonProposal = {
  format: "studio-scene-skeleton-treatment-v1";
  /** The exact SOURCE-ONLY skeleton digest, not a previous treatment's digest. */
  skeletonDigest: string;
  summary: string;
  treatments: (WorkRefs & { purpose: string; description: string; assetIndexes: number[] })[];
  assets: (WorkRefs & {
    kind: ScenePlanAsset["kind"]; name: string; requirement: string;
    continuityRefs: string[]; availability: "existing" | "needs-creation" | "unresolved";
    existingAssetRef: string | null;
  })[];
  suggestions: (WorkRefs & { kind: ScenePlanSuggestionKind; text: string; treatmentIndexes: number[] })[];
  unresolved: (WorkRefs & { question: string; blocking: boolean })[];
  /** Optional full permutation of treatment indexes. This never orders source. */
  filmingOrder: number[] | null;
};
export type ScenePlanRequiredWork = {
  id: string; sourceOrder: number; source: SourceLockedRequirement;
  treatmentIndexes: number[]; assetIndexes: number[]; suggestionIndexes: number[];
  unresolvedIndexes: number[];
  treatment: "absent" | "proposed";
  reviewStatus: "unreviewed"; complete: false;
};
export type ScenePlanSkeleton = {
  format: "studio-scene-plan-skeleton-v1";
  binding: ScenePlanBinding; inputDigest: string; sourceSkeletonDigest: string;
  requiredWork: ScenePlanRequiredWork[];
  continuity: ScenePlanInput["continuity"];
  proposal: ScenePlanSkeletonProposal | null;
  assets: {
    assetIndex: number; proposal: ScenePlanSkeletonProposal["assets"][number];
    catalogueMatch: ScenePlanAsset | null; availabilityAuthority: "catalogue" | "none";
    associationStatus: "unreviewed";
  }[];
  coverage: {
    requiredIds: string[]; proposedIds: string[]; untreatedIds: string[];
    unresolvedSourceIds: string[]; semanticReviewRequiredIds: string[];
    semanticCompleteness: false;
  };
  authority: SourceLockedScenePlan["authority"];
  digest: string;
};

const fail = (message: string): never => { throw new ScenePlanError("SCENE_PLAN_SKELETON_INVALID", message); };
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
/** Inspect descriptors BEFORE serialization/validation. The artifact bound is
 * inherited from the source-lock artifact; model/input limits are not enlarged. */
function boundedData(value: unknown, maximum = SOURCE_LOCK_MAX_BYTES): void {
  const ancestors = new Set<object>(); let nodes = 0, characters = 0;
  function visit(item: unknown, depth: number): void {
    if (++nodes > maximum || depth > 24) return fail("Skeleton data exceeds its structural bound.");
    if (item === null || typeof item === "boolean") return;
    if (typeof item === "string") {
      characters += item.length;
      if (characters > maximum) return fail("Skeleton data exceeds its byte bound; nothing was truncated.");
      return;
    }
    if (typeof item === "number" && Number.isFinite(item) && !Object.is(item, -0)) return;
    if (typeof item !== "object") return fail("Skeleton data must contain only plain JSON values.");
    if (ancestors.has(item)) return fail("Cyclic skeleton data is not supported.");
    const isArray = Array.isArray(item), proto = Object.getPrototypeOf(item);
    if (isArray ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) return fail("Skeleton data must contain plain objects and arrays.");
    const descriptors = Object.getOwnPropertyDescriptors(item), keys = Reflect.ownKeys(item);
    if (keys.some(key => typeof key !== "string")) return fail("Symbol fields are not supported.");
    if (isArray && (item.length > maximum || keys.length !== item.length + 1)) return fail("Sparse or extended skeleton lists are not supported.");
    ancestors.add(item);
    for (const key of keys as string[]) {
      if (isArray && key === "length") continue;
      const descriptor = descriptors[key];
      if (!("value" in descriptor) || !descriptor.enumerable || key === "toJSON") return fail("Skeleton properties must be ordinary data fields.");
      if (isArray && (!/^(0|[1-9]\d*)$/u.test(key) || Number(key) >= item.length)) return fail("Invalid skeleton list entry.");
      characters += key.length;
      if (characters > maximum) return fail("Skeleton data exceeds its byte bound.");
      visit(descriptor.value, depth + 1);
    }
    ancestors.delete(item);
  }
  visit(value, 0);
  if (new TextEncoder().encode(JSON.stringify(value)).length > maximum) return fail("Skeleton data exceeds its byte bound; nothing was truncated.");
}
function exact(value: unknown, fields: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join() !== fields.split(",").sort().join()) return fail("Unknown, missing or replacement skeleton-proposal fields.");
  return value as Record<string, unknown>;
}
function list(value: unknown, maximum: number, minimum = 0): unknown[] {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) return fail("A skeleton-proposal list is outside its unchanged bound.");
  return value;
}

/** This is NOT a legacy-output converter. Only the explicit new contract is
 * accepted. After exact work-ID membership checking, each group's real first
 * record ID is used solely to reuse the unchanged strict text/index/catalogue
 * validator. This representative check is NOT a model citation or semantic
 * coverage claim. All records remain in the independent required-work item.
 * The original native proposal is retained, never the internal projection; it
 * is not inflated into repeated copies of every record ID to test text limits.
 */
function validateProposal(value: unknown, skeleton: ScenePlanSkeleton, input: ScenePlanInput): ScenePlanSkeletonProposal {
  boundedData(value, SCENE_PLAN_LIMITS.responseBytes);
  const proposal = exact(value, "format,skeletonDigest,summary,treatments,assets,suggestions,unresolved,filmingOrder");
  if (proposal.format !== "studio-scene-skeleton-treatment-v1" || proposal.skeletonDigest !== skeleton.digest) return fail("Treatment must address this exact source-only skeleton and version.");
  const required = new Map(skeleton.requiredWork.map(work => [work.id, work.source]));
  function sourceIds(value: unknown): string[] {
    const ids = list(value, SCENE_PLAN_LIMITS.records, 1), seen = new Set<string>();
    for (const id of ids) {
      if (typeof id !== "string" || !required.has(id) || seen.has(id)) return fail("A required-work reference is unknown or duplicated.");
      seen.add(id);
    }
    // These first record IDs are guaranteed by the reviewed group contract.
    // Source order is application-owned, independent of proposed filming order.
    return skeleton.requiredWork.filter(work => seen.has(work.id)).map(work => work.source.recordIds[0]);
  }
  const treatments = list(proposal.treatments, SCENE_PLAN_LIMITS.shots, 1).map(value => {
    const treatment = exact(value, "purpose,description,requiredWorkIds,assetIndexes");
    return { purpose: treatment.purpose, description: treatment.description, sourceIds: sourceIds(treatment.requiredWorkIds), assetIndexes: treatment.assetIndexes };
  });
  const assets = list(proposal.assets, SCENE_PLAN_LIMITS.assets).map(value => {
    const asset = exact(value, "kind,name,requirement,requiredWorkIds,continuityRefs,availability,existingAssetRef");
    return { kind: asset.kind, name: asset.name, requirement: asset.requirement, sourceIds: sourceIds(asset.requiredWorkIds), continuityRefs: asset.continuityRefs, availability: asset.availability, existingAssetRef: asset.existingAssetRef };
  });
  const suggestions = list(proposal.suggestions, SCENE_PLAN_LIMITS.suggestions).map(value => {
    const suggestion = exact(value, "kind,text,requiredWorkIds,treatmentIndexes");
    return { kind: suggestion.kind, text: suggestion.text, sourceIds: sourceIds(suggestion.requiredWorkIds), shotIndexes: suggestion.treatmentIndexes };
  });
  const unresolved = list(proposal.unresolved, SCENE_PLAN_LIMITS.unresolved).map(value => {
    const item = exact(value, "question,requiredWorkIds,blocking");
    return { question: item.question, sourceIds: sourceIds(item.requiredWorkIds), blocking: item.blocking };
  });
  validateScenePlanResponse({ format: "studio-scene-production-plan-v1", summary: proposal.summary, shots: treatments, assets, suggestions, unresolved }, input);
  if (proposal.filmingOrder !== null) {
    const order = list(proposal.filmingOrder, treatments.length, treatments.length), seen = new Set<number>();
    for (const index of order) {
      if (typeof index !== "number" || !Number.isSafeInteger(index) || Object.is(index, -0) || index < 0 || index >= treatments.length || seen.has(index)) return fail("Proposed filming order must be a complete distinct permutation of treatment indexes.");
      seen.add(index);
    }
  }
  return clone(value as ScenePlanSkeletonProposal);
}

function seal(body: Omit<ScenePlanSkeleton, "digest">, digest: Digest): ScenePlanSkeleton {
  boundedData(body);
  const artifact = { ...body, digest: hash(digest, body) };
  boundedData(artifact);
  return freeze(artifact);
}

/** Creates application-owned work without reading, needing or inventing a model
 * response. All nonempty reviewed groups survive, including unsupported/text and
 * contradictory nonempty blank groups. Multi-action passages remain whole.
 */
export function createScenePlanSkeleton(input: ScenePlanInput, binding: ScenePlanBinding, digest: Digest): ScenePlanSkeleton {
  boundedData(input, SCENE_PLAN_LIMITS.inputBytes); boundedData(binding);
  const source = assembleSourceLockedScenePlan(input, binding, null, digest);
  return seal({
    format: "studio-scene-plan-skeleton-v1", binding: source.binding,
    inputDigest: source.inputDigest, sourceSkeletonDigest: source.digest,
    requiredWork: source.requirements.map(requirement => ({
      id: requirement.id, sourceOrder: requirement.sourceOrder, source: requirement,
      treatmentIndexes: [], assetIndexes: [], suggestionIndexes: [], unresolvedIndexes: [],
      treatment: "absent", reviewStatus: "unreviewed", complete: false,
    })),
    continuity: source.continuity, proposal: null, assets: [],
    coverage: {
      requiredIds: source.coverage.requiredIds, proposedIds: [],
      untreatedIds: source.coverage.requiredIds,
      unresolvedSourceIds: source.coverage.unresolvedSourceIds,
      semanticReviewRequiredIds: source.coverage.requiredIds, semanticCompleteness: false,
    },
    authority: source.authority,
  }, digest);
}

function attachValidated(source: ScenePlanSkeleton, proposalValue: unknown, input: ScenePlanInput, digest: Digest): ScenePlanSkeleton {
  const proposal = validateProposal(proposalValue, source, input);
  const links = (items: WorkRefs[], id: string) => items.flatMap((item, index) => item.requiredWorkIds.includes(id) ? [index] : []);
  const requiredWork = source.requiredWork.map(work => {
    const treatmentIndexes = links(proposal.treatments, work.id);
    return { ...work, treatmentIndexes, assetIndexes: links(proposal.assets, work.id),
      suggestionIndexes: links(proposal.suggestions, work.id), unresolvedIndexes: links(proposal.unresolved, work.id),
      treatment: treatmentIndexes.length ? "proposed" as const : "absent" as const };
  });
  const { digest: sourceDigest, ...body } = source;
  // The proposal's skeletonDigest was verified above; do not inherit a previous
  // attachment's digest or allow its review status to replace source authority.
  if (proposal.skeletonDigest !== sourceDigest) return fail("The source-only identity changed.");
  return seal({ ...body, requiredWork, proposal,
    assets: proposal.assets.map((asset, assetIndex) => {
      // Unchanged strict validation already checked exact catalogue ID and kind.
      // Existence proves neither relevance, rights, readiness nor review approval.
      const catalogueMatch = asset.availability === "existing" ? clone(input.assets.find(item => item.id === asset.existingAssetRef)!) : null;
      return { assetIndex, proposal: asset, catalogueMatch,
        availabilityAuthority: catalogueMatch ? "catalogue" as const : "none" as const,
        associationStatus: "unreviewed" as const };
    }),
    coverage: { ...body.coverage,
      proposedIds: requiredWork.filter(work => work.treatment === "proposed").map(work => work.id),
      untreatedIds: requiredWork.filter(work => work.treatment === "absent").map(work => work.id),
    },
  }, digest);
}

/** Atomic optional attachment: invalid proposals throw before any new artifact is
 * returned. The independent source-only skeleton remains unchanged and usable.
 * A new attachment always starts there, not by silently editing a previous one.
 * The existing application's explicit review/history mechanisms are NOT invoked.
 */
export function attachScenePlanSkeletonProposal(
  skeletonValue: unknown, proposalValue: unknown,
  input: ScenePlanInput, binding: ScenePlanBinding, digest: Digest,
): ScenePlanSkeleton {
  const skeleton = validateScenePlanSkeleton(skeletonValue, input, binding, digest);
  if (skeleton.proposal !== null) return fail("Attach to the original source-only skeleton; previous treatments are not overwritten.");
  return attachValidated(skeleton, proposalValue, input, digest);
}

/** Reconstruct against CURRENT authoritative input/binding, not a self-reported
 * digest. Source/layout, continuity/choices, catalogue or capabilities changes
 * invalidate the artifact; recomputing a tampered artifact's hash does not help.
 * A reopened artifact still carries no approved meaning, execution or auto-use.
 */
export function validateScenePlanSkeleton(
  value: unknown, input: ScenePlanInput, binding: ScenePlanBinding, digest: Digest,
): ScenePlanSkeleton {
  boundedData(value);
  if (!value || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, "proposal")) return fail("A complete application-owned skeleton is required.");
  const source = createScenePlanSkeleton(input, binding, digest);
  const proposal = (value as Record<string, unknown>).proposal;
  const expected = proposal === null ? source : attachValidated(source, proposal, input, digest);
  if (comparable(value) !== comparable(expected)) return fail("Skeleton is stale, modified or differs from its exact source-derived work.");
  return expected;
}
