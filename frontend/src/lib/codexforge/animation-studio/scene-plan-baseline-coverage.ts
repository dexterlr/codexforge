/** Offline candidate only: application-owned minimum production coverage, before
 * and independent of AI. No runtime, transport, persistence, approval or history
 * integration. The existing authoritative reviewed-source resolver MUST supply
 * input/binding; a digest or shape check does not authenticate source review.
 * Whole reviewed groups are retained, not inferred clauses or semantic facts.
 */
import {
  SCENE_PLAN_LIMITS, ScenePlanError, validateScenePlanResponse,
  type ScenePlanAsset, type ScenePlanBinding, type ScenePlanInput,
  type ScenePlanSuggestionKind,
} from "./scene-plan-contract";
import { SOURCE_LOCK_MAX_BYTES, scenePlanSourceRequirements, type SourceLockedRequirement } from "./scene-plan-source-lock";
import { createScenePlanSkeleton, type ScenePlanSkeleton } from "./scene-plan-skeleton";

type Digest = (value: unknown) => string;
type CoverageRefs = { coverageItemIds: string[] };
/** Internal application-bound candidate, not a model-facing request schema.
 * A future adapter must bind native identities/digests from application state;
 * this prototype does not ask a model to author those authority fields. */
export type ScenePlanBaselineProposal = {
  format: "studio-scene-baseline-treatment-v1";
  /** Exact source-only baseline.digest, never an earlier attachment's digest. */
  baselineDigest: string;
  summary: string;
  /** Multiple whole IDs propose grouping; repeated whole IDs across entries
   * propose presentation splitting. Neither operation divides requirements. */
  presentations: (CoverageRefs & { purpose: string; description: string; assetIndexes: number[] })[];
  assets: (CoverageRefs & {
    kind: ScenePlanAsset["kind"]; name: string; requirement: string;
    continuityRefs: string[]; availability: "existing" | "needs-creation" | "unresolved";
    existingAssetRef: string | null;
  })[];
  suggestions: (CoverageRefs & {
    kind: ScenePlanSuggestionKind | "framing" | "performance";
    text: string; presentationIndexes: number[];
  })[];
  unresolved: (CoverageRefs & { question: string; blocking: boolean })[];
  /** A complete permutation of presentation indexes; never source order. */
  filmingOrder: number[] | null;
};
export type ScenePlanBaselineCoverageItem = {
  id: string; requiredWorkId: string; sourceOrder: number; source: SourceLockedRequirement;
  presentation: {
    mode: "deliver-exact-dialogue-turns" | "perform-complete-action-passage" | "establish-source-context" | "review-hold";
    requirementScope: "whole-reviewed-work-group";
  };
  constraints: { retainedIn: "whole-authoritative-source-passage"; extraction: "not-performed" };
  continuityRelevance: "unreviewed";
  assetRequirementState: "unresolved";
  reviewStatus: "unreviewed";
};
export type ScenePlanBaselineCoverage = {
  format: "studio-scene-baseline-coverage-v1";
  binding: ScenePlanBinding; inputDigest: string; sourceSkeletonDigest: string;
  /** Source-owned slots are identical before/after every optional attachment. */
  coverageItems: ScenePlanBaselineCoverageItem[];
  continuityContext: {
    version: number; digest: string; approvedChoicesDigest: string;
    entries: ScenePlanInput["continuity"];
  };
  catalogueContext: { digest: string; entries: ScenePlanAsset[] };
  /** These states explicitly separate presence, production slots, optional
   * attachment and review. No operation in this candidate grants review. */
  states: {
    coverageItemId: string; sourcePresent: true; baselineCovered: true;
    aiTreated: boolean; reviewed: false;
    presentationIndexes: number[]; assetIndexes: number[];
    suggestionIndexes: number[]; unresolvedIndexes: number[];
  }[];
  proposal: ScenePlanBaselineProposal | null;
  assets: {
    assetIndex: number; proposal: ScenePlanBaselineProposal["assets"][number];
    catalogueMatch: ScenePlanAsset | null; availabilityAuthority: "catalogue" | "none";
    associationStatus: "unreviewed"; rightsReadiness: "unverified";
  }[];
  coverage: {
    requiredWorkIds: string[]; baselineCoverageItemIds: string[];
    aiTreatedCoverageItemIds: string[]; untreatedCoverageItemIds: string[];
    unresolvedSourceCoverageItemIds: string[]; semanticReviewRequiredCoverageItemIds: string[];
    semanticCompleteness: false; productionReady: false;
  };
  authority: ScenePlanSkeleton["authority"];
  digest: string;
};

