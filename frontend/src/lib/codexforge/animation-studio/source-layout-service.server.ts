import "server-only";
import type { StudioId } from "./domain";
import { assertStudioId } from "./workspace";
import { ProductionPlanError, isVersionedProductionPlanRecord, type ProductionPlanRecord } from "./production-plan-contract";
import { hashJarvisChatCanonicalJson as digest, hashJarvisChatSha256 as sha, serializeJarvisChatCanonicalJson as canonical } from "../jarvis-chat/jarvis-chat-crypto";
import { parseSourceLayout, validateSourceLayout, applySourceLayoutOverlay, validateSourceLayoutOverlay, sourceLayoutIsStale, type SourceLayoutDocument, type SourceLayoutOverlay, type SourceLayoutAssignment, type SourceLayoutMode } from "./source-layout-contract";

export const SOURCE_LAYOUT_HISTORY_LIMIT = 128;
export const SOURCE_LAYOUT_RECORD_BYTES = 8 * 1024 * 1024;
type Common = { projectId: StudioId<"project">; expectedRevision: number; sourceVersion: number; sourceSha256: string; requestedAt: string };
export type SourceLayoutAction = Common & ({ action: "interpret"; mode: SourceLayoutMode } | { action: "save"; assignments: SourceLayoutAssignment[]; reviewStatus: "draft" | "reviewed" });
export type SourceLayoutRevision = {
  format: "studio-source-layout-revision-v1"; projectId: StudioId<"project">; revision: number; previousHash: string | null;
  planningRevision: number; originalSourceText: string; layout: SourceLayoutDocument; overlay: SourceLayoutOverlay;
  receipt: { keyHash: string; requestDigest: string; action: SourceLayoutAction["action"] };
};
export type SourceLayoutView = {
  format: "studio-source-layout-view-v1";
  source: { text: string; sha256: string; sourceVersion: number } | null;
  revision: number; historyCount: number;
  current: { layout: SourceLayoutDocument; overlay: SourceLayoutOverlay; originalSourceText: string } | null;
  stale: boolean;
};
const fail = (message: string, code = "PLAN_LAYOUT_INVALID"): never => { throw new ProductionPlanError(code, message); };
const hash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
function exact(value: unknown, keys: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Object.getOwnPropertySymbols(value).length) return fail("Use the exact bounded layout fields.");
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Object.keys(descriptors).sort().join() !== keys.split(",").sort().join() || Object.values(descriptors).some(item => !("value" in item) || !item.enumerable)) return fail("Unknown, missing or non-data layout fields.");
  return value as Record<string, unknown>;
}
function revision(value: unknown, allowZero = false): value is number { return typeof value === "number" && Number.isSafeInteger(value) && !Object.is(value, -0) && value >= (allowZero ? 0 : 1) && value <= SOURCE_LAYOUT_HISTORY_LIMIT; }
function timestamp(value: unknown): value is string { return typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value; }
export function validateSourceLayoutAction(input: unknown): SourceLayoutAction {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail("Choose an explicit source-layout action.");
  const action = Object.getOwnPropertyDescriptor(input, "action")?.value;
  if (action !== "interpret" && action !== "save") return fail("Layout review grants no model or execution authority.");
  const value = exact(input, "action,projectId,expectedRevision,sourceVersion,sourceSha256,requestedAt," + (action === "interpret" ? "mode" : "assignments,reviewStatus"));
  try { assertStudioId(value.projectId, "project"); } catch { return fail("Choose an existing project."); }
  if (!revision(value.expectedRevision, true) || !revision(value.sourceVersion) || !hash(value.sourceSha256) || !timestamp(value.requestedAt)) return fail("An exact source version, hash and request time are required.");
  if (action === "interpret" ? value.mode !== "text" && value.mode !== "fountain" : !Array.isArray(value.assignments) || value.assignments.length > 16384 || value.reviewStatus !== "draft" && value.reviewStatus !== "reviewed") return fail("Use the supported layout mode or complete correction overlay.");
  // Detailed record/relationship validation happens against the saved base before hashing.
  return value as unknown as SourceLayoutAction;
}
export function validateSourceLayoutRevision(value: unknown): SourceLayoutRevision {
  const item = exact(value, "format,projectId,revision,previousHash,planningRevision,originalSourceText,layout,overlay,receipt");
  try { assertStudioId(item.projectId, "project"); } catch { return fail("Invalid layout project identity."); }
  if (item.format !== "studio-source-layout-revision-v1" || !revision(item.revision) || !revision(item.planningRevision) || item.previousHash !== null && !hash(item.previousHash) || typeof item.originalSourceText !== "string") return fail("Invalid layout history envelope.");
  const layout = validateSourceLayout(item.layout, item.originalSourceText);
  const overlay = validateSourceLayoutOverlay(item.overlay, layout, item.originalSourceText);
  if (layout.identity.projectId !== item.projectId || overlay.version !== item.revision) return fail("Layout identity and review version differ.");
  const receipt = exact(item.receipt, "keyHash,requestDigest,action");
  if (!hash(receipt.keyHash) || !hash(receipt.requestDigest) || receipt.action !== "interpret" && receipt.action !== "save") return fail("Invalid layout request receipt.");
  const result = { ...item, layout, overlay, receipt } as SourceLayoutRevision;
  if (Buffer.byteLength(canonical(result)) > SOURCE_LAYOUT_RECORD_BYTES) return fail("The bounded layout record is full; nothing was truncated.");
  return result;
}
export function validateSourceLayoutTransition(before: SourceLayoutRevision | null, next: SourceLayoutRevision): void {
  if (next.revision !== (before?.revision ?? 0) + 1 || next.previousHash !== (before ? sha(canonical(before)) : null) || before && before.projectId !== next.projectId) return fail("Layout history identity or predecessor mismatch.");
  if (next.receipt.action === "interpret") {
    if (next.overlay.provenance.kind !== "parser-interpretation" || next.overlay.reviewStatus !== "draft") return fail("A fresh format interpretation must remain unreviewed.");
  } else if (!before || canonical(before.layout) !== canonical(next.layout) || before.originalSourceText !== next.originalSourceText || next.overlay.provenance.kind !== "user-correction") return fail("Corrections must retain the exact source-bound parser interpretation.");
}
export function sourceLayoutView(planning: ProductionPlanRecord, history: SourceLayoutRevision[]): SourceLayoutView {
  const source = isVersionedProductionPlanRecord(planning) && planning.source ? { text: planning.source.text, sha256: planning.source.sha256, sourceVersion: planning.sourceVersion } : null;
  const saved = history.at(-1) ?? null;
  const stale = !!saved && (!source || sourceLayoutIsStale(saved.layout, { projectId: planning.projectId, sourceVersion: source.sourceVersion, sourceSha256: source.sha256 }));
  return { format: "studio-source-layout-view-v1", source, revision: saved?.revision ?? 0, historyCount: history.length, current: saved ? { layout: saved.layout, overlay: saved.overlay, originalSourceText: saved.originalSourceText } : null, stale };
}
/** Pure document actions; no transport, allowance, job, native tool or timeline capability. */
export function createSourceLayoutService(deps: {
  load: (projectId: StudioId<"project">) => { planning: ProductionPlanRecord; history: SourceLayoutRevision[] };
  commit: (planning: ProductionPlanRecord, expected: SourceLayoutRevision[], next: SourceLayoutRevision) => void;
}) {
  return {
    read(projectId: StudioId<"project">) { const { planning, history } = deps.load(projectId); return sourceLayoutView(planning, history); },
    execute(raw: unknown, key: string, signal?: AbortSignal): SourceLayoutView {
      const input = validateSourceLayoutAction(raw);
      if (!/^[a-zA-Z0-9_-]{8,128}$/u.test(key)) return fail("Use one retained identity for this explicit layout request.");
      if (signal?.aborted) return fail("Layout request cancelled before publication.", "PLAN_LAYOUT_CANCELLED");
      const { planning, history } = deps.load(input.projectId), current = history.at(-1) ?? null;
      // Validate saved-source associations before any generated/action object is hashed.
      if (!isVersionedProductionPlanRecord(planning) || !planning.source) return fail("Save a versioned script before creating its layout.");
      const keyHash = digest(key);
      // Replays only observe a committed receipt. An old exact action cannot create another version.
      const replay = history.find(item => item.receipt.keyHash === keyHash);
      if (replay) {
        if (input.action === "save") applySourceLayoutOverlay(replay.layout, input.assignments, { kind: "user-correction", requestedAt: input.requestedAt, reviewedAt: input.reviewStatus === "reviewed" ? input.requestedAt : null }, replay.revision, input.reviewStatus);
        if (replay.receipt.requestDigest !== digest(input)) return fail("This request identity belongs to different layout inputs.", "PLAN_LAYOUT_REQUEST_CONFLICT");
        return sourceLayoutView(planning, history);
      }
      if ((current?.revision ?? 0) !== input.expectedRevision) return fail("Layout changed; reopen saved state before a new explicit action.", "PLAN_LAYOUT_CONFLICT");
      if (planning.pending) return fail("An existing planning request is unresolved; no concurrent layout action was saved.", "PLAN_LAYOUT_BUSY");
      if (planning.sourceVersion !== input.sourceVersion || planning.source.sha256 !== input.sourceSha256) return fail("The original source changed. Old layout approval cannot transfer.", "PLAN_LAYOUT_STALE");
      if (history.length >= SOURCE_LAYOUT_HISTORY_LIMIT) return fail("Layout history is full; previous versions are retained.");
      const nextRevision = history.length + 1;
      let layout: SourceLayoutDocument, overlay: SourceLayoutOverlay;
      if (input.action === "interpret") {
        layout = parseSourceLayout({ projectId: input.projectId, sourceVersion: input.sourceVersion, text: planning.source.text, mode: input.mode });
        const assignments = layout.records.map(({ id, type, groupId, speakerId, dialogueId }) => ({ id, type, groupId, speakerId, dialogueId }));
        overlay = applySourceLayoutOverlay(layout, assignments, { kind: "parser-interpretation", requestedAt: input.requestedAt, reviewedAt: null }, nextRevision, "draft");
      } else {
        if (!current || sourceLayoutIsStale(current.layout, { projectId: input.projectId, sourceVersion: input.sourceVersion, sourceSha256: input.sourceSha256 })) return fail("Create a layout for the current source first.", "PLAN_LAYOUT_STALE");
        layout = current.layout;
        overlay = applySourceLayoutOverlay(layout, input.assignments, { kind: "user-correction", requestedAt: input.requestedAt, reviewedAt: input.reviewStatus === "reviewed" ? input.requestedAt : null }, nextRevision, input.reviewStatus);
      }
      const next = validateSourceLayoutRevision({ format: "studio-source-layout-revision-v1", projectId: input.projectId, revision: nextRevision, previousHash: current ? sha(canonical(current)) : null, planningRevision: planning.revision, originalSourceText: planning.source.text, layout, overlay, receipt: { keyHash, requestDigest: digest(input), action: input.action } });
      validateSourceLayoutTransition(current, next);
      deps.commit(planning, history, next);
      return this.read(input.projectId);
    },
  };
}
