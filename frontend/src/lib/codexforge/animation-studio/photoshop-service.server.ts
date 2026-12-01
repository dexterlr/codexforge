import "server-only";
import { createHash } from "node:crypto";
import path from "node:path";
import { hashJarvisChatCanonicalJson as digest } from "../jarvis-chat/jarvis-chat-crypto";
import type { AssetRef, StudioId } from "./domain";
import type { StudioRepository } from "./store.server";
import { PhotoshopPreAdmissionRejection, type PhotoshopAction } from "./photoshop-http.server";
import type { PhotoshopConfiguration } from "./photoshop-config.server";
import { PHOTOSHOP_TEXT_ADAPTER, PHOTOSHOP_PRE_EXECUTION_REJECTION_CODES, isPhotoshopEditJob, isPhotoshopSourceAsset, photoshopFail, validatePhotoshopTextProposal, type PhotoshopPreExecutionRejection, type PhotoshopExecution, type PhotoshopInspection, type PhotoshopSourceDescriptor, type PhotoshopTextProposal, type PhotoshopVerification } from "./photoshop-contract";
import { assertPhotoshopInspectionIdentity, assertPhotoshopOnlyTextChanged, readPhotoshopEditJob } from "./photoshop-identity.server";

const ACTOR = "local-studio-photoshop-operator";
type ProcessIdentity = NonNullable<PhotoshopExecution["process"]>;
export type PhotoshopNativeSource = { bytes: Buffer; lineageReceipt: string };
export type PhotoshopBridge = {
  inspect(config: PhotoshopConfiguration, source: PhotoshopNativeSource, label: string, signal?: AbortSignal): Promise<{ inspection: PhotoshopInspection; process: ProcessIdentity }>;
  edit(config: PhotoshopConfiguration, source: PhotoshopNativeSource, proposal: PhotoshopTextProposal, signal: AbortSignal | undefined, onProcess: (p: ProcessIdentity) => void): Promise<{ inspection: PhotoshopInspection; verification: PhotoshopVerification; psdBytes: Buffer; pngBytes: Buffer }>;
};
export type PhotoshopServiceDependencies = {
  openRepository(): StudioRepository;
  configuration(): PhotoshopConfiguration;
  verifyOriginal(source: PhotoshopConfiguration["sources"][number]): { bytes: Buffer; sha256: string; byteLength: number };
  hostAvailable(config: PhotoshopConfiguration): void;
  bridge: PhotoshopBridge;
  now?: () => string;
};
/** One typed native adapter, using the existing project transaction/receipt history. */
export function createPhotoshopService(deps: PhotoshopServiceDependencies) {
  const inspections = new Map<string, PhotoshopInspection>(); let busy = false;
  const now = deps.now ?? (() => new Date().toISOString());
  const repository = <T>(operation: (r: StudioRepository) => T) => { const r = deps.openRepository(); try { return operation(r); } finally { r.close(); } };
  const cacheKey = (p: string, ref: AssetRef) => `${p}:${ref.assetId}:${ref.version}`;
  function savedRejection(action: Extract<PhotoshopAction, { action: "apply" }>, key: string): PhotoshopExecution | null {
    return repository(r => {
      const state = r.loadManifest(action.projectId), job = state.jobs.find(j => j.jobId === action.jobId);
      if (!job || !isPhotoshopEditJob(job) || job.shotId !== action.shotId || !state.shots.some(s => s.shotId === action.shotId)) return null;
      const execution = readPhotoshopEditJob(job); if (execution.phase !== "REJECTED") return null;
      if (execution.proposalDigest !== action.proposalDigest || action.approved !== true) return photoshopFail("PHOTOSHOP_APPROVAL_STALE");
      const rejection = execution.rejection!, keyHash = createHash("sha256").update(key).digest("hex");
      if (rejection.requestKeySha256 !== keyHash) return photoshopFail("PHOTOSHOP_PROPOSAL_REJECTED", "This proposal has a saved pre-execution rejection. Inspect a current source and prepare a new proposal; no new operation was admitted.");
      const receipt = state.receipts.find(item => item.keyHash === keyHash);
      if (rejection.requestDigest !== digest(action) || !receipt || receipt.result.status !== "APPLIED" || receipt.result.code !== "PHOTOSHOP_PRE_EXECUTION_REJECTED" || receipt.result.revision <= execution.preparedRevision || receipt.result.revision > state.project.revision) return photoshopFail("PHOTOSHOP_REJECTION_RECEIPT_MISMATCH");
      const event = r.readCanonicalEvent(action.projectId, state.events[receipt.result.revision - 1].eventId);
      if (digest(event.details.result) !== digest({ ...receipt.result, value: job })) return photoshopFail("PHOTOSHOP_REJECTION_RECEIPT_MISMATCH");
      return execution;
    });
  }
  function rejectionResponse(action: Extract<PhotoshopAction, { action: "apply" }>, key: string, execution: PhotoshopExecution): never {
    const rejection = execution.rejection!;
    throw new PhotoshopPreAdmissionRejection(rejection.code, "This exact Photoshop request has a saved rejection before native execution. Inspect an eligible current source and prepare a new proposal; no request was retried.", { format: "studio-photoshop-pre-admission-rejection-v1", requestKeySha256: createHash("sha256").update(key).digest("hex"), projectId: action.projectId, shotId: action.shotId, jobId: action.jobId, proposalDigest: action.proposalDigest, source: execution.proposal.source, nativeStarted: false });
  }
  function source(config: PhotoshopConfiguration, projectId: StudioId<"project">, shotId: StudioId<"shot">, ref: AssetRef) {
    return repository(r => {
      const state = r.loadManifest(projectId), asset = state.assets.find(a => a.assetId === ref.assetId && a.version === ref.version);
      if (!asset || !isPhotoshopSourceAsset(asset) || asset.provenance.adapterMetadata?.settings.shotId !== shotId) return photoshopFail("PHOTOSHOP_SOURCE_BINDING");
      const descriptor = r.readPhotoshopSource(projectId, ref), entry = config.sources.find(s => s.sourceId === descriptor.catalogueId);
      if (!entry || entry.path !== descriptor.source.originalPath || entry.sha256 !== (descriptor.revision?.originalSha256 ?? descriptor.source.sha256)) return photoshopFail("PHOTOSHOP_SOURCE_STALE");
      const original = deps.verifyOriginal(entry);
      const bytes = descriptor.revision ? r.readPhotoshopNativeVersion(projectId, ref) : original.bytes;
      if (bytes.length !== descriptor.source.byteLength || createHash("sha256").update(bytes).digest("hex") !== descriptor.source.sha256) return photoshopFail("PHOTOSHOP_SOURCE_STALE");
      const lineageReceipt = descriptor.revision ? path.join(config.workRoot, `edit-${descriptor.revision.proposalDigest}`, "native-result.json") : entry.lineageReceipt;
      return { asset, descriptor, bytes, entry, native: { bytes, lineageReceipt } };
    });
  }
  async function inspect(projectId: StudioId<"project">, shotId: StudioId<"shot">, requestKey?: string) {
    let config: PhotoshopConfiguration | null = null, reason: string | null = null;
    try { config = deps.configuration(); deps.hostAvailable(config); } catch { reason = "Photoshop text editing is unavailable. A qualified local Photoshop session and approved PSD source are required."; }
    return repository(r => {
      const state = r.loadManifest(projectId);
      if (!state.shots.some(s => s.shotId === shotId)) return photoshopFail("PHOTOSHOP_SHOT_MISSING");
      const sources = state.assets.filter(a => isPhotoshopSourceAsset(a) && a.provenance.adapterMetadata?.settings.shotId === shotId).map(a => {
        const d = r.readPhotoshopSource(projectId, a);
        return { assetId: a.assetId, version: a.version, label: d.label, sha256: d.source.sha256, byteLength: d.source.byteLength, inspection: d.inspection };
      });
      const jobs = state.jobs.filter(j => isPhotoshopEditJob(j) && j.shotId === shotId).map(j => ({ jobId: j.jobId, state: j.state, error: j.error, execution: readPhotoshopEditJob(j) }));
      const found = requestKey ? state.receipts.find(r => r.keyHash === createHash("sha256").update(requestKey).digest("hex")) : null;
      return { available: config !== null && reason === null, reason, projectId, shotId, projectRevision: state.project.revision, catalogue: (config?.sources ?? []).map(s => ({ sourceId: s.sourceId, label: s.label, registered: state.assets.some(a => isPhotoshopSourceAsset(a) && a.provenance.adapterMetadata?.settings.catalogueId === s.sourceId && a.provenance.adapterMetadata?.settings.shotId === shotId) })), sources, jobs, receipt: found ? { keyHash: found.keyHash, status: found.result.status, code: found.result.code, revision: found.result.revision } : null };
    });
  }
  async function execute(action: PhotoshopAction, key: string, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) return photoshopFail("PHOTOSHOP_REQUEST_CANCELLED");
    if (busy) return photoshopFail("PHOTOSHOP_BUSY", "A Photoshop operation is already in progress. Check its saved result; no parallel operation was started.");
    // Review is a durable choice, never execution authority; it remains possible if Photoshop is offline.
    if (action.action === "review") return repository(r => {
      const state = r.loadManifest(action.projectId), job = state.jobs.find(j => j.jobId === action.jobId);
      if (!job || !isPhotoshopEditJob(job) || job.shotId !== action.shotId || !state.shots.some(s => s.shotId === action.shotId)) return photoshopFail("PHOTOSHOP_SHOT_MISMATCH");
      return r.reviewPhotoshopEdit(action, key, ACTOR);
    });
    // A terminal rejection can be reconciled while Photoshop is offline. It is
    // never an execution admission, and another key cannot replace its receipt.
    if (action.action === "apply") { const rejected = savedRejection(action, key); if (rejected) return rejectionResponse(action, key, rejected); }
    const config = deps.configuration(); deps.hostAvailable(config);
    busy = true;
    try {
      const state = repository(r => r.loadManifest(action.projectId));
      if (!state.shots.some(s => s.shotId === action.shotId)) return photoshopFail("PHOTOSHOP_SHOT_MISSING");
      if (state.jobs.some(j => ["RUNNING", "WAITING_EXTERNAL"].includes(j.state))) return photoshopFail("PHOTOSHOP_PENDING_OPERATION", "A saved job is still active or unresolved. Inspect it before another native operation.");
      if (action.action === "register") {
        const entry = config.sources.find(s => s.sourceId === action.sourceId); if (!entry) return photoshopFail("PHOTOSHOP_SOURCE_UNAVAILABLE");
        const original = deps.verifyOriginal(entry), result = await deps.bridge.inspect(config, { bytes: original.bytes, lineageReceipt: entry.lineageReceipt }, entry.label, signal);
        assertPhotoshopInspectionIdentity(result.inspection); deps.verifyOriginal(entry);
        if (result.inspection.psdSha256 !== original.sha256 || result.inspection.psdBytes !== original.byteLength || result.inspection.photoshopVersion !== config.photoshop.version) return photoshopFail("PHOTOSHOP_INSPECTION_IDENTITY");
        const descriptor: PhotoshopSourceDescriptor = { format: "studio-photoshop-source-v1", catalogueId: entry.sourceId, label: entry.label, source: { originalPath: entry.path, relativeName: entry.path.split(/[\\/]/u).at(-1)!, sha256: original.sha256, byteLength: original.byteLength }, inspection: result.inspection };
        return repository(r => r.registerPhotoshopSource({ projectId: action.projectId, shotId: action.shotId, expectedProjectRevision: action.expectedProjectRevision, requestedAt: action.requestedAt, descriptor }, key, ACTOR));
      }
      if (action.action === "inspect" || action.action === "prepare") {
        const ref = { assetId: action.assetId, version: action.version }, current = source(config, action.projectId, action.shotId, ref);
        if (action.action === "inspect") {
          const result = await deps.bridge.inspect(config, current.native, current.descriptor.label, signal);
          assertPhotoshopInspectionIdentity(result.inspection); deps.verifyOriginal(current.entry);
          if (digest(result.inspection) !== digest(current.descriptor.inspection)) return photoshopFail("PHOTOSHOP_INSPECTION_CHANGED");
          if (inspections.size >= 16) inspections.clear(); inspections.set(cacheKey(action.projectId, ref), result.inspection);
          return { inspection: result.inspection, inspectionDigest: digest(result.inspection) };
        }
        const inspected = inspections.get(cacheKey(action.projectId, ref));
        if (!inspected || digest(inspected) !== action.inspectionDigest || inspected.psdSha256 !== current.descriptor.source.sha256) return photoshopFail("PHOTOSHOP_INSPECTION_REQUIRED", "Inspect this exact PSD version before preparing a text change.");
        const target = inspected.layers.find(l => l.layerId === action.layerId);
        if (!target || target.kind !== "TEXT" || target.locked || !target.visible || target.text === null) return photoshopFail("PHOTOSHOP_TEXT_LAYER_REQUIRED");
        const proposal = validatePhotoshopTextProposal({ format: "studio-photoshop-text-proposal-v1", projectId: action.projectId, shotId: action.shotId, source: ref, descriptorHash: current.asset.contentHash, psdSha256: current.descriptor.source.sha256, inspectionDigest: action.inspectionDigest, target: { layerId: target.layerId, path: target.path, name: target.name, originalText: target.text }, replacementText: action.replacementText, adapterVersion: PHOTOSHOP_TEXT_ADAPTER, photoshop: config.photoshop, scriptSha256: config.script.sha256, workerSha256: config.worker.sha256, ownerSha256: config.owner.sha256 });
        return repository(r => r.preparePhotoshopEdit({ projectId: action.projectId, shotId: action.shotId, expectedProjectRevision: action.expectedProjectRevision, requestedAt: action.requestedAt, proposal }, key, ACTOR));
      }
      const job = state.jobs.find(j => j.jobId === action.jobId && j.shotId === action.shotId);
      if (!job || !isPhotoshopEditJob(job)) return photoshopFail("PHOTOSHOP_JOB_MISSING");
      const execution = readPhotoshopEditJob(job), proposal = execution.proposal;
      // An unrelated or malformed approval must not retire somebody else's proposal.
      if (execution.proposalDigest !== action.proposalDigest || action.approved !== true) return photoshopFail("PHOTOSHOP_APPROVAL_STALE");
      let current: ReturnType<typeof source>;
      try {
        if (digest(proposal.photoshop) !== digest(config.photoshop) || proposal.scriptSha256 !== config.script.sha256 || proposal.workerSha256 !== config.worker.sha256 || proposal.ownerSha256 !== config.owner.sha256) return photoshopFail("PHOTOSHOP_APPROVAL_STALE");
        if (execution.phase === "PREPARED" && state.project.revision !== execution.preparedRevision) return photoshopFail("PHOTOSHOP_SOURCE_STALE");
        current = source(config, action.projectId, action.shotId, proposal.source);
      } catch (error) {
        const keyHash = createHash("sha256").update(key).digest("hex");
        const code = error && typeof error === "object" && "code" in error ? error.code : null;
        // Only known source/approval staleness of this exact unadmitted proposal
        // is durable. Host failures and arbitrary validation/storage errors are not.
        if (execution.phase === "PREPARED" && !state.receipts.some(r => r.keyHash === keyHash) && PHOTOSHOP_PRE_EXECUTION_REJECTION_CODES.includes(code as PhotoshopPreExecutionRejection["code"])) {
          try { repository(r => r.rejectPhotoshopEditBeforeExecution({ projectId: action.projectId, shotId: action.shotId, jobId: action.jobId, proposalDigest: action.proposalDigest, expectedProjectRevision: state.project.revision, requestedAt: action.requestedAt, code: code as PhotoshopPreExecutionRejection["code"] }, key, ACTOR, now())); }
          catch (persistenceError) { const reconciled = savedRejection(action, key); if (reconciled) return rejectionResponse(action, key, reconciled); throw persistenceError; }
          const rejected = savedRejection(action, key); if (!rejected) return photoshopFail("PHOTOSHOP_REJECTION_NOT_CONFIRMED");
          return rejectionResponse(action, key, rejected);
        }
        throw error;
      }
      const claim = repository(r => r.acquirePhotoshopEdit(action.projectId, action.jobId, action.proposalDigest, key, ACTOR, action.requestedAt));
      if (!claim.acquired || !claim.token) return { job: claim.job, alreadyRecorded: true };
      const token = claim.token;
      const internalKey = (phase: string) => `ps_${createHash("sha256").update(`${key}:${phase}`).digest("hex")}`;
      let nativeCompleted = false;
      try {
        const result = await deps.bridge.edit(config, current.native, proposal, signal, process => { repository(r => r.checkpointPhotoshopEdit(action.projectId, action.jobId, token, process, internalKey("process"), ACTOR, now())); });
        nativeCompleted = true;
        const finalConfig = deps.configuration(); deps.hostAvailable(finalConfig);
        if (digest(finalConfig) !== digest(config) || finalConfig.owner.sha256 !== proposal.ownerSha256 || finalConfig.worker.sha256 !== proposal.workerSha256 || finalConfig.script.sha256 !== proposal.scriptSha256 || digest(finalConfig.photoshop) !== digest(proposal.photoshop)) return photoshopFail("PHOTOSHOP_APPROVAL_STALE");
        deps.verifyOriginal(current.entry); assertPhotoshopOnlyTextChanged(current.descriptor.inspection, result.inspection, proposal);
        return repository(r => r.publishPhotoshopEdit(action.projectId, action.jobId, token, result.psdBytes, result.pngBytes, result.inspection, result.verification, internalKey("publish"), ACTOR, now()));
      } catch (error) {
        const saved = repository(r => r.loadManifest(action.projectId)).jobs.find(j => j.jobId === action.jobId);
        if (saved && isPhotoshopEditJob(saved) && saved.state === "SUCCEEDED" && readPhotoshopEditJob(saved).phase === "COMPLETED") return { job: saved, outcomeReconciled: true };
        // Unknown/unfinished COM calls remain RUNNING for explicit reconciliation. No assumed cancellation.
        if (nativeCompleted || (error && typeof error === "object" && "nativeSettled" in error && error.nativeSettled === true)) {
          const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" && /^[A-Z0-9_]{1,80}$/u.test(error.code) ? error.code : "PHOTOSHOP_NATIVE_FAILED";
          repository(r => r.terminatePhotoshopEdit(action.projectId, action.jobId, token, "FAILED", code, internalKey("failed"), ACTOR, now()));
        }
        throw error;
      }
    } finally { busy = false; }
  }
  return { inspect, execute };
}