const fail = (message: string): never => { throw new ScenePlanError("SCENE_PLAN_BASELINE_COVERAGE_INVALID", message); };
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
/** Inspect descriptors before reading caller fields or serializing. Inherit the
 * source-lock artifact bound without enlarging any input/model response limit. */
function boundedData(value: unknown, maximum = SOURCE_LOCK_MAX_BYTES): void {
  const ancestors = new Set<object>(); let nodes = 0, characters = 0;
  function visit(item: unknown, depth: number): void {
    if (++nodes > maximum || depth > 24) return fail("Baseline data exceeds its structural bound.");
    if (item === null || typeof item === "boolean") return;
    if (typeof item === "string") {
      characters += item.length;
      if (characters > maximum) return fail("Baseline data exceeds its byte bound; nothing was truncated.");
      return;
    }
    if (typeof item === "number" && Number.isFinite(item) && !Object.is(item, -0)) return;
    if (typeof item !== "object") return fail("Baseline data must contain only plain JSON values.");
    if (ancestors.has(item)) return fail("Cyclic baseline data is not supported.");
    const isArray = Array.isArray(item), proto = Object.getPrototypeOf(item);
    if (isArray ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) return fail("Baseline data must contain plain objects and arrays.");
    const descriptors = Object.getOwnPropertyDescriptors(item), keys = Reflect.ownKeys(item);
    if (keys.some(key => typeof key !== "string")) return fail("Symbol fields are not supported.");
    const length = isArray ? descriptors.length.value as number : 0;
    if (isArray && (length > maximum || keys.length !== length + 1)) return fail("Sparse or extended baseline lists are not supported.");
    ancestors.add(item);
    for (const key of keys as string[]) {
      if (isArray && key === "length") continue;
      const descriptor = descriptors[key];
      if (!("value" in descriptor) || !descriptor.enumerable || key === "toJSON") return fail("Baseline properties must be ordinary data fields.");
      if (isArray && (!/^(0|[1-9]\d*)$/u.test(key) || Number(key) >= length)) return fail("Invalid baseline list entry.");
      characters += key.length;
      if (characters > maximum) return fail("Baseline data exceeds its byte bound.");
      visit(descriptor.value, depth + 1);
    }
    ancestors.delete(item);
  }
  visit(value, 0);
  if (new TextEncoder().encode(JSON.stringify(value)).length > maximum) return fail("Baseline data exceeds its byte bound; nothing was truncated.");
}
function exact(value: unknown, fields: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join() !== fields.split(",").sort().join()) return fail("Unknown, missing or replacement baseline-proposal fields.");
  return value as Record<string, unknown>;
}
function list(value: unknown, maximum: number, minimum = 0): unknown[] {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) return fail("A baseline-proposal list is outside its unchanged bound.");
  return value;
}
function seal(body: Omit<ScenePlanBaselineCoverage, "digest">, digest: Digest): ScenePlanBaselineCoverage {
  boundedData(body);
  const artifact = { ...body, digest: hash(digest, body) };
  boundedData(artifact);
  return freeze(artifact);
}
function coverageItem(work: { id: string; sourceOrder: number; source: SourceLockedRequirement }): ScenePlanBaselineCoverageItem {
  return {
    id: "coverage-" + work.id, requiredWorkId: work.id, sourceOrder: work.sourceOrder, source: work.source,
    presentation: { mode: work.source.kind === "dialogue" ? "deliver-exact-dialogue-turns" : work.source.kind === "action" ? "perform-complete-action-passage" : work.source.kind === "heading" ? "establish-source-context" : "review-hold", requirementScope: "whole-reviewed-work-group" },
    constraints: { retainedIn: "whole-authoritative-source-passage", extraction: "not-performed" },
    continuityRelevance: "unreviewed", assetRequirementState: "unresolved", reviewStatus: "unreviewed",
  };
}
/** Display projection of the same qualified rows. No second source snapshot is
 * sent over HTTP; the client already has the validated exact proposal input.
 * This carries no hash, freshness, review or execution authority. */
export function scenePlanBaselineItems(input: ScenePlanInput): ScenePlanBaselineCoverageItem[] {
  return freeze(scenePlanSourceRequirements(input).map(source => coverageItem({ id: source.id, sourceOrder: source.sourceOrder, source })));
}

/** One concrete minimum production slot per existing required-work group. All
 * exact source records, turn/speaker/delivery relationships and source order are
 * retained. Negative instructions stay in that passage; none are extracted or
 * asserted understood. Unresolved source receives a visible review-hold slot.
 * Dialogue groups may contain several turns: the whole ordered group survives.
 */
