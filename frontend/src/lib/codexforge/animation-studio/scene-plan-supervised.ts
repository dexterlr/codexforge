import { ScenePlanError, validateScenePlanProposal, validateScenePlanResponse, type ScenePlanInput, type ScenePlanProposal, type ScenePlanResponse } from "./scene-plan-contract";
import { scenePlanSourceRequirements } from "./scene-plan-source-lock";
import { createScenePlanBaselineCoverage, scenePlanBaselineItems, type ScenePlanBaselineCoverage } from "./scene-plan-baseline-coverage";

export type ScenePlanBaselineDisplay = Pick<ScenePlanBaselineCoverage, "coverageItems">;
export function scenePlanBaselineDisplay(proposal: ScenePlanProposal): ScenePlanBaselineDisplay {
  validateScenePlanProposal(proposal);
  return { coverageItems: scenePlanBaselineItems(proposal.input) };
}

/** Source-only baseline is reconstructed, never copied from model output or
 * persisted as a second source/history system. Historical snapshots stay intact. */
export function scenePlanBaselineView(proposal: ScenePlanProposal, digest: (value: unknown) => string): ScenePlanBaselineCoverage {
  validateScenePlanProposal(proposal, digest);
  return createScenePlanBaselineCoverage(proposal.input, proposal.binding, digest);
}

/** Mechanical reference coverage, NOT proof of faithful meaning. All records of
 * a whole reviewed work group must occur in one treatment. Assets, a lone cue or
 * an unresolved question do not substitute for production treatment. */
export function supervisedPlanCoverage(response: ScenePlanResponse, input: ScenePlanInput) {
  validateScenePlanResponse(response, input);
  const work = scenePlanSourceRequirements(input);
  const assigned = (ids: string[]) => response.shots.some(shot => ids.every(id => shot.sourceIds.includes(id)));
  const untreatedIds = work.filter(item => !assigned(item.recordIds)).map(item => item.id);
  const unresolvedSource = work.filter(item => ["text", "blank", "unsupported"].includes(item.kind));
  return {
    requiredIds: work.map(item => item.id),
    assignedIds: work.filter(item => assigned(item.recordIds)).map(item => item.id),
    untreatedIds, unassignedIds: untreatedIds,
    unresolvedIds: work.filter(item => unresolvedSource.includes(item) || response.unresolved.some(question => question.sourceIds.some(id => item.recordIds.includes(id)))).map(item => item.id),
    blockingDecisionCount: response.unresolved.filter(item => item.blocking).length + unresolvedSource.length,
    semanticCompleteness: false as const, executionAuthority: false as const,
  };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical((value as Record<string, unknown>)[key])).join(",") + "}";
  return JSON.stringify(value);
}

/** Check display fields against the proposal's exact source snapshot. Hashes
 * remain server-verified; this browser check does not pretend to authenticate
 * them, grant review or decide current freshness. Only source-only views pass. */
export function validateScenePlanBaselineView(value: unknown, proposal: ScenePlanProposal): ScenePlanBaselineCoverage {
  validateScenePlanProposal(proposal);
  const reject = (): never => { throw new ScenePlanError("SCENE_PLAN_BASELINE_VIEW_INVALID", "Required work differs from the saved source. Reload the saved plan before reviewing it."); };
  if (!value || typeof value !== "object" || Array.isArray(value)) return reject();
  const view = value as ScenePlanBaselineCoverage, work = scenePlanSourceRequirements(proposal.input);
  if (view.format !== "studio-scene-baseline-coverage-v1" || canonical(view.binding) !== canonical(proposal.binding) || !Array.isArray(view.coverageItems) || view.coverageItems.length !== work.length || view.proposal !== null || !Array.isArray(view.assets) || view.assets.length) return reject();
  for (const [index, item] of work.entries()) {
    const mode = item.kind === "dialogue" ? "deliver-exact-dialogue-turns" : item.kind === "action" ? "perform-complete-action-passage" : item.kind === "heading" ? "establish-source-context" : "review-hold";
    const expected = { id: "coverage-" + item.id, requiredWorkId: item.id, sourceOrder: item.sourceOrder, source: item,
      presentation: { mode, requirementScope: "whole-reviewed-work-group" }, constraints: { retainedIn: "whole-authoritative-source-passage", extraction: "not-performed" }, continuityRelevance: "unreviewed", assetRequirementState: "unresolved", reviewStatus: "unreviewed" };
    if (canonical(view.coverageItems[index]) !== canonical(expected)) return reject();
  }
  if (canonical(view.continuityContext) !== canonical({ version: proposal.binding.continuityVersion, digest: proposal.binding.continuityDigest, approvedChoicesDigest: proposal.binding.approvedChoicesDigest, entries: proposal.input.continuity }) || canonical(view.catalogueContext) !== canonical({ digest: proposal.binding.assetsDigest, entries: proposal.input.assets })) return reject();
  const ids = view.coverageItems.map(item => item.id);
  const states = ids.map(coverageItemId => ({ coverageItemId, sourcePresent: true, baselineCovered: true, aiTreated: false, reviewed: false, presentationIndexes: [], assetIndexes: [], suggestionIndexes: [], unresolvedIndexes: [] }));
  if (canonical(view.states) !== canonical(states) || canonical(view.coverage) !== canonical({ requiredWorkIds: work.map(item => item.id), baselineCoverageItemIds: ids, aiTreatedCoverageItemIds: [], untreatedCoverageItemIds: ids, unresolvedSourceCoverageItemIds: view.coverageItems.filter(item => item.presentation.mode === "review-hold").map(item => item.id), semanticReviewRequiredCoverageItemIds: ids, semanticCompleteness: false, productionReady: false }) || canonical(view.authority) !== canonical({ sourceRequirements: "server-resolved-reviewed-source", treatment: "unapproved-proposal", approval: "not-approved", execution: false, automaticContinuity: false, automaticUse: false })) return reject();
  return view;
}
