import "server-only";
import { randomBytes } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import type { CreatorNativeRoot } from "../creator/creator-native-filesystem.server";
import { assertCreatorJsonHasUniqueObjectKeys } from "../creator/creator-contract.server";
import { hashJarvisChatSha256 as sha, serializeJarvisChatCanonicalJson as canonical } from "../jarvis-chat/jarvis-chat-crypto";
import type { StudioId } from "./domain";
import { resolveStudioPath } from "./workspace";
import { readProductionPlan } from "./production-plan-persistence.server";
import { ProductionPlanError, PRODUCTION_PLAN_LIMITS, validateProductionPlanRecord, isVersionedProductionPlanRecord, type ProductionPlanRecord } from "./production-plan-contract";
import { SOURCE_LAYOUT_RECORD_BYTES, SOURCE_LAYOUT_HISTORY_LIMIT, validateSourceLayoutRevision, validateSourceLayoutTransition, type SourceLayoutRevision } from "./source-layout-service.server";
import { parseSourceLayout, type SourceLayoutIdentity } from "./source-layout-contract";

const area = (id: StudioId<"project">) => [...resolveStudioPath(id, "review").split("/"), "source-layout"];
const fail = (message: string): never => { throw new ProductionPlanError("PLAN_LAYOUT_STORAGE_INVALID", message); };
const NATIVE_BYTES = 1024 * 1024;
/** Original source + exact correction records are retained. Deterministic parser
 * records are regenerated and hash-checked, not redundantly stored. Compression
 * has a hard expansion bound and stays inside the unchanged native1MiB transfer. */
function encode(record: SourceLayoutRevision): Buffer {
  const compact = { ...record, layout: { identity: record.layout.identity, binding: record.layout.binding } };
  const content = Buffer.from(canonical(compact));
  if (content.length > SOURCE_LAYOUT_RECORD_BYTES) return fail("Compact layout exceeds its expansion bound.");
  const envelope = { format: "studio-source-layout-storage-v1", codec: "deflate-raw", expandedBytes: content.length, contentSha256: sha(content), revisionSha256: sha(canonical(record)), data: deflateRawSync(content).toString("base64") };
  const bytes = Buffer.from(canonical(envelope));
  if (bytes.length > NATIVE_BYTES) return fail("Layout corrections exceed the existing native publication capacity; nothing was truncated.");
  return bytes;
}
function decode(bytes: Buffer): SourceLayoutRevision {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  assertCreatorJsonHasUniqueObjectKeys(text);
  const envelope = JSON.parse(text);
  if (!envelope || Object.keys(envelope).sort().join() !== "codec,contentSha256,data,expandedBytes,format,revisionSha256" || envelope.format !== "studio-source-layout-storage-v1" || envelope.codec !== "deflate-raw" || !Number.isSafeInteger(envelope.expandedBytes) || envelope.expandedBytes < 1 || envelope.expandedBytes > SOURCE_LAYOUT_RECORD_BYTES || !/^[a-f0-9]{64}$/u.test(envelope.contentSha256) || !/^[a-f0-9]{64}$/u.test(envelope.revisionSha256) || typeof envelope.data !== "string" || envelope.data.length > NATIVE_BYTES || canonical(envelope) !== text) return fail("Invalid bounded layout storage envelope.");
  const compressed = Buffer.from(envelope.data, "base64");
  if (compressed.toString("base64") !== envelope.data) return fail("Noncanonical layout storage encoding.");
  const content = inflateRawSync(compressed, { maxOutputLength: SOURCE_LAYOUT_RECORD_BYTES });
  if (content.length !== envelope.expandedBytes || sha(content) !== envelope.contentSha256) return fail("Layout storage expansion or content identity mismatch.");
  const innerText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(content);
  assertCreatorJsonHasUniqueObjectKeys(innerText); const compact = JSON.parse(innerText);
  if (!compact || canonical(compact) !== innerText || !compact.layout || Object.keys(compact.layout).sort().join() !== "binding,identity") return fail("Invalid compact layout document.");
  const identity = compact.layout.identity as SourceLayoutIdentity;
  const layout = parseSourceLayout({ projectId: identity.projectId, sourceVersion: identity.sourceVersion, text: compact.originalSourceText, mode: identity.mode });
  if (canonical(layout.identity) !== canonical(identity) || layout.binding !== compact.layout.binding) return fail("Parser identity changed; no old approval was reinterpreted.");
  const record = validateSourceLayoutRevision({ ...compact, layout });
  if (sha(canonical(record)) !== envelope.revisionSha256) return fail("Layout revision identity mismatch.");
  return record;
}
/** The same bounded append-only native publication used by planning documents.
 * No new project head, job database, execution queue or model ledger is created. */
