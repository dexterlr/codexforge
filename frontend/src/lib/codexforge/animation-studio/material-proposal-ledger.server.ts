import "server-only";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { loadCreatorNativeFilesystem, type CreatorNativeRoot } from "../creator/creator-native-filesystem.server";
import * as policy from "../../../../scripts/animation-studio-local-ai.cjs";

export type LegacyMaterialProposalLocalConfiguration = Readonly<{
  enabled: true; origin: "http://127.0.0.1:11434"; model: "gpt-oss:20b"; modelDigest: string;
  requestBudgetRoot: string; maximumRequests: number; policyId?: string; policyBindingPath?: string;
}>;
export type ScenePlanLocalConfiguration = Readonly<{
  enabled: true; origin: "http://127.0.0.1:11434"; model: "llama3.1:latest"; modelDigest: string;
  profile: "studio-scene-plan-llama31-v1"; sceneSchemaSha256: string;
  requestBudgetRoot: string; maximumRequests: 12; policyId: string; policyBindingPath: string;
}>;
export type SceneTreatmentLocalConfiguration = Readonly<{
  enabled: true; origin: string; model: "qwen3.5:35b-a3b-q4_K_M"; modelDigest: string;
  profile: "studio-baseline-treatment-qwen35b-v1"; treatmentSchemaSha256: string;
  requestBudgetRoot: string; maximumRequests: 2; policyId: string; policyBindingPath: string;
}>;
export type MaterialProposalLocalConfiguration = LegacyMaterialProposalLocalConfiguration | ScenePlanLocalConfiguration | SceneTreatmentLocalConfiguration;
export type MaterialProposalPolicyStatus = Readonly<{
  state: "unconfigured" | "ready" | "busy" | "exhausted" | "recovery-required" | "unavailable";
  maximum: number | null; used: number | null; remaining: number | null; reason: string | null;
}>;
export class MaterialProposalPolicyError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "MaterialProposalPolicyError"; }
}
function fail(code: string, message: string): never { throw new MaterialProposalPolicyError(code, message); }
const unavailable = (): never => fail("local_ai_ledger_unavailable", "The local planning ledger is unavailable or inconsistent. No allowance was reset; new requests are blocked.");
const hash = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const HASH = /^[a-f0-9]{64}$/u, IDENTITY = /^windows-filetime:[1-9][0-9]{0,19}$/u;
const OWNER = ["request-owner.json"], MAX_BYTES = 16384;
type Owner = { format: "studio-material-ai-owner-v1"; policyId: string; requestId: string; requestDigest: string; sequence: number; pid: number; identity: string; nonce: string; at: string };
type Claim = { sequence: number; requestId?: string; requestDigest?: string; nonce?: string; policyId?: string; format?: string; model: string; modelDigest: string; endpoint: string; at?: string };
type Outcome = { format: "studio-material-ai-outcome-v1"; policyId: string; requestId: string; requestDigest: string; sequence: number; nonce: string; safe: boolean; outcome: string; at: string };
type Snapshot = { claims: Claim[]; owner: Owner | null; ownerBytes: Buffer | null; dispatch: boolean; outcome: Outcome | null; legacyLock: boolean };
type Handles = { root: CreatorNativeRoot; write: () => CreatorNativeRoot; close: () => void };
export type MaterialProposalRequestLease = Readonly<{ requestId: string; sequence: number }>;
const leases = new WeakMap<MaterialProposalRequestLease, { config: MaterialProposalLocalConfiguration; owner: Owner; bytes: Buffer }>();

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  const encoded = JSON.stringify(value); if (typeof encoded !== "string") unavailable(); return encoded;
}
const bytes = (value: unknown) => Buffer.from(`${canonical(value)}\n`, "utf8");
const temporary = () => `material-policy-${randomBytes(12).toString("hex")}.tmp`;
const name = (sequence: number, kind: "proposal" | "dispatch" | "outcome") => [`${String(sequence).padStart(3, "0")}-${kind}.json`];
function exact(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join() !== [...keys].sort().join()) unavailable();
}
function safeTime(value: unknown): boolean { return typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value) && Number.isFinite(Date.parse(value)); }
function policyId(config: MaterialProposalLocalConfiguration): string {
  return config.policyId ?? hash(bytes({ format: "studio-material-ai-legacy-policy-v1", root: config.requestBudgetRoot.toLowerCase(), maximum: 12, model: config.model, digest: config.modelDigest }));
}
/** Open only existing directories and keep their read-only handle guards alive during mutation. */
function handles(directory: string): Handles {
  const binding = loadCreatorNativeFilesystem(), volume = path.parse(directory).root;
  const parts = path.relative(volume, directory).split(path.sep);
  if (!/^C:\\$/iu.test(volume) || parts.length < 3 || parts.some(part => !part || part === "." || part === "..")) unavailable();
  // Native roots require a non-volume trusted base and at least two child
  // segments. The native opener verifies every ancestor without reparse points.
  const base = path.dirname(path.dirname(directory));
  const segments = [path.basename(path.dirname(directory)), path.basename(directory)];
  const root = new binding.Root(base, segments, "existing");
  let mutable: CreatorNativeRoot | null = null;
  return { root, write: () => mutable ??= new binding.Root(base, segments, "persistent"), close: () => { mutable?.close(); root.close(); } };
}
function optional(root: CreatorNativeRoot, target: string[], maximum = MAX_BYTES): Buffer | null {
  try { return root.readFile(target, maximum); } catch (error) { if ((error as { code?: string }).code === "not_found") return null; throw error; }
}
function parsed(data: Buffer): unknown { try { return JSON.parse(data.toString("utf8")); } catch { return unavailable(); } }
function ownedBytes(root: CreatorNativeRoot, expected: Buffer): void { if (!root.readFile(OWNER, MAX_BYTES).equals(expected)) fail("local_ai_ownership_changed", "Planning ownership changed. It was retained for recovery; nothing was dispatched again."); }
function bound(config: MaterialProposalLocalConfiguration, root: CreatorNativeRoot): void {
  policy.validateConfiguration(config);
  if (!config.policyId) { if (optional(root, ["policy.json"])) unavailable(); return; }
  const expected = bytes(policy.policyBindingRecord(config));
  if (!root.readFile(["policy.json"], 4096).equals(expected)) unavailable();
  const anchor = handles(path.dirname(config.policyBindingPath!));
  try { if (!anchor.root.readFile([path.basename(config.policyBindingPath!)], 4096).equals(expected)) unavailable(); }
  finally { anchor.close(); }
}
function readOwner(data: Buffer, config: MaterialProposalLocalConfiguration): Owner {
  const value = parsed(data);
  exact(value, ["format", "policyId", "requestId", "requestDigest", "sequence", "pid", "identity", "nonce", "at"]);
  if (value.format !== "studio-material-ai-owner-v1" || value.policyId !== policyId(config) || !HASH.test(String(value.requestId)) || !HASH.test(String(value.requestDigest)) || !Number.isSafeInteger(value.sequence) || Number(value.sequence) < 0 || Number(value.sequence) > config.maximumRequests || !Number.isSafeInteger(value.pid) || Number(value.pid) < 1 || Number(value.pid) > 0xffffffff || !IDENTITY.test(String(value.identity)) || !HASH.test(String(value.nonce)) || !safeTime(value.at) || !bytes(value).equals(data)) unavailable();
  return value as unknown as Owner;
}
function sameRequest(value: Record<string, unknown>, owner: Owner): void {
  for (const key of ["policyId", "requestId", "requestDigest", "sequence", "nonce"] as const) if (value[key] !== owner[key]) unavailable();
}
function snapshot(config: MaterialProposalLocalConfiguration, root: CreatorNativeRoot): Snapshot {
  bound(config, root);
  const names = root.listDirectory([]);
  if (names.length > 64 || names.some(item => !/^(?:policy\.json|request-owner\.json|\.request-budget\.lock|\d{3}-(?:prerequisite|proposal|dispatch|outcome)\.json)$/u.test(item))) unavailable();
  const claims: Claim[] = [];
  const claimNames = names.filter(item => /^\d{3}-(?:prerequisite|proposal)\.json$/u.test(item)).sort();
  for (const filename of claimNames) {
    const raw = root.readFile([filename], 4096), value = parsed(raw) as Claim;
    const sequence = Number(filename.slice(0, 3));
    if (!value || typeof value !== "object" || Array.isArray(value) || sequence !== claims.length + 1 || value.sequence !== sequence || sequence > config.maximumRequests || value.model !== config.model || value.modelDigest !== config.modelDigest || value.endpoint !== `${config.origin}/api/chat`) unavailable();
    if (value.format === "studio-material-ai-claim-v2") {
      exact(value, ["format", "sequence", "policyId", "requestId", "requestDigest", "nonce", "model", "modelDigest", "endpoint", "at"]);
      if (value.policyId !== policyId(config) || !HASH.test(value.requestId ?? "") || !HASH.test(value.requestDigest ?? "") || !HASH.test(value.nonce ?? "") || !safeTime(value.at) || !bytes(value).equals(raw)) unavailable();
    } else if (config.policyId) unavailable(); // Never adopt legacy proof claims into a personal allowance.
    claims.push(value);
  }
  const ownerBytes = optional(root, OWNER), owner = ownerBytes ? readOwner(ownerBytes, config) : null;
  let dispatch = false, outcome: Outcome | null = null;
  for (const filename of names.filter(item => /^\d{3}-(?:dispatch|outcome)\.json$/u.test(item))) {
    const sequence = Number(filename.slice(0, 3)), claim = claims[sequence - 1];
    if (!claim || claim.format !== "studio-material-ai-claim-v2") unavailable();
    const data = root.readFile([filename], 4096), value = parsed(data) as Record<string, unknown>;
    if (!value || typeof value !== "object" || Array.isArray(value) || !bytes(value).equals(data)) unavailable();
    for (const key of ["policyId", "requestId", "requestDigest", "sequence", "nonce"] as const) if (value[key] !== claim[key]) unavailable();
    if (!safeTime(value.at)) unavailable();
    if (filename.endsWith("-dispatch.json")) {
      exact(value, ["format", "policyId", "requestId", "requestDigest", "sequence", "nonce", "at"]);
      if (value.format !== "studio-material-ai-dispatch-v1") unavailable();
      if (owner?.sequence === sequence) dispatch = true;
    } else {
      exact(value, ["format", "policyId", "requestId", "requestDigest", "sequence", "nonce", "safe", "outcome", "at"]);
      if (value.format !== "studio-material-ai-outcome-v1" || typeof value.safe !== "boolean" || !["completed", "failed", "cancelled-before-dispatch", "interrupted-before-dispatch", "cancelled", "timeout", "transport-unresolved"].includes(String(value.outcome))) unavailable();
      const safeOutcome = ["completed", "failed", "cancelled-before-dispatch", "interrupted-before-dispatch"].includes(String(value.outcome));
      if (value.safe !== safeOutcome) unavailable();
      const dispatched = names.includes(name(sequence, "dispatch")[0]);
      if (safeOutcome && (["completed", "failed"].includes(String(value.outcome)) !== dispatched)) unavailable();
      if (owner?.sequence === sequence) outcome = value as unknown as Outcome;
    }
  }
  if (owner) {
    const claim = claims[owner.sequence - 1];
    if (owner.sequence !== 0 && owner.sequence !== claims.length && owner.sequence !== claims.length + 1) unavailable();
    if (claim) sameRequest(claim as unknown as Record<string, unknown>, owner);
  }
  for (const claim of claims) if (claim.format === "studio-material-ai-claim-v2" && claim.sequence !== owner?.sequence) {
    const terminal = optional(root, name(claim.sequence, "outcome"));
    if (!terminal || (parsed(terminal) as Outcome).safe !== true) fail("local_ai_recovery_required", "An admitted planning request lacks a safe terminal outcome. Its attempt remains consumed; recovery is required.");
  }
  return { claims, owner, ownerBytes, dispatch, outcome, legacyLock: names.includes(".request-budget.lock") };
}
function ownerAlive(owner: Owner): boolean {
  try { return loadCreatorNativeFilesystem().getProcessIdentity(owner.pid) === owner.identity; }
  catch (error) { if ((error as { code?: string }).code === "not_found") return false; return unavailable(); }
}
function status(config: MaterialProposalLocalConfiguration, value: Snapshot): MaterialProposalPolicyStatus {
  const common = { maximum: config.maximumRequests, used: value.claims.length, remaining: config.maximumRequests - value.claims.length };
  if (value.legacyLock || value.owner && (value.outcome || !ownerAlive(value.owner))) return { ...common, state: "recovery-required", reason: "An interrupted or unresolved planning request requires safe recovery. Its admitted attempt remains used; no retry or reset occurs." };
  if (value.owner) return { ...common, state: "busy", reason: "One local planning request already owns this policy. Wait for its durable outcome; no request was queued." };
  if (!common.remaining) return { ...common, state: "exhausted", reason: `All ${common.maximum} local planning attempts are used. No automatic renewal. Manual editing and rendering remain available.` };
  return { ...common, state: "ready", reason: null };
}
export function readMaterialProposalPolicyStatus(config?: MaterialProposalLocalConfiguration): MaterialProposalPolicyStatus {
  if (!config) return { state: "unconfigured", maximum: null, used: null, remaining: null, reason: "Local AI planning has not been configured. Manual editing is unchanged." };
  let opened: Handles | null = null;
  try { policy.validateConfiguration(config); opened = handles(config.requestBudgetRoot); return status(config, snapshot(config, opened.root)); }
  catch (error) { return { state: error instanceof MaterialProposalPolicyError && error.code === "local_ai_recovery_required" ? "recovery-required" : "unavailable", maximum: Number.isSafeInteger(config.maximumRequests) && config.maximumRequests >= 1 && config.maximumRequests <= 20 ? config.maximumRequests : null, used: null, remaining: null, reason: error instanceof MaterialProposalPolicyError ? error.message : "The planning ledger or its binding could not be verified. Nothing was initialized or reset." }; }
  finally { opened?.close(); }
}
/** Explicit provisioning only. Neither status, launch nor admission calls this function. */
export function initializeMaterialProposalPolicy(config: MaterialProposalLocalConfiguration): MaterialProposalPolicyStatus {
  policy.validateConfiguration(config);
  if (!config.policyId || !config.policyBindingPath) fail("local_ai_policy_binding_required", "Provisioning requires a separate durable personal policy identity.");
  const root = handles(config.requestBudgetRoot); let anchor: Handles | null = null;
  try {
    anchor = handles(path.dirname(config.policyBindingPath));
    const expected = bytes(policy.policyBindingRecord(config)), anchorPath = [path.basename(config.policyBindingPath)];
    const previous = optional(root.root, ["policy.json"], 4096), previousAnchor = optional(anchor.root, anchorPath, 4096);
    if (previous && !previous.equals(expected) || previousAnchor && !previousAnchor.equals(expected)) unavailable();
    // Provisioning writes the ledger policy before the anchor. Anchor-only is
    // therefore loss/inconsistency, never a resumable initial provisioning state.
    // Recreating it could silently resurrect an already-consumed allowance.
    if (previousAnchor && !previous) unavailable();
    if (!previous || !previousAnchor) {
      if (root.root.listDirectory([]).some(item => item !== "policy.json")) unavailable();
      if (!previous) root.write().writeAtomicExclusive(["policy.json"], temporary(), expected);
      if (!previousAnchor) anchor.write().writeAtomicExclusive(anchorPath, temporary(), expected);
    }
    return status(config, snapshot(config, root.root));
  } finally { anchor?.close(); root.close(); }
}
export function admitMaterialProposalRequest(config: MaterialProposalLocalConfiguration, requestId: string, requestDigest: string): MaterialProposalRequestLease {
  if (!HASH.test(requestId) || !HASH.test(requestDigest)) fail("invalid_request_reference", "A server-owned request identity and digest are required.");
  const opened = handles(config.requestBudgetRoot);
  try {
    const initial = snapshot(config, opened.root);
    const replay = initial.claims.find(item => item.requestId === requestId);
    if (replay) fail("local_ai_request_replay", "This local request was already claimed. It will not run again or consume another attempt.");
    const admission = status(config, initial);
    if (admission.state !== "ready") fail(admission.state === "exhausted" ? "local_ai_budget_exhausted" : admission.state === "busy" ? "local_ai_busy" : "local_ai_recovery_required", admission.reason!);
    const identity = loadCreatorNativeFilesystem().getProcessIdentity(process.pid);
    if (!IDENTITY.test(identity)) unavailable();
    const owner: Owner = { format: "studio-material-ai-owner-v1", policyId: policyId(config), requestId, requestDigest, sequence: 0, pid: process.pid, identity, nonce: randomBytes(32).toString("hex"), at: new Date().toISOString() };
    let ownerBytes = bytes(owner); const write = opened.write();
    try { write.writeAtomicExclusive(OWNER, temporary(), ownerBytes); }
    catch (error) { if ((error as { code?: string }).code === "already_exists") fail("local_ai_busy", "Another planning request owns this policy. Nothing was queued or consumed."); throw error; }
    // Allocate only under ownership. The initial read can be stale across processes.
    const current = snapshot(config, opened.root);
    if (current.claims.some(item => item.requestId === requestId) || current.claims.length >= config.maximumRequests) {
      write.compareDeleteExact(OWNER, ownerBytes);
      fail(current.claims.length >= config.maximumRequests ? "local_ai_budget_exhausted" : "local_ai_request_replay", "No attempt was admitted: the allowance is exhausted or this exact request was already claimed.");
    }
    owner.sequence = current.claims.length + 1;
    const admittedOwner = bytes(owner);
    write.writeAtomicReplace(OWNER, temporary(), admittedOwner, ownerBytes, null, null);
    ownerBytes = admittedOwner;
    const claim = { format: "studio-material-ai-claim-v2", sequence: owner.sequence, policyId: owner.policyId, requestId, requestDigest, nonce: owner.nonce, model: config.model, modelDigest: config.modelDigest, endpoint: `${config.origin}/api/chat`, at: owner.at };
    write.writeAtomicExclusive(name(owner.sequence, "proposal"), temporary(), bytes(claim), OWNER, ownerBytes);
    const lease = Object.freeze({ requestId, sequence: owner.sequence });
    leases.set(lease, { config: Object.freeze({ ...config }), owner, bytes: ownerBytes });
    return lease;
  } finally { opened.close(); }
}
function withLease<T>(lease: MaterialProposalRequestLease, action: (opened: Handles, owner: Owner, ownerBytes: Buffer, value: Snapshot) => T): T {
  const retained = leases.get(lease);
  if (!retained || retained.owner.pid !== process.pid || loadCreatorNativeFilesystem().getProcessIdentity(process.pid) !== retained.owner.identity) fail("local_ai_ownership_changed", "The exact local planning owner is unavailable. Recovery is required.");
  const opened = handles(retained.config.requestBudgetRoot);
  try { ownedBytes(opened.root, retained.bytes); const value = snapshot(retained.config, opened.root); return action(opened, retained.owner, retained.bytes, value); }
  finally { opened.close(); }
}
export function markMaterialProposalDispatch(lease: MaterialProposalRequestLease): void {
  withLease(lease, (opened, owner, ownerBytes, value) => {
    if (value.dispatch || value.outcome) fail("local_ai_request_replay", "This inference dispatch is already recorded; it cannot run again.");
    const { policyId, requestId, requestDigest, sequence, nonce } = owner;
    opened.write().writeAtomicExclusive(name(sequence, "dispatch"), temporary(), bytes({ format: "studio-material-ai-dispatch-v1", policyId, requestId, requestDigest, sequence, nonce, at: new Date().toISOString() }), OWNER, ownerBytes);
  });
}
function publishOutcome(opened: Handles, owner: Owner, ownerBytes: Buffer, safe: boolean, outcome: string): void {
  const { policyId, requestId, requestDigest, sequence, nonce } = owner;
  opened.write().writeAtomicExclusive(name(sequence, "outcome"), temporary(), bytes({ format: "studio-material-ai-outcome-v1", policyId, requestId, requestDigest, sequence, nonce, safe, outcome, at: new Date().toISOString() }), OWNER, ownerBytes);
}
/** Persist before release; split also permits recovery after terminal-write/process-exit. */
export function recordMaterialProposalTerminal(lease: MaterialProposalRequestLease, outcome: "completed" | "failed" | "cancelled-before-dispatch"): void {
  withLease(lease, (opened, owner, ownerBytes, value) => {
    if (value.outcome || (outcome === "cancelled-before-dispatch" ? value.dispatch : !value.dispatch)) unavailable();
    publishOutcome(opened, owner, ownerBytes, true, outcome);
  });
}
/** Call only after validated selected-model completion, or before any dispatch-intent publication. */
export function completeMaterialProposalRequest(lease: MaterialProposalRequestLease, outcome: "completed" | "failed" | "cancelled-before-dispatch"): void {
  recordMaterialProposalTerminal(lease, outcome);
  withLease(lease, (opened, owner, ownerBytes, value) => {
    if (value.outcome?.safe !== true) unavailable();
    sameRequest(value.outcome as unknown as Record<string, unknown>, owner);
    opened.write().compareDeleteExact(OWNER, ownerBytes);
    leases.delete(lease);
  });
}
export function retainMaterialProposalUnresolved(lease: MaterialProposalRequestLease, outcome: "cancelled" | "timeout" | "transport-unresolved"): void {
  withLease(lease, (opened, owner, ownerBytes, value) => {
    if (value.outcome) unavailable();
    publishOutcome(opened, owner, ownerBytes, false, outcome);
    // Never release on socket destruction: the remote model may still be working.
    leases.delete(lease);
  });
}
/** Explicit bounded reconciliation; neither startup nor status invokes it. */
export function recoverMaterialProposalPolicy(config: MaterialProposalLocalConfiguration): MaterialProposalPolicyStatus {
  const opened = handles(config.requestBudgetRoot);
  try {
    const value = snapshot(config, opened.root);
    if (value.legacyLock) fail("local_ai_recovery_required", "A legacy unresolved lock has no sufficient ownership evidence. It was not removed.");
    if (!value.owner || !value.ownerBytes) return status(config, value);
    if (ownerAlive(value.owner)) fail("local_ai_busy", "The exact recorded process still owns this request. No cross-process recovery is permitted.");
    if (value.dispatch && value.outcome?.safe !== true) fail("local_ai_recovery_required", "The requesting process stopped, but model completion is unknown. The request remains consumed and blocking; it was not retried or released.");
    if (!value.outcome && value.owner.sequence > 0 && value.claims.length >= value.owner.sequence) publishOutcome(opened, value.owner, value.ownerBytes, true, "interrupted-before-dispatch");
    if (value.outcome && !value.outcome.safe) fail("local_ai_recovery_required", "The unresolved request cannot be safely released.");
    opened.write().compareDeleteExact(OWNER, value.ownerBytes);
    return status(config, snapshot(config, opened.root));
  } finally { opened.close(); }
}
