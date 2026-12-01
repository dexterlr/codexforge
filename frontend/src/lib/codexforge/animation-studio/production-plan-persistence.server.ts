import "server-only";
import { randomBytes } from "node:crypto";
import type { CreatorNativeRoot } from "../creator/creator-native-filesystem.server";
import type { StudioId } from "./domain";
import { resolveStudioPath } from "./workspace";
import { hashJarvisChatSha256 as sha, serializeJarvisChatCanonicalJson as canonical } from "../jarvis-chat/jarvis-chat-crypto";
import { assertCreatorJsonHasUniqueObjectKeys } from "../creator/creator-contract.server";
import { emptyProductionPlan, ProductionPlanError, PRODUCTION_PLAN_LIMITS, validateProductionPlanRecord, isVersionedProductionPlanRecord, isProductionPlanRecordV3, buildProductionPlanEvidence, productionPlanContextDigestV2, productionPlanChoiceEntry, type ProductionPlanRecord } from "./production-plan-contract";

const area = (projectId: StudioId<"project">) => [...resolveStudioPath(projectId, "review").split("/"), "planning"];
const fail = (message: string): never => { throw new ProductionPlanError("PLAN_STORAGE_INVALID", message); };
function transition(before: ProductionPlanRecord, after: ProductionPlanRecord): void {
  if (after.projectId !== before.projectId || after.revision !== before.revision + 1 || after.receipts.length < before.receipts.length || after.receipts.length > before.receipts.length + 1 || canonical(after.receipts.slice(0, before.receipts.length)) !== canonical(before.receipts)) fail("Planning identity and request receipts cannot be removed or rewritten.");
  if (canonical(before.source) !== canonical(after.source) && (after.sectionPlans.length || after.pending !== null)) fail("Changing source clears current proposals; historical revisions remain intact.");
  if (before.revision && before.format !== after.format) fail("Planning history versions cannot be implicitly migrated.");
  if (!isVersionedProductionPlanRecord(after)) return; // Verified legacy history remains readable.
  if (!isVersionedProductionPlanRecord(before)) return fail("Legacy planning cannot acquire versioned authority.");
  const addedReceipt = after.receipts.length > before.receipts.length ? after.receipts.at(-1) : null;
  const sourceChanged = canonical(before.source) !== canonical(after.source), sourceVersionChanged = before.sourceVersion !== after.sourceVersion;
  if (sourceChanged || sourceVersionChanged) {
    if (after.sourceVersion !== before.sourceVersion + 1 || addedReceipt?.action !== "import" || after.sectionPlans.length || after.pending) fail("A new source version requires one explicit import with no carried interpretation.");
  }
  const continuityChanged = canonical([before.continuity, before.continuityOrigins]) !== canonical([after.continuity, after.continuityOrigins]);
  if (after.continuityVersion !== before.continuityVersion + (continuityChanged ? 1 : 0)) fail("Continuity versions must bind exact values and provenance.");
  if (continuityChanged) {
    const action = addedReceipt?.action;
    if (action !== "continuity" && action !== "choice") fail("Continuity changes require an explicit save or choice.");
    const retained = new Set<number>();
    for (const [index, entry] of after.continuity.entries()) {
      const origin = after.continuityOrigins[index];
      const oldIndex = before.continuity.findIndex((old, position) => !retained.has(position) && canonical(old) === canonical(entry));
      if (oldIndex >= 0) {
        retained.add(oldIndex);
        if (canonical(origin) !== canonical(before.continuityOrigins[oldIndex])) fail("Unchanged continuity retains its exact original provenance.");
        continue;
      }
      if (origin.savedRevision !== after.revision) fail("New continuity provenance must bind its actual saved revision.");
      if (origin.kind === "user-supplied") { if (action !== "continuity") fail("Only an explicit manual save creates user-supplied continuity."); }
      else {
        if (action !== "choice") fail("An approved production choice requires its explicit action.");
        const plan = before.sectionPlans.find(plan => plan.sectionIndex === origin.sectionIndex && plan.proposalDigest === origin.proposalDigest);
        if (!plan || plan.review !== "accepted" || plan.reviewRevision !== origin.approvedPlanRevision || plan.contextDigest !== productionPlanContextDigestV2(before, plan.sectionIndex, plan.evidence.projectDigest) || canonical(productionPlanChoiceEntry(plan, origin.group, origin.index)) !== canonical(entry)) fail("Saved choice must resolve to the exact accepted nonstale interpretation item and review revision.");
      }
    }
    if (action === "choice" && (after.continuity.length !== before.continuity.length + 1 || canonical(after.continuity.slice(0, -1)) !== canonical(before.continuity) || canonical(after.continuityOrigins.slice(0, -1)) !== canonical(before.continuityOrigins) || after.continuityOrigins.at(-1)?.kind !== "approved-choice")) fail("One explicit choice appends exactly one provenance-bound item.");
  }
  for (const plan of after.sectionPlans) {
    const old = before.sectionPlans.find(old => old.proposalDigest === plan.proposalDigest && old.requestId === plan.requestId);
    if (old) {
      if (canonical({ ...old, review: plan.review, reviewRevision: plan.reviewRevision }) !== canonical(plan)) fail("Saved interpretation and evidence snapshots are immutable.");
      if (old.review !== plan.review || old.reviewRevision !== plan.reviewRevision) {
        if (old.review !== "pending" || plan.review === "pending" || plan.reviewRevision !== after.revision || addedReceipt?.action !== "review") fail("One explicit review binds its actual immutable revision.");
        if (plan.review === "accepted" && plan.contextDigest !== productionPlanContextDigestV2(before, plan.sectionIndex, plan.evidence.projectDigest)) fail("A stale interpretation cannot acquire accepted review authority.");
      }
    } else {
      if (!before.pending || after.pending !== null || before.pending.requestId !== plan.requestId || before.pending.sectionIndex !== plan.sectionIndex || before.pending.contextDigest !== plan.contextDigest || plan.review !== "pending" || plan.reviewRevision !== null || canonical(plan.evidence) !== canonical(buildProductionPlanEvidence(before, plan.sectionIndex, plan.evidence.projectDigest))) fail("A new interpretation requires its exact admitted request and current application-owned evidence.");
    }
  }
  if (!sourceVersionChanged) for (const old of before.sectionPlans) {
    if (!after.sectionPlans.some(plan => plan.proposalDigest === old.proposalDigest && plan.requestId === old.requestId) && !after.sectionPlans.some(plan => plan.sectionIndex === old.sectionIndex && plan.requestId === before.pending?.requestId)) fail("Current interpretation history cannot be silently removed.");
  }
}
function decode(bytes: Buffer, projectId: StudioId<"project">, revision: number, previousHash: string | null): ProductionPlanRecord {
  let value: ProductionPlanRecord;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    assertCreatorJsonHasUniqueObjectKeys(text);
    value = validateProductionPlanRecord(JSON.parse(text));
  } catch { return fail("The bounded planning document is malformed or corrupted. No review or result was assumed."); }
  if (value.projectId !== projectId || value.revision !== revision || value.previousHash !== previousHash || canonical(value) !== bytes.toString("utf8")) fail("The planning document identity, canonical bytes or predecessor hash do not agree.");
  return value;
}
/** Full bounded document-history verification, not a project/job/media audit. */
export function readProductionPlan(root: CreatorNativeRoot, projectId: StudioId<"project">): ProductionPlanRecord {
  let current: ProductionPlanRecord = emptyProductionPlan(projectId); let names: string[];
  try { names = root.listDirectory(area(projectId)); } catch (error) { if ((error as { code?: string }).code === "not_found") return current; throw error; }
  if (names.length > PRODUCTION_PLAN_LIMITS.revisions || names.some(name => !/^r\d{4}\.json$/u.test(name))) return fail("The planning history contains unexpected entries or exceeds its revision bound.");
  names.sort(); let previousHash: string | null = null;
  for (let i = 0; i < names.length; i++) {
    if (names[i] !== `r${String(i + 1).padStart(4, "0")}.json`) return fail("The planning history has a missing revision.");
    const bytes = root.readFile([...area(projectId), names[i]], PRODUCTION_PLAN_LIMITS.recordBytes);
    const next = decode(bytes, projectId, i + 1, previousHash); transition(current, next); current = next; previousHash = sha(bytes);
  }
  return current;
}
/** One exclusive next-revision write is the document CAS. The optional native
 * external fence additionally binds publication to exact project-manifest bytes. */
