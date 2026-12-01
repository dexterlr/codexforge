import "server-only";
import { openStudioOperatorRepository } from "./operator-repository.server";
import type { StudioRepository } from "./store.server";
import type { StudioChatAiStatus } from "./studio-chat-contract";
import { ProductionPlanError } from "./production-plan-contract";
import { createProductionPlanService } from "./production-plan-service.server";

const SECTION_BREAKDOWN_UNAVAILABLE = "Automatic script section breakdown is not accepted for everyday use. Script import, source layout, continuity and reviewed manual scene drafts remain available. Other accepted AI features are unchanged.";
function unavailable(): never {
  throw new ProductionPlanError("PLAN_AI_UNAVAILABLE", SECTION_BREAKDOWN_UNAVAILABLE);
}
async function availability(): Promise<StudioChatAiStatus> {
  return { configured: false, available: false, model: null, reason: SECTION_BREAKDOWN_UNAVAILABLE,
    policy: { state: "unavailable", maximum: null, used: null, remaining: null, reason: SECTION_BREAKDOWN_UNAVAILABLE } };
}

function repository<T>(operation: (repo: StudioRepository) => T): T {
  const repo = openStudioOperatorRepository();
  try { return operation(repo); } finally { repo.close(); }
}
export const productionPlan = createProductionPlanService({
  load: projectId => repository(repo => repo.readProductionPlan(projectId)),
  context: projectId => repository(repo => { const project = repo.loadManifest(projectId); return { projectName: project.project.title, projectDigest: project.recordDigest }; }),
  commit: (expected, next, projectDigest) => repository(repo => repo.commitProductionPlan(expected, next, projectDigest)),
  // This unaccepted capability must not probe or borrow the accepted material-AI policy.
  // Preflight runs before the service persists a pending request; inference also fails closed.
  infer: async () => unavailable(),
  preflight: unavailable,
  availability,
});
