import "server-only";
import { ProductionPlanError, isVersionedProductionPlanRecord, type ProductionPlanRecord } from "./production-plan-contract";
import { validateSourceLayout, validateSourceLayoutOverlay, reviewedSourceLayoutReference, sourceLayoutIsStale, type SourceLayoutDocument, type SourceLayoutOverlay } from "./source-layout-contract";

/** Prospective evidence boundary only. Existing model protocols and old proposals
 * are unchanged; this function does not request or manufacture any AI response. */
export function buildProductionPlanLayoutReference(record: ProductionPlanRecord, rawLayout: SourceLayoutDocument, rawOverlay: SourceLayoutOverlay) {
  if (!isVersionedProductionPlanRecord(record) || !record.source) throw new ProductionPlanError("PLAN_LAYOUT_SOURCE_REQUIRED", "A preserved source version is required.");
  if (sourceLayoutIsStale(rawLayout, { projectId: record.projectId, sourceVersion: record.sourceVersion, sourceSha256: record.source.sha256 })) throw new ProductionPlanError("PLAN_LAYOUT_STALE", "A reviewed layout cannot be rebound to another source.");
  const layout = validateSourceLayout(rawLayout, record.source.text);
  const overlay = validateSourceLayoutOverlay(rawOverlay, layout, record.source.text);
  return reviewedSourceLayoutReference(layout, overlay, record.source.text);
}
