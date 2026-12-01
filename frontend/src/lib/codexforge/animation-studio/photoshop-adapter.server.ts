import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { getExactWindowsProcessIdentity } from "../creator/creator-native-filesystem.server";
import { hashJarvisChatCanonicalJson as digest } from "../jarvis-chat/jarvis-chat-crypto";
import { checkPhotoshopWorkCapacity, readPhotoshopFile, type PhotoshopConfiguration } from "./photoshop-config.server";
import { PHOTOSHOP_LIMITS, photoshopExact, photoshopHash, photoshopInteger, photoshopObject, validatePhotoshopInspection, validatePhotoshopTextProposal, validatePhotoshopVerification, type PhotoshopExecution, type PhotoshopTextProposal } from "./photoshop-contract";
import { assertPhotoshopInspectionIdentity, assertPhotoshopOnlyTextChanged, assertPhotoshopProposalInspection } from "./photoshop-identity.server";
import { assertPhotoshopOutputBuffers, assertPhotoshopPsd } from "./photoshop-source-store.server";
import type { PhotoshopBridge, PhotoshopNativeSource } from "./photoshop-service.server";
import { parseStudioJson } from "./store.server";

const TIMEOUT_MS = 120_000, LOG_BYTES = 65_536;
const POWERSHELL = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
type NativeProcess = NonNullable<PhotoshopExecution["process"]>;
type Owner = { pid: number; creationUtc: string; exe: string; exeSha256: string; version: string; progId: string; controls: Record<string, string>; identity: string };
export class PhotoshopAdapterError extends Error {
  constructor(readonly code: string, readonly nativeSettled: boolean, message = "The Photoshop operation has not produced a verified editable PSD and preview. No automatic retry.") { super(message); this.name = "PhotoshopAdapterError"; }
}
const fail = (code: string, nativeSettled = true): never => { throw new PhotoshopAdapterError(code, nativeSettled); };
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
function jsonFile(file: string, maximum = 65_536) { const read = readPhotoshopFile(file, maximum); return { ...read, value: photoshopObject(parseStudioJson(new TextDecoder("utf-8", { fatal: true }).decode(read.bytes))) }; }
function inside(root: string, file: string): string { const result = path.resolve(file), relative = path.relative(root, result); if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || relative.includes(":")) return fail("PHOTOSHOP_WORK_PATH"); return result; }
function directory(file: string) { const s = lstatSync(file); if (!s.isDirectory() || s.isSymbolicLink() || realpathSync.native(file).toLowerCase() !== path.resolve(file).toLowerCase()) fail("PHOTOSHOP_WORK_PATH"); }
function pinned(file: { path: string; sha256: string }, maximum: number) { const r = readPhotoshopFile(file.path, maximum); if (r.sha256 !== file.sha256) fail("PHOTOSHOP_PIN_CHANGED"); return r; }
function writeNew(file: string, value: unknown) { writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { flag: "wx", encoding: "utf8" }); }

