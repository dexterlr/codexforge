import "server-only";
import { randomUUID } from "node:crypto";
import { hashJarvisChatCanonicalJson as digest } from "../jarvis-chat/jarvis-chat-crypto";
import type { StudioId } from "./domain";
import type { StudioChatAiStatus } from "./studio-chat-contract";
import {
  PRODUCTION_PLAN_LIMITS, ProductionPlanError, buildProductionPlanSource,
  validateProductionPlanAction, validateProductionPlanModelInput,
  parseSourceBreakdownModelResponse, productionPlanContextDigestV2, productionPlanProposalDigest,
  isProductionPlanRecordV3, isVersionedProductionPlanRecord, buildProductionPlanEvidence, validateProductionPlanContinuity, productionPlanChoiceEntry,
  type ProductionPlanAction, type ProductionPlanRecord, type ProductionPlanModelInput,
  type ProductionPlanProvenance,
} from "./production-plan-contract";
import { resolveSourceBreakdown, type SourceBreakdownResponse } from "./production-plan-breakdown";

type Context = { projectName: string; projectDigest: string };
export type ProductionPlanView = Context & {
  projectId: StudioId<"project">; record: ProductionPlanRecord;
  staleSections: number[]; ai: StudioChatAiStatus;
};
type Dependencies = {
  load: (projectId: StudioId<"project">) => ProductionPlanRecord;
  commit: (expected: ProductionPlanRecord, next: ProductionPlanRecord, projectDigest: string) => ProductionPlanRecord;
  context: (projectId: StudioId<"project">) => Context;
  infer: (input: ProductionPlanModelInput) => Promise<{ response: SourceBreakdownResponse; provenance: ProductionPlanProvenance }>;
  availability: () => Promise<StudioChatAiStatus>;
  preflight?: (input: ProductionPlanModelInput) => void;
  sessionId?: string;
};
const fail = (code: string, message: string): never => { throw new ProductionPlanError(code, message); };
function safeError(error: unknown): string {
  if (error instanceof Error && "code" in error && /^(?:PLAN_|local_ai_|invalid_production_plan)/u.test(String(error.code)) && error.message.trim() === error.message && error.message.length <= 600 && !/[\u0000-\u001f\u007f]|(?:[a-z]:[\\/]|\\\\|https?:\/\/|(?:^|\s)\/[a-z])/iu.test(error.message)) return error.message;
  return "The planning result could not be confirmed. Saved source and request evidence remain; nothing was generated or automatically retried.";
}