export function readSourceLayoutHistory(root: CreatorNativeRoot, projectId: StudioId<"project">, verifiedPlanning = readProductionPlan(root, projectId)): SourceLayoutRevision[] {
  let names: string[];
  try { names = root.listDirectory(area(projectId)); } catch (error) { if ((error as { code?: string }).code === "not_found") return []; throw error; }
  if (names.length > SOURCE_LAYOUT_HISTORY_LIMIT || names.some(name => !/^r\d{4}\.json$/u.test(name))) return fail("Unexpected or excessive source-layout history entries.");
  names.sort(); const history: SourceLayoutRevision[] = [], keys = new Set<string>();
  for (const [index, name] of names.entries()) {
    if (name !== `r${String(index + 1).padStart(4, "0")}.json`) return fail("A source-layout revision is missing.");
    const bytes = root.readFile([...area(projectId), name], NATIVE_BYTES);
    let record: SourceLayoutRevision;
    try {
      record = decode(bytes);
    } catch { return fail("A source-layout revision is malformed. No approval was assumed."); }
    if (record.projectId !== projectId || record.planningRevision > verifiedPlanning.revision || keys.has(record.receipt.keyHash)) return fail("Layout bytes, source history or request identities do not agree.");
    validateSourceLayoutTransition(history.at(-1) ?? null, record);
    // Bind each historical layout to its actual immutable imported script, not merely
    // a matching string supplied by a client or the current source after replacement.
    const sourceBytes = root.readFile([...resolveStudioPath(projectId, "review").split("/"), "planning", `r${String(record.planningRevision).padStart(4, "0")}.json`], PRODUCTION_PLAN_LIMITS.recordBytes);
    const sourceRecord = validateProductionPlanRecord(JSON.parse(sourceBytes.toString("utf8")));
    if (!isVersionedProductionPlanRecord(sourceRecord) || sourceRecord.projectId !== projectId || sourceRecord.sourceVersion !== record.layout.identity.sourceVersion || sourceRecord.source?.sha256 !== record.layout.identity.sourceSha256 || sourceRecord.source.text !== record.originalSourceText) return fail("The layout is not bound to the exact preserved script revision.");
    keys.add(record.receipt.keyHash); history.push(record);
  }
  return history;
}
export function commitSourceLayout(root: CreatorNativeRoot, planning: ProductionPlanRecord, expected: SourceLayoutRevision[], input: SourceLayoutRevision, fence?: { path: string[]; bytes: Buffer }): void {
  const currentPlanning = readProductionPlan(root, planning.projectId);
  if (canonical(currentPlanning) !== canonical(planning)) throw new ProductionPlanError("PLAN_LAYOUT_STALE", "Planning source changed before publication; no automatic rebind occurred.");
  const current = readSourceLayoutHistory(root, planning.projectId, currentPlanning);
  if (canonical(current) !== canonical(expected)) throw new ProductionPlanError("PLAN_LAYOUT_CONFLICT", "Another layout save completed first. Read its result before a new action.");
  if (current.length >= SOURCE_LAYOUT_HISTORY_LIMIT) return fail("The source-layout history is full.");
  const next = validateSourceLayoutRevision(input);
  if (next.projectId !== planning.projectId || next.planningRevision !== planning.revision || !isVersionedProductionPlanRecord(planning) || next.layout.identity.sourceVersion !== planning.sourceVersion || next.layout.identity.sourceSha256 !== planning.source?.sha256 || next.originalSourceText !== planning.source.text) return fail("Publication requires the exact current original script.");
  validateSourceLayoutTransition(current.at(-1) ?? null, next);
  if (current.some(item => item.receipt.keyHash === next.receipt.keyHash)) return fail("An existing layout receipt cannot publish again.");
  const bytes = encode(next), directory = area(planning.projectId);
  root.ensureDirectory(directory);
  try { root.writeAtomicExclusive([...directory, `r${String(next.revision).padStart(4, "0")}.json`], `layout-${randomBytes(12).toString("hex")}.tmp`, bytes, fence?.path ?? null, fence?.bytes ?? null); }
  catch (error) {
    if (["already_exists", "compare_mismatch"].includes(String((error as { code?: string }).code))) throw new ProductionPlanError("PLAN_LAYOUT_CONFLICT", "Layout or project changed at publication. No automatic retry occurred.");
    throw error;
  }
}
export function sourceLayoutHistoryDigest(history: SourceLayoutRevision[]): string { return sha(canonical(history)); }