export function commitProductionPlan(root: CreatorNativeRoot, expected: ProductionPlanRecord, next: ProductionPlanRecord, fence?: { path: string[]; bytes: Buffer }): ProductionPlanRecord {
  validateProductionPlanRecord(expected);
  if (!isProductionPlanRecordV3(expected) || !isProductionPlanRecordV3(next)) throw new ProductionPlanError("PLAN_LEGACY_READ_ONLY", "Legacy planning documents are immutable and were not migrated.");
  if (expected.revision >= PRODUCTION_PLAN_LIMITS.revisions) throw new ProductionPlanError("PLAN_CAPACITY", "The bounded planning history is full. Existing versions are retained.");
  const current = readProductionPlan(root, expected.projectId);
  if (canonical(current) !== canonical(expected)) throw new ProductionPlanError("PLAN_REVISION_CONFLICT", "Another request changed the planning document. Refresh; no automatic retry occurred.");
  const value = validateProductionPlanRecord({ ...next, format: expected.format, projectId: expected.projectId, revision: expected.revision + 1, previousHash: expected.revision ? sha(Buffer.from(canonical(expected))) : null });
  transition(expected, value);
  const bytes = Buffer.from(canonical(value));
  decode(bytes, value.projectId, value.revision, value.previousHash);
  const directory = area(value.projectId); root.ensureDirectory(directory);
  try { root.writeAtomicExclusive([...directory, `r${String(value.revision).padStart(4, "0")}.json`], `plan-${randomBytes(12).toString("hex")}.tmp`, bytes, fence?.path ?? null, fence?.bytes ?? null); }
  catch (error) {
    if (["already_exists", "compare_mismatch"].includes(String((error as { code?: string }).code))) throw new ProductionPlanError("PLAN_REVISION_CONFLICT", "The document or project changed during publication. Nothing was retried.");
    throw error;
  }
  return structuredClone(value);
}