export function createScenePlanBaselineCoverage(
  input: ScenePlanInput, binding: ScenePlanBinding, digest: Digest,
): ScenePlanBaselineCoverage {
  boundedData(input, SCENE_PLAN_LIMITS.inputBytes); boundedData(binding);
  const skeleton = createScenePlanSkeleton(input, binding, digest);
  const coverageItems = skeleton.requiredWork.map(coverageItem);
  const ids = coverageItems.map(item => item.id);
  return seal({
    format: "studio-scene-baseline-coverage-v1", binding: skeleton.binding,
    inputDigest: skeleton.inputDigest, sourceSkeletonDigest: skeleton.digest, coverageItems,
    continuityContext: {
      version: skeleton.binding.continuityVersion, digest: skeleton.binding.continuityDigest,
      approvedChoicesDigest: skeleton.binding.approvedChoicesDigest, entries: skeleton.continuity,
    },
    // Context is not an item association, asset-requirement resolution, rights
    // check or readiness grant. The resolver owns catalogue identity/version.
    catalogueContext: { digest: skeleton.binding.assetsDigest, entries: clone(input.assets) },
    states: ids.map(coverageItemId => ({
      coverageItemId, sourcePresent: true, baselineCovered: true, aiTreated: false, reviewed: false,
      presentationIndexes: [], assetIndexes: [], suggestionIndexes: [], unresolvedIndexes: [],
    })),
    proposal: null, assets: [],
    coverage: {
      requiredWorkIds: coverageItems.map(item => item.requiredWorkId), baselineCoverageItemIds: ids,
      aiTreatedCoverageItemIds: [], untreatedCoverageItemIds: ids,
      unresolvedSourceCoverageItemIds: coverageItems.filter(item => item.presentation.mode === "review-hold").map(item => item.id),
      semanticReviewRequiredCoverageItemIds: ids, semanticCompleteness: false, productionReady: false,
    },
    authority: skeleton.authority,
  }, digest);
}

/** Native future optimizer contract only, NOT a legacy-response converter.
 * Whole coverage IDs are checked first. A group's actual first record is then
 * used solely to reuse the unchanged strict text/index/catalogue validator.
 * That internal projection is not a citation, semantic claim or replacement for
 * any full source group. Framing/performance reuse camera/staging field checks;
 * their native categories and entire original proposal remain unchanged.
 */
function validateProposal(value: unknown, baseline: ScenePlanBaselineCoverage, input: ScenePlanInput): ScenePlanBaselineProposal {
  boundedData(value, SCENE_PLAN_LIMITS.responseBytes);
  const proposal = exact(value, "format,baselineDigest,summary,presentations,assets,suggestions,unresolved,filmingOrder");
  if (proposal.format !== "studio-scene-baseline-treatment-v1" || proposal.baselineDigest !== baseline.digest) return fail("Treatment must address this exact source-only baseline and version.");
  const items = new Map(baseline.coverageItems.map(item => [item.id, item]));
  function sourceIds(value: unknown): string[] {
    const ids = list(value, SCENE_PLAN_LIMITS.records, 1), seen = new Set<string>();
    for (const id of ids) {
      if (typeof id !== "string" || !items.has(id) || seen.has(id)) return fail("A whole coverage-item reference is unknown or duplicated.");
      seen.add(id);
    }
    return baseline.coverageItems.filter(item => seen.has(item.id)).map(item => item.source.recordIds[0]);
  }
  const presentations = list(proposal.presentations, SCENE_PLAN_LIMITS.shots, 1).map(value => {
    const presentation = exact(value, "purpose,description,coverageItemIds,assetIndexes");
    return { purpose: presentation.purpose, description: presentation.description, sourceIds: sourceIds(presentation.coverageItemIds), assetIndexes: presentation.assetIndexes };
  });
  const assets = list(proposal.assets, SCENE_PLAN_LIMITS.assets).map(value => {
    const asset = exact(value, "kind,name,requirement,coverageItemIds,continuityRefs,availability,existingAssetRef");
    return { kind: asset.kind, name: asset.name, requirement: asset.requirement, sourceIds: sourceIds(asset.coverageItemIds), continuityRefs: asset.continuityRefs, availability: asset.availability, existingAssetRef: asset.existingAssetRef };
  });
  const suggestions = list(proposal.suggestions, SCENE_PLAN_LIMITS.suggestions).map(value => {
    const suggestion = exact(value, "kind,text,coverageItemIds,presentationIndexes");
    return { kind: suggestion.kind === "framing" ? "camera" : suggestion.kind === "performance" ? "staging" : suggestion.kind,
      text: suggestion.text, sourceIds: sourceIds(suggestion.coverageItemIds), shotIndexes: suggestion.presentationIndexes };
  });
  const unresolved = list(proposal.unresolved, SCENE_PLAN_LIMITS.unresolved).map(value => {
    const item = exact(value, "question,coverageItemIds,blocking");
    return { question: item.question, sourceIds: sourceIds(item.coverageItemIds), blocking: item.blocking };
  });
  validateScenePlanResponse({ format: "studio-scene-production-plan-v1", summary: proposal.summary,
    shots: presentations, assets, suggestions, unresolved }, input);
  if (proposal.filmingOrder !== null) {
    const order = list(proposal.filmingOrder, presentations.length, presentations.length), seen = new Set<number>();
    for (const index of order) {
      if (typeof index !== "number" || !Number.isSafeInteger(index) || Object.is(index, -0) || index < 0 || index >= presentations.length || seen.has(index)) return fail("Proposed filming order must be a complete distinct permutation of presentation indexes.");
      seen.add(index);
    }
  }
  return clone(value as ScenePlanBaselineProposal);
}