/** CIM time is retained as corroborating metadata, never an exact native identity. */
function validateCreationUtc(creation: string): void {
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)\.(\d{7})Z$/u.exec(creation);
  if (!match) return fail("PHOTOSHOP_OWNER_INVALID");
  const millis = Date.parse(`${match[1]}.${match[2].slice(0, 3)}Z`);
  if (!Number.isFinite(millis) || new Date(millis).toISOString() !== `${match[1]}.${match[2].slice(0, 3)}Z`) return fail("PHOTOSHOP_OWNER_INVALID");
}
function host(config: PhotoshopConfiguration, processIdentity: (pid: number) => string): Owner {
  const workerRoot = path.dirname(config.worker.path); directory(workerRoot); directory(config.workRoot); inside(workerRoot, config.workRoot);
  if (path.resolve(config.script.path) !== path.join(workerRoot, "fixture-operation.jsx") || path.basename(config.worker.path) !== "run-native.ps1") return fail("PHOTOSHOP_WORKER_BINDING");
  pinned(config.photoshop, 256 * 1024 ** 2); pinned(config.worker, 1024 ** 2); pinned(config.script, 1024 ** 2);
  const ownerFile = pinned(config.owner, 16_384), o = photoshopObject(parseStudioJson(new TextDecoder("utf-8", { fatal: true }).decode(ownerFile.bytes)));
  photoshopExact(o, "format,pid,creationUtc,nativeIdentity,exe,exeSha256,version,progId,typeLibraryEvidence,typeLibrarySha256,controls,exclusiveStartupEvidence,exclusiveStartupSha256");
  photoshopInteger(o.pid, 1, 0x7fffffff);
  if (o.format !== "studio-photoshop-owned-native-v1" || o.exe !== config.photoshop.path || o.exeSha256 !== config.photoshop.sha256 || o.version !== config.photoshop.version || o.progId !== "Photoshop.Application.200" || typeof o.creationUtc !== "string") return fail("PHOTOSHOP_OWNER_INVALID");
  validateCreationUtc(o.creationUtc);
  if (typeof o.nativeIdentity !== "string" || !/^windows-filetime:[1-9][0-9]{0,19}$/u.test(o.nativeIdentity)) return fail("PHOTOSHOP_OWNER_INVALID");
  const identity = o.nativeIdentity;
  if (processIdentity(Number(o.pid)) !== identity) return fail("PHOTOSHOP_OWNER_CHANGED");
  const controls = photoshopObject(o.controls); photoshopExact(controls, "contract.cjs,fixture-operation.jsx,verify-result.cjs,run-native.ps1");
  for (const [name, expected] of Object.entries(controls)) { photoshopHash(expected); pinned({ path: path.join(workerRoot, name), sha256: expected as string }, 1024 ** 2); }
  if (controls["run-native.ps1"] !== config.worker.sha256 || controls["fixture-operation.jsx"] !== config.script.sha256) return fail("PHOTOSHOP_WORKER_BINDING");
  if (typeof o.typeLibraryEvidence !== "string" || typeof o.exclusiveStartupEvidence !== "string") return fail("PHOTOSHOP_OWNER_INVALID");
  photoshopHash(o.typeLibrarySha256); photoshopHash(o.exclusiveStartupSha256);
  const type = jsonFile(inside(workerRoot, o.typeLibraryEvidence)), startup = jsonFile(inside(workerRoot, o.exclusiveStartupEvidence));
  if (type.sha256 !== o.typeLibrarySha256 || startup.sha256 !== o.exclusiveStartupSha256 || type.value.exeSha256 !== config.photoshop.sha256 || type.value.photoshopActivationCalls !== 0 || startup.value.status !== "OWNED_EXCLUSIVE" || startup.value.pid !== o.pid || startup.value.creationUtc !== o.creationUtc || startup.value.preexistingPhotoshopCount !== 0) return fail("PHOTOSHOP_OWNER_INVALID");
  if (typeof type.value.typeLibrary !== "string" || typeof type.value.typeLibrarySha256 !== "string") return fail("PHOTOSHOP_OWNER_INVALID");
  pinned({ path: type.value.typeLibrary, sha256: type.value.typeLibrarySha256 }, 16 * 1024 ** 2);
  return { pid: Number(o.pid), creationUtc: o.creationUtc, exe: String(o.exe), exeSha256: String(o.exeSha256), version: String(o.version), progId: String(o.progId), controls: controls as Record<string,string>, identity };
}
export function assertPhotoshopHostAvailable(config: PhotoshopConfiguration): void { host(config, getExactWindowsProcessIdentity); }