/** Document review only. This service has no job, media, timeline or native-edit capability. */
export function createProductionPlanService(deps: Dependencies) {
  const sessionId = deps.sessionId ?? randomUUID();
  const running = new Set<string>();
  async function read(projectId: StudioId<"project">): Promise<ProductionPlanView> {
    const context = deps.context(projectId), record = deps.load(projectId);
    const staleSections = isVersionedProductionPlanRecord(record)
      ? record.sectionPlans.filter(plan => !record.source || plan.contextDigest !== productionPlanContextDigestV2(record, plan.sectionIndex, context.projectDigest)).map(plan => plan.sectionIndex)
      : record.sectionPlans.map(plan => plan.sectionIndex);
    return { projectId, ...context, record, staleSections, ai: await deps.availability() };
  }
  return {
    read,
    async execute(raw: ProductionPlanAction, key: string, signal?: AbortSignal): Promise<ProductionPlanView> {
      const input = validateProductionPlanAction(raw), projectId = input.projectId;
      if (!/^[a-zA-Z0-9_-]{8,128}$/u.test(key)) return fail("PLAN_INVALID_KEY", "Use one retained request identity for this explicit planning action.");
      if (signal?.aborted) return fail("PLAN_CANCELLED", "Planning was cancelled before admission.");
      const record = deps.load(projectId), context = deps.context(projectId);
      if (!isProductionPlanRecordV3(record)) return fail("PLAN_LEGACY_READ_ONLY", "This legacy planning document is read-only. Its source, notes and reviews were not migrated or granted source-complete authority.");
      const keyHash = digest(key), requestDigest = digest(input), replay = record.receipts.find(receipt => receipt.keyHash === keyHash);
      if (replay) {
        if (replay.requestDigest !== requestDigest) return fail("PLAN_REQUEST_CONFLICT", "This request identity belongs to different inputs. Nothing was retried.");
        return read(projectId); // Exact replay only observes saved state.
      }
      if (record.revision !== input.expectedRevision) return fail("PLAN_REVISION_CONFLICT", "The saved plan changed. Read it before making a new explicit request.");
      if (record.pending || running.has(projectId)) return fail("PLAN_BUSY", "An admitted section still needs a confirmed outcome. Read saved status; no second request was admitted.");
      const next = structuredClone(record);
      next.receipts.push({ keyHash, requestDigest, action: input.action });
      next.lastError = null;
      if (input.action === "import") {
        next.source = buildProductionPlanSource({ fileName: input.fileName, title: input.title, text: input.text });
        next.sourceVersion = record.sourceVersion + 1;
        next.sectionPlans = [];
        // Existing approved continuity rules remain explicit; prior scripts and plans
        // stay in immutable document revisions, never in an automatic execution queue.
        deps.commit(record, next, context.projectDigest);
        return read(projectId);
      }
      if (input.action === "continuity") {
        next.continuity = structuredClone(input.entries);
        const retained = new Set<number>();
        next.continuityOrigins = input.entries.map(entry => {
          const index = record.continuity.findIndex((previous, index) => !retained.has(index) && digest(previous) === digest(entry));
          if (index < 0) return { kind: "user-supplied" as const, savedRevision: record.revision + 1 };
          retained.add(index); return structuredClone(record.continuityOrigins[index]);
        });
        if (digest({ entries: next.continuity, origins: next.continuityOrigins }) !== digest({ entries: record.continuity, origins: record.continuityOrigins })) next.continuityVersion++;
        deps.commit(record, next, context.projectDigest);
        return read(projectId);
      }
      if (!record.source) return fail("PLAN_SOURCE_REQUIRED", "Save a script before planning or reviewing a section.");
      const section = record.source.sections[input.sectionIndex];
      if (!section) return fail("PLAN_SECTION_MISSING", "Choose an existing saved script section.");
      const contextDigest = productionPlanContextDigestV2(record, input.sectionIndex, context.projectDigest);
      if (input.action === "choice") {
        const plan = record.sectionPlans.find(item => item.sectionIndex === input.sectionIndex);
        if (!plan || plan.proposalDigest !== input.proposalDigest || plan.contextDigest !== contextDigest) return fail("PLAN_STALE", "The exact source, continuity or project changed. No old interpretation was saved as a choice.");
        if (plan.review !== "accepted" || plan.reviewRevision === null || !resolveSourceBreakdown(plan.interpretation, section.lines).readyForSemanticReview) return fail("PLAN_CHOICE_REVIEW", "Only an explicitly accepted current breakdown can supply a saved production choice.");
        const entry = productionPlanChoiceEntry(plan, input.group, input.index);
        next.continuity = validateProductionPlanContinuity([...record.continuity, entry]);
        next.continuityOrigins.push({ kind: "approved-choice", savedRevision: record.revision + 1, sectionIndex: input.sectionIndex, approvedPlanRevision: plan.reviewRevision, proposalDigest: plan.proposalDigest, group: input.group, index: input.index });
        next.continuityVersion++;
        deps.commit(record, next, context.projectDigest);
        return read(projectId);
      }
      if (input.action === "review") {
        const plan = next.sectionPlans.find(item => item.sectionIndex === input.sectionIndex);
        if (!plan || plan.proposalDigest !== input.proposalDigest || input.decision === "accepted" && plan.contextDigest !== contextDigest) return fail("PLAN_STALE", "The exact script, continuity or project context changed. This old review grants no new authority.");
        if (plan.review !== "pending") return fail("PLAN_ALREADY_REVIEWED", "This exact plan was already reviewed. Its saved decision is retained.");
        if (input.decision === "accepted" && !resolveSourceBreakdown(plan.interpretation, section.lines).readyForSemanticReview) return fail("PLAN_CLARIFICATION", "Resolve every unassigned passage, unresolved requirement and missing dialogue speaker before accepting the section. Coverage alone is not proof of meaning.");
        plan.review = input.decision;
        plan.reviewRevision = record.revision + 1;
        deps.commit(record, next, context.projectDigest);
        return read(projectId);
      }
      // Reserve both admission and bounded terminal/error snapshots before inference.
      // The unchanged persistent model policy is the only attempt ledger.
      if (record.revision + 3 > PRODUCTION_PLAN_LIMITS.revisions || next.receipts.length > PRODUCTION_PLAN_LIMITS.receipts || Buffer.byteLength(JSON.stringify(next)) + 16384 > PRODUCTION_PLAN_LIMITS.recordBytes) return fail("PLAN_CAPACITY", "The saved document cannot reserve room for this request and its result. Existing versions are retained; no inference was admitted.");
      const requestId = digest({ projectId, key, contextDigest });
      const modelInput: ProductionPlanModelInput = { source: { title: record.source.title, lines: section.lines }, continuity: record.continuity, instruction: input.instruction, requestId, signal };
      validateProductionPlanModelInput(modelInput);
      try { deps.preflight?.(modelInput); }
      catch (error) {
        if (error instanceof ProductionPlanError) throw error;
        throw new ProductionPlanError("PLAN_CONTEXT_LIMIT", safeError(error));
      }
      next.pending = { requestId, sectionIndex: input.sectionIndex, contextDigest, sessionId };
      deps.commit(record, next, context.projectDigest);
      running.add(projectId);
      try {
        const result = await deps.infer(modelInput);
        if (signal?.aborted) return fail("PLAN_CANCELLED", "The request was cancelled. Any admitted attempt remains counted; no result was accepted.");
        const fresh = deps.load(projectId), freshContext = deps.context(projectId);
        if (!isProductionPlanRecordV3(fresh) || fresh.pending?.requestId !== requestId || !fresh.source || productionPlanContextDigestV2(fresh, input.sectionIndex, freshContext.projectDigest) !== contextDigest) return fail("PLAN_STALE", "The saved source or continuity changed while planning. No actionable review was accepted.");
        // Validate injected collaborators as well as the production transport boundary.
        const response = parseSourceBreakdownModelResponse(JSON.stringify(result.response), modelInput);
        const completed = structuredClone(fresh);
        completed.pending = null;
        completed.sectionPlans = completed.sectionPlans.filter(plan => plan.sectionIndex !== input.sectionIndex);
        completed.sectionPlans.push({ sectionIndex: input.sectionIndex, contextDigest, proposalDigest: productionPlanProposalDigest(response, contextDigest), requestId, interpretation: response, evidence: buildProductionPlanEvidence(fresh, input.sectionIndex, freshContext.projectDigest), provenance: result.provenance, review: "pending", reviewRevision: null });
        deps.commit(fresh, completed, freshContext.projectDigest);
      } catch (error) {
        // The receipt remains, including when publication acknowledgement is lost.
        // A reopened page cannot reconstruct or redispatch this model request.
        try {
          const current = deps.load(projectId);
          if (current.pending?.requestId === requestId) {
            const failed = structuredClone(current); failed.pending = null; failed.lastError = safeError(error);
            deps.commit(current, failed, deps.context(projectId).projectDigest);
          }
        } catch { /* Keep the durable pending record when the result cannot be sealed. */ }
        throw new ProductionPlanError("PLAN_REQUEST_FAILED", safeError(error));
      } finally { running.delete(projectId); }
      return read(projectId);
    },
  };
}