function attachValidated(baseline: ScenePlanBaselineCoverage, value: unknown, input: ScenePlanInput, digest: Digest): ScenePlanBaselineCoverage {
  const proposal = validateProposal(value, baseline, input);
  const links = (items: CoverageRefs[], id: string) => items.flatMap((item, index) => item.coverageItemIds.includes(id) ? [index] : []);
  const states = baseline.states.map(state => {
    const presentationIndexes = links(proposal.presentations, state.coverageItemId);
    return { ...state, presentationIndexes, aiTreated: presentationIndexes.length > 0,
      assetIndexes: links(proposal.assets, state.coverageItemId),
      suggestionIndexes: links(proposal.suggestions, state.coverageItemId),
      unresolvedIndexes: links(proposal.unresolved, state.coverageItemId) };
  });
  const { digest: sourceDigest, ...body } = baseline;
  if (proposal.baselineDigest !== sourceDigest) return fail("The source-only baseline identity changed.");
  return seal({ ...body, states, proposal,
    assets: proposal.assets.map((asset, assetIndex) => {
      const catalogueMatch = asset.availability === "existing" ? clone(input.assets.find(item => item.id === asset.existingAssetRef)!) : null;
      return { assetIndex, proposal: asset, catalogueMatch,
        availabilityAuthority: catalogueMatch ? "catalogue" as const : "none" as const,
        associationStatus: "unreviewed" as const, rightsReadiness: "unverified" as const };
    }),
    coverage: { ...body.coverage,
      aiTreatedCoverageItemIds: states.filter(state => state.aiTreated).map(state => state.coverageItemId),
      untreatedCoverageItemIds: states.filter(state => !state.aiTreated).map(state => state.coverageItemId),
    },
  }, digest);
}

/** Atomic optional attachment. Invalid/stale proposals throw without replacing
 * the independent source-only fallback. Partial proposals leave every minimum
 * slot intact. Rejection means retaining that original baseline, not invoking
 * a new rejection/approval/history system. No treatment is approved here.
 */
export function attachScenePlanBaselineProposal(
  baselineValue: unknown, proposalValue: unknown,
  input: ScenePlanInput, binding: ScenePlanBinding, digest: Digest,
): ScenePlanBaselineCoverage {
  // Check both caller artifacts before either can be read or serialized.
  boundedData(baselineValue); boundedData(proposalValue, SCENE_PLAN_LIMITS.responseBytes);
  const baseline = validateScenePlanBaselineCoverage(baselineValue, input, binding, digest);
  if (baseline.proposal !== null) return fail("Attach to the source-only baseline; previous proposals are not overwritten.");
  return attachValidated(baseline, proposalValue, input, digest);
}

/** Rebuild against CURRENT authoritative context. A recomputed attacker-supplied
 * digest cannot replace source, slots, states, continuity or catalogue context.
 * Changes to source/layout, continuity/approved choices, assets or capabilities
 * stale the artifact. Exact reopening still grants no semantic approval.
 */
export function validateScenePlanBaselineCoverage(
  value: unknown, input: ScenePlanInput, binding: ScenePlanBinding, digest: Digest,
): ScenePlanBaselineCoverage {
  boundedData(value);
  if (!value || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, "proposal")) return fail("A complete application-owned baseline is required.");
  const baseline = createScenePlanBaselineCoverage(input, binding, digest);
  const proposal = (value as Record<string, unknown>).proposal;
  const expected = proposal === null ? baseline : attachValidated(baseline, proposal, input, digest);
  if (comparable(value) !== comparable(expected)) return fail("Baseline is stale, modified or differs from its exact source-derived production coverage.");
  return expected;
}