type Dependencies = {
  spawn?: typeof spawn; processIdentity?: (pid: number) => string; now?: () => string;
  monotonic?: () => number; schedule?: typeof setTimeout; cancelTimer?: typeof clearTimeout;
};
let executing = false;
function pendingWork(root: string) {
  const entries = readdirSync(root, { withFileTypes: true }); if (entries.length > 256) return fail("PHOTOSHOP_WORK_CAPACITY");
  for (const e of entries) {
    if (e.isSymbolicLink()) fail("PHOTOSHOP_WORK_PATH");
    if (!e.isDirectory() || !/^(?:inspect-[a-f0-9-]{36}|edit-[a-f0-9]{64})$/u.test(e.name)) continue;
    const dir = inside(root, path.join(root, e.name)); directory(dir);
    if (existsSync(path.join(dir, "adapter-dispatch.json"))) {
      const closed = path.join(dir, "adapter-closure.json");
      if (!existsSync(closed) || jsonFile(closed).value.nativeSettled !== true) fail("PHOTOSHOP_UNRESOLVED_OPERATION", false);
    }
  }
}
function nativeSource(config: PhotoshopConfiguration, source: PhotoshopNativeSource) {
  if (!Buffer.isBuffer(source.bytes) || source.bytes.length < 26 || source.bytes.length > 16 * 1024 ** 2) return fail("PHOTOSHOP_SOURCE_UNSUPPORTED");
  const root = path.dirname(config.worker.path), receiptPath = inside(root, source.lineageReceipt), r = jsonFile(receiptPath), receipt = r.value;
  const registered = config.sources.find(s => path.resolve(s.lineageReceipt) === receiptPath);
  if (registered ? r.sha256 !== registered.lineageReceiptSha256 : !/^edit-[a-f0-9]{64}$/u.test(path.basename(path.dirname(receiptPath))) || path.dirname(path.dirname(receiptPath)) !== path.resolve(config.workRoot) || path.basename(receiptPath) !== "native-result.json") return fail("PHOTOSHOP_LINEAGE_INVALID");
  if (receipt.format !== "studio-photoshop-native-qualified-result-v1" || receipt.status !== "PASS" || receipt.fixtureScope !== "owned-two-layer-point-text-v1") return fail("PHOTOSHOP_LINEAGE_INVALID");
  const psd = photoshopObject(receipt.psd); photoshopExact(psd, "path,bytes,sha256");
  if (typeof psd.path !== "string" || psd.bytes !== source.bytes.length || psd.sha256 !== sha(source.bytes)) return fail("PHOTOSHOP_SOURCE_CHANGED");
  const original = readPhotoshopFile(inside(root, psd.path), 16 * 1024 ** 2);
  if (!original.bytes.equals(source.bytes) || original.sha256 !== psd.sha256) return fail("PHOTOSHOP_SOURCE_CHANGED");
  const inspection = assertPhotoshopInspectionIdentity(receipt.inspection);
  if (inspection.psdSha256 !== psd.sha256 || inspection.psdBytes !== psd.bytes || inspection.photoshopVersion !== config.photoshop.version) return fail("PHOTOSHOP_LINEAGE_INVALID");
  assertPhotoshopPsd(source.bytes, inspection.canvas);
  return { receiptPath, receiptSha256: r.sha256, inspection, originalPath: original.path };
}
function childSettled(dir: string): boolean {
  if (!existsSync(path.join(dir, "native-result.json.start.json"))) return true;
  try { const r = jsonFile(path.join(dir, "native-result.json.native.json")).value, request = jsonFile(path.join(dir, "request.json")).value; return r.format === "studio-photoshop-jsx-result-v1" && r.operation === request.operation && ["PASS","FAILED"].includes(String(r.status)) && r.openDocumentsAfter === 0; } catch { return false; }
}

