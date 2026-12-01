import "server-only";
import { openStudioOperatorRepository } from "./operator-repository.server";
import type { StudioRepository } from "./store.server";
import { createSourceLayoutService } from "./source-layout-service.server";

function repository<T>(operation: (repo: StudioRepository) => T): T {
  const repo = openStudioOperatorRepository();
  try { return operation(repo); } finally { repo.close(); }
}
export const sourceLayout = createSourceLayoutService({
  load: projectId => repository(repo => ({ planning: repo.readProductionPlan(projectId), history: repo.readSourceLayoutHistory(projectId) })),
  commit: (planning, expected, next) => repository(repo => repo.commitSourceLayout(planning, expected, next)),
});