/** The only subprocess is the pinned local worker. No Photoshop launch or Quit. */
export function createPhotoshopNativeBridge(deps: Dependencies = {}): PhotoshopBridge {
  const spawnChild = deps.spawn ?? spawn, identity = deps.processIdentity ?? getExactWindowsProcessIdentity;
  const now = deps.now ?? (() => new Date().toISOString()), clock = deps.monotonic ?? (() => performance.now());
  const schedule = deps.schedule ?? setTimeout, cancel = deps.cancelTimer ?? clearTimeout;
  async function operation(config: PhotoshopConfiguration, source: PhotoshopNativeSource, proposal: PhotoshopTextProposal | null, signal?: AbortSignal, onProcess?: (p: NativeProcess) => void) {
    if (signal?.aborted) return fail("PHOTOSHOP_REQUEST_CANCELLED");
    if (executing) return fail("PHOTOSHOP_BUSY", false);
    executing = true; const deadline = clock() + TIMEOUT_MS; let dir: string | null = null, dispatched = false;
    const current = () => { if (clock() >= deadline) fail("PHOTOSHOP_DEADLINE", dispatched ? false : true); };
    try {
      current(); const owner = host(config, identity); pendingWork(config.workRoot); checkPhotoshopWorkCapacity(config.workRoot);
      const sourceState = nativeSource(config, source); current();
      if (proposal) { validatePhotoshopTextProposal(proposal); assertPhotoshopProposalInspection(proposal, sourceState.inspection); if (digest(proposal.photoshop) !== digest(config.photoshop) || proposal.scriptSha256 !== config.script.sha256 || proposal.workerSha256 !== config.worker.sha256 || proposal.ownerSha256 !== config.owner.sha256) return fail("PHOTOSHOP_APPROVAL_STALE"); }
      const target = proposal ? sourceState.inspection.layers.find(l => l.layerId === proposal.target.layerId) : sourceState.inspection.layers.find(l => l.kind === "TEXT");
      if (!target || target.kind !== "TEXT" || target.text === null || target.locked || !target.visible) return fail("PHOTOSHOP_TEXT_LAYER_REQUIRED");
      dir = inside(config.workRoot, path.join(config.workRoot, proposal ? `edit-${digest(proposal)}` : `inspect-${randomUUID()}`)); mkdirSync(dir);
      const input = path.join(dir, "source.psd"), requestFile = path.join(dir, "request.json"), resultPath = path.join(dir, "native-result.json");
      writeFileSync(input, source.bytes, { flag: "wx" });
      const request = { format: "studio-photoshop-native-qualification-v1", requestId: "native-result", operation: proposal ? "edit-text" : "inspect", source: { path: input, sha256: sha(source.bytes), bytes: source.bytes.length, lineageReceipt: sourceState.receiptPath, lineageReceiptSha256: sourceState.receiptSha256 }, targetLayerId: target.layerId, expectedText: target.text, replacementText: proposal?.replacementText ?? null, outputs: { psd: proposal ? path.join(dir, "result.psd") : null, preview: proposal ? path.join(dir, "preview.png") : null, backgroundBefore: proposal ? path.join(dir, "background-before.png") : null, backgroundAfter: path.join(dir, "background-after.png"), result: resultPath }, jsxSha256: config.script.sha256 };
      writeNew(requestFile, request); host(config, identity); nativeSource(config, source); current();
      if (signal?.aborted) return fail("PHOTOSHOP_REQUEST_CANCELLED");
      const nativeProcess: NativeProcess = { pid: owner.pid, identity: owner.identity, executableSha256: owner.exeSha256, startedAt: now() };
      onProcess?.(nativeProcess); current();
      writeNew(path.join(dir, "adapter-dispatch.json"), { format: "studio-photoshop-adapter-dispatch-v1", requestSha256: digest(request), ownerSha256: config.owner.sha256, process: nativeProcess, startedAt: now(), timeoutMs: TIMEOUT_MS });
      dispatched = true;
      const environment: NodeJS.ProcessEnv = { NODE_ENV: "production", SystemRoot: "C:\\Windows", WINDIR: "C:\\Windows", PATH: "C:\\Windows\\System32;C:\\Program Files\\nodejs", PATHEXT: ".EXE", PSModulePath: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules", TEMP: dir, TMP: dir };
      const args = ["-NoProfile", "-STA", "-File", config.worker.path, "-RequestPath", requestFile, "-OwnerRecord", config.owner.path];
      await new Promise<void>((resolve, reject) => {
        let child: ChildProcess, done = false, expired = false, overflow = false, bytes = 0, stdout = "", stderr = "", spawnError: string | null = null;
        const rejectOnce = (e: PhotoshopAdapterError) => { if (!done) { done = true; reject(e); } };
        const timer = schedule(() => { expired = true; try { writeNew(path.join(dir!, "adapter-timeout.json"), { status: "UNRESOLVED", at: now(), timeoutMs: TIMEOUT_MS, cancellationAssumed: false }); } catch { /* dispatch remains an unresolved fence */ } rejectOnce(new PhotoshopAdapterError("PHOTOSHOP_DEADLINE", false)); }, Math.max(1, deadline - clock()));
        const recordClosed = (code: number | null) => {
          if (clock() >= deadline) expired = true;
          cancel(timer); let settled = !expired && !overflow && childSettled(dir!);
          try { writeNew(path.join(dir!, "adapter-closure.json"), { format: "studio-photoshop-adapter-closure-v1", code, spawnError, nativeSettled: settled, expired, overflow, clientAborted: signal?.aborted ?? false, stdout, stderr, at: now() }); } catch { settled = false; }
          if (done) return;
          if (code !== 0 || spawnError || overflow) return rejectOnce(new PhotoshopAdapterError("PHOTOSHOP_WORKER_FAILED", settled));
          if (!settled) return rejectOnce(new PhotoshopAdapterError("PHOTOSHOP_UNRESOLVED_OPERATION", false));
          done = true; resolve();
        };
        try {
          child = spawnChild(POWERSHELL, args, { cwd: dir!, env: environment, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
          const capture = (kind: "stdout" | "stderr", chunk: Buffer) => { bytes += chunk.length; if (bytes <= LOG_BYTES) { if (kind === "stdout") stdout += chunk.toString("utf8"); else stderr += chunk.toString("utf8"); } else { overflow = true; rejectOnce(new PhotoshopAdapterError("PHOTOSHOP_LOG_BOUND", false)); } };
          child.stdout?.on("data", b => capture("stdout", Buffer.from(b))); child.stderr?.on("data", b => capture("stderr", Buffer.from(b)));
          child.once("error", () => { spawnError = "SPAWN_FAILED"; }); child.once("close", recordClosed);
          // No abort listener kills a worker: approved native execution must settle
          // or remain explicitly unresolved even if the HTTP client disconnects.
        } catch { spawnError = "SPAWN_FAILED"; recordClosed(null); }
      });
      current(); host(config, identity); nativeSource(config, source); current();
      const start = jsonFile(path.join(dir, "native-result.json.start.json")).value;
      if (start.requestId !== "native-result" || start.requestSha256 !== readPhotoshopFile(requestFile, 16_384).sha256 || start.ownerSha256 !== config.owner.sha256 || start.photoshopPid !== owner.pid || start.creationUtc !== owner.creationUtc || start.nativeIdentity !== owner.identity) return fail("PHOTOSHOP_RESULT_IDENTITY");
      const value = jsonFile(resultPath).value;
      if (value.format !== "studio-photoshop-native-qualified-result-v1" || value.status !== "PASS" || value.requestId !== "native-result" || value.requestSha256 !== digest(request) || value.operation !== request.operation || value.fixtureScope !== "owned-two-layer-point-text-v1") return fail("PHOTOSHOP_RESULT_INVALID");
      const inspection = validatePhotoshopInspection(value.inspection); assertPhotoshopInspectionIdentity(inspection);
      if (!proposal) { if (digest(inspection) !== digest(sourceState.inspection)) fail("PHOTOSHOP_INSPECTION_CHANGED"); current(); return { inspection, process: nativeProcess, verification: null, psdBytes: null, pngBytes: null }; }
      assertPhotoshopOnlyTextChanged(sourceState.inspection, inspection, proposal);
      const verification = validatePhotoshopVerification(value.verification, proposal), psd = photoshopObject(value.psd), preview = photoshopObject(value.preview);
      if (psd.path !== request.outputs.psd || preview.path !== request.outputs.preview) return fail("PHOTOSHOP_OUTPUT_PATH");
      const psdBytes = readPhotoshopFile(request.outputs.psd!, PHOTOSHOP_LIMITS.psdBytes).bytes, pngBytes = readPhotoshopFile(request.outputs.preview!, PHOTOSHOP_LIMITS.pngBytes).bytes;
      assertPhotoshopOutputBuffers(psdBytes, pngBytes, verification);
      if (psd.sha256 !== verification.outputSha256 || psd.bytes !== psdBytes.length || preview.sha256 !== verification.pngSha256 || preview.bytes !== pngBytes.length) return fail("PHOTOSHOP_RESULT_INVALID");
      if (inspection.psdSha256 !== verification.outputSha256 || inspection.psdBytes !== verification.outputBytes || inspection.semanticDigest !== verification.afterSemanticDigest || sourceState.inspection.semanticDigest !== verification.beforeSemanticDigest || inspection.backgroundPixelsSha256 !== verification.backgroundPixelsSha256) return fail("PHOTOSHOP_RESULT_INVALID");
      current(); return { inspection, verification, psdBytes, pngBytes, process: nativeProcess };
    } catch (error) {
      if (error instanceof PhotoshopAdapterError) throw error;
      let settled = !dispatched;
      if (dispatched && dir !== null) { try { settled = jsonFile(path.join(dir, "adapter-closure.json")).value.nativeSettled === true; } catch { settled = false; } }
      throw new PhotoshopAdapterError("PHOTOSHOP_ADAPTER_FAILED", settled);
    } finally { executing = false; }
  }
  return {
    inspect: async (config, source, _label, signal) => { const r = await operation(config, source, null, signal); return { inspection: r.inspection, process: r.process }; },
    edit: async (config, source, proposal, signal, onProcess) => { const r = await operation(config, source, proposal, signal, onProcess); if (!r.verification || !r.psdBytes || !r.pngBytes) return fail("PHOTOSHOP_RESULT_INVALID"); return { inspection: r.inspection, verification: r.verification, psdBytes: r.psdBytes, pngBytes: r.pngBytes }; },
  };
}
const defaultBridge = createPhotoshopNativeBridge();
export const inspectPhotoshopNative = defaultBridge.inspect;
export const editPhotoshopNative = defaultBridge.edit;
