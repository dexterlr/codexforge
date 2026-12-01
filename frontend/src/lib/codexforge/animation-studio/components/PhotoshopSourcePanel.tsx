"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { PHOTOSHOP_LIMITS, validatePhotoshopInspection, validatePhotoshopPreExecutionRejection, validatePhotoshopReview, validatePhotoshopTextProposal, validatePhotoshopVerification, type PhotoshopExecution, type PhotoshopInspection } from "../photoshop-contract";
import styles from "./PhotoshopSourcePanel.module.css";

const ENDPOINT = "/api/codexforge/animation-studio/photoshop";
const HEADERS = { "X-CodexForge-Animation-Studio": "local-operator-v1" };
type Source = { assetId: string; version: number; label: string; sha256: string; byteLength: number; inspection: PhotoshopInspection };
type Job = { jobId: string; state: string; error: { code: string; message: string } | null; execution: PhotoshopExecution };
export type PhotoshopPanelStatus = { available: boolean; reason: string | null; projectId: string; shotId: string; projectRevision: number; catalogue: { sourceId: string; label: string; registered: boolean }[]; sources: Source[]; jobs: Job[]; receipt: { keyHash: string; status: string; code: string; revision: number } | null };
type Retained = { key: string; body: Record<string, unknown> };
type Props = { projectId: string; shotId: string; disabled: boolean; onBusyChange: (busy: boolean) => void; request?: typeof fetch };
const object = (value: unknown): Record<string, unknown> => { if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Invalid saved Photoshop status. No operation was assumed complete."); return value as Record<string, unknown>; };
const hash = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const id = (value: unknown, kind: string) => typeof value === "string" && new RegExp(`^${kind}_[a-z0-9]+(?:_[a-z0-9]+)*$`, "u").test(value);
const positive = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0;
const sourceKey = (source: { assetId: string; version: number }) => `${source.assetId}:${source.version}`;
class PhotoshopResponseError extends Error {
  constructor(message: string, readonly status: number, readonly disposition: unknown, readonly code: string | null) { super(message); }
}
async function hashText(value: string) { return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))].map(b => b.toString(16).padStart(2, "0")).join(""); }
/** Apply is a flat, exact protocol: keep the saved request's timestamp and every
 * field when comparing its digest with the server's canonical rejection. */
function canonicalApply(body: Record<string, unknown>): string {
  if (Object.keys(body).sort().join() !== "action,approved,jobId,projectId,proposalDigest,requestedAt,shotId" || body.action !== "apply" || body.approved !== true || !id(body.jobId, "job") || !id(body.projectId, "project") || !id(body.shotId, "shot") || !hash(body.proposalDigest) || typeof body.requestedAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(body.requestedAt) || !Number.isFinite(Date.parse(body.requestedAt)) || new Date(body.requestedAt).toISOString() !== body.requestedAt) throw Error("The retained apply does not match the saved rejection.");
  return `{${Object.keys(body).sort().map(key => `${JSON.stringify(key)}:${JSON.stringify(body[key])}`).join(",")}}`;
}
async function isExactPreAdmissionRejection(error: unknown, saved: Retained, view: PhotoshopPanelStatus | null) {
  if (!(error instanceof PhotoshopResponseError) || error.status !== 409 || !["PHOTOSHOP_SOURCE_CHANGED", "PHOTOSHOP_SOURCE_STALE", "PHOTOSHOP_APPROVAL_STALE"].includes(error.code ?? "") || saved.body.action !== "apply" || saved.body.approved !== true || !view) return false;
  const d = error.disposition;
  if (!d || typeof d !== "object" || Array.isArray(d)) return false;
  const value = d as Record<string, unknown>, source = value.source;
  if (Object.keys(value).sort().join() !== "format,jobId,nativeStarted,projectId,proposalDigest,requestKeySha256,shotId,source" || value.format !== "studio-photoshop-pre-admission-rejection-v1" || value.nativeStarted !== false || value.projectId !== view.projectId || value.projectId !== saved.body.projectId || value.shotId !== view.shotId || value.shotId !== saved.body.shotId || value.jobId !== saved.body.jobId || value.proposalDigest !== saved.body.proposalDigest || !hash(value.requestKeySha256) || !source || typeof source !== "object" || Array.isArray(source)) return false;
  const ref = source as Record<string, unknown>, job = view.jobs.find(j => j.jobId === saved.body.jobId && j.execution.proposalDigest === saved.body.proposalDigest);
  if (Object.keys(ref).sort().join() !== "assetId,version" || !job || job.execution.phase !== "PREPARED" || ref.assetId !== job.execution.proposal.source.assetId || ref.version !== job.execution.proposal.source.version) return false;
  try {
    return value.requestKeySha256 === await hashText(saved.key);
  } catch { return false; }
}

/** Validate canonical reads before exposing approval or a completed native result. */
export function readPhotoshopPanelStatus(value: unknown, projectId: string, shotId: string): PhotoshopPanelStatus {
  const v = object(value);
  if (v.projectId !== projectId || v.shotId !== shotId || !positive(v.projectRevision) || typeof v.available !== "boolean" || !(v.reason === null || typeof v.reason === "string") || !Array.isArray(v.catalogue) || v.catalogue.length > 32 || !Array.isArray(v.sources) || v.sources.length > 128 || !Array.isArray(v.jobs) || v.jobs.length > PHOTOSHOP_LIMITS.jobs) throw Error("The saved Photoshop view does not match this project and shot.");
  for (const entry of v.catalogue) { const c = object(entry); if (typeof c.sourceId !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/u.test(c.sourceId) || typeof c.label !== "string" || typeof c.registered !== "boolean") throw Error("Invalid source catalogue."); }
  const sources = v.sources.map(item => { const s = object(item), inspection = validatePhotoshopInspection(s.inspection); if (!id(s.assetId, "asset") || !positive(s.version) || typeof s.label !== "string" || s.sha256 !== inspection.psdSha256 || s.byteLength !== inspection.psdBytes) throw Error("The saved Photoshop source identity does not match."); return { ...s, inspection } as Source; });
  const jobs = v.jobs.map(item => {
    const j = object(item), e = object(j.execution), proposal = validatePhotoshopTextProposal(e.proposal);
    if (!id(j.jobId, "job") || typeof j.state !== "string" || e.format !== "studio-photoshop-text-execution-v1" || !hash(e.proposalDigest) || !positive(e.preparedRevision) || !["PREPARED", "RUNNING", "COMPLETED", "FAILED", "INTERRUPTED", "REJECTED"].includes(String(e.phase)) || proposal.projectId !== projectId || proposal.shotId !== shotId) throw Error("The saved Photoshop proposal binding does not match.");
    if (j.error !== null) { const error = object(j.error); if (typeof error.code !== "string" || typeof error.message !== "string") throw Error("Invalid Photoshop failure record."); }
    if (e.review !== null) validatePhotoshopReview(e.review);
    if (e.phase === "COMPLETED") {
      const verification = validatePhotoshopVerification(e.verification, proposal), output = object(e.source), preview = object(e.preview);
      if (j.state !== "SUCCEEDED" || output.assetId !== proposal.source.assetId || output.version !== proposal.source.version + 1 || !id(preview.assetId, "asset") || !positive(preview.version) || !sources.some(s => s.assetId === output.assetId && s.version === output.version && s.sha256 === verification.outputSha256)) throw Error("The completed Photoshop result is incomplete. No output was assumed verified.");
    } else if (e.source !== null || e.preview !== null || e.verification !== null || e.review !== null) throw Error("An unfinished Photoshop operation cannot claim completed outputs.");
    if (e.phase === "REJECTED") {
      const rejection = validatePhotoshopPreExecutionRejection(e.rejection), error = object(j.error);
      if (j.state !== "CANCELLED" || e.process !== null || error.code !== rejection.code || !sources.some(s => s.assetId === proposal.source.assetId && s.version === proposal.source.version && s.sha256 === proposal.psdSha256)) throw Error("The saved pre-execution rejection does not match its proposal and source.");
    } else if (Object.hasOwn(e, "rejection")) throw Error("Only a rejected proposal may carry pre-execution rejection evidence.");
    return { ...j, execution: { ...e, proposal } } as Job;
  });
  if (v.receipt !== null) { const receipt = object(v.receipt); if (!hash(receipt.keyHash) || !["APPLIED", "BLOCKED", "NO_CHANGE"].includes(String(receipt.status)) || typeof receipt.code !== "string" || !positive(receipt.revision)) throw Error("Invalid saved Photoshop receipt."); }
  return { ...v, sources, jobs } as PhotoshopPanelStatus;
}

export function PhotoshopSourcePanel({ projectId, shotId, disabled, onBusyChange, request = fetch }: Props) {
  const [view, setView] = useState<PhotoshopPanelStatus | null>(null), [working, setWorking] = useState(false), [ready, setReady] = useState(false);
  const [notice, setNotice] = useState("Reading saved Photoshop sources…"), [retained, setRetained] = useState<Retained | null>(null), [storageProblem, setStorageProblem] = useState(false);
  const [catalogueId, setCatalogueId] = useState(""), [selected, setSelected] = useState(""), [inspected, setInspected] = useState<{ key: string; inspection: PhotoshopInspection; digest: string } | null>(null);
  const [layerId, setLayerId] = useState(""), [replacement, setReplacement] = useState(""), [approval, setApproval] = useState<string | null>(null), [note, setNote] = useState(""), [previewJob, setPreviewJob] = useState<string | null>(null);
  const active = useRef(false), mounted = useRef(true), pending = useRef<Retained | null>(null);
  const storageKey = `codexforge.studio.photoshop.pending.v1.${projectId}.${shotId}`, prefix = `photoshop-${shotId}`;
  const source = view?.sources.find(s => sourceKey(s) === selected), target = inspected?.key === selected ? inspected.inspection.layers.find(l => String(l.layerId) === layerId) : null;
  const unresolvedJob = !!view?.jobs.some(j => j.execution.phase === "RUNNING" || j.execution.phase === "INTERRUPTED");
  const locked = disabled || !ready || working || !!retained || storageProblem || unresolvedJob;
  const nativeLocked = locked || !view?.available;
  const validText = !!replacement.trim() && replacement.length <= PHOTOSHOP_LIMITS.text && !/[\u0000-\u001f\u007f]/u.test(replacement) && replacement !== target?.text;
  const editable = target?.kind === "TEXT" && !target.locked && target.visible;
  const busy = working || !!retained || storageProblem || unresolvedJob || !!replacement || !!note;
  useEffect(() => { onBusyChange(busy); }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange(false), [onBusyChange]);
  useEffect(() => { if (!busy) return; const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; }; window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn); }, [busy]);

  const response = useCallback(async (url: string, init: RequestInit) => {
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 145_000);
    try {
      const result = await request(url, { ...init, credentials: "same-origin", cache: "no-store", redirect: "error", signal: controller.signal });
      const text = await result.text(); if (text.length > 1_048_576) throw Error("The Photoshop response exceeded the review limit; check the saved result.");
      const envelope = object(JSON.parse(text)); if (!result.ok || envelope.ok !== true) { const error = object(envelope.error); throw new PhotoshopResponseError(typeof error.message === "string" ? error.message.slice(0, 500) : "Photoshop did not confirm this request.", result.status, envelope.ok === false ? envelope.disposition : undefined, typeof error.code === "string" ? error.code : null); }
      return envelope.result;
    } finally { clearTimeout(timer); }
  }, [request]);
  const readStatus = useCallback(async (saved?: Retained | null) => {
    const query = new URLSearchParams({ projectId, shotId, ...(saved ? { requestKey: saved.key } : {}) });
    const next = readPhotoshopPanelStatus(await response(`${ENDPOINT}?${query}`, { headers: HEADERS }), projectId, shotId);
    if (mounted.current) setView(next); return next;
  }, [projectId, response, shotId]);
  const clearRetained = useCallback(() => { sessionStorage.removeItem(storageKey); pending.current = null; setRetained(null); }, [storageKey]);
  const reconcile = useCallback(async (saved: Retained, next: PhotoshopPanelStatus) => {
    if (!next.receipt) return false;
    const expected = await hashText(saved.key);
    if (next.receipt.keyHash !== expected) throw Error("The saved receipt does not match the retained request.");
    const body = saved.body, job = next.jobs.find(j => j.jobId === body.jobId && j.execution.proposalDigest === body.proposalDigest);
    if (next.receipt.code === "PHOTOSHOP_PRE_EXECUTION_REJECTED" || body.action === "apply" && job?.execution.phase === "REJECTED") {
      const rejection = job?.execution.rejection;
      if (body.action !== "apply" || body.approved !== true || job?.execution.phase !== "REJECTED" || !rejection || next.receipt.status !== "APPLIED" || next.receipt.code !== "PHOTOSHOP_PRE_EXECUTION_REJECTED" || next.receipt.revision <= job.execution.preparedRevision || next.receipt.revision > next.projectRevision || rejection.requestKeySha256 !== expected || rejection.requestDigest !== await hashText(canonicalApply(body))) throw Error("The saved rejection does not match the exact retained apply request.");
      clearRetained(); setInspected(null); setLayerId(""); setApproval(null); setReplacement(""); setNote("");
      setNotice(`Saved rejection before native execution (${rejection.code}). The exact request is retired without a resend. Fresh inspection and a new proposal are required.`); return true;
    }
    if (next.receipt.status !== "APPLIED") { clearRetained(); setNotice(`Saved request was not applied (${next.receipt.code}). Nothing is retried automatically.`); return true; }
    let confirmed = false;
    if (body.action === "register") confirmed = next.catalogue.some(c => c.sourceId === body.sourceId && c.registered);
    if (body.action === "prepare") confirmed = next.jobs.some(j => j.execution.proposal.source.assetId === body.assetId && j.execution.proposal.source.version === body.version && j.execution.proposal.inspectionDigest === body.inspectionDigest && j.execution.proposal.target.layerId === body.layerId && j.execution.proposal.replacementText === body.replacementText && j.execution.preparedRevision === next.receipt!.revision);
    if (body.action === "apply") confirmed = !!job && ["COMPLETED", "FAILED"].includes(job.execution.phase);
    if (body.action === "review") confirmed = !!job?.execution.review && job.execution.review.decision === body.decision && job.execution.review.note === body.note;
    if (!confirmed) return false;
    clearRetained(); setApproval(null); setReplacement(""); setNote("");
    setNotice(body.action === "apply" && job?.execution.phase === "FAILED" ? "The native edit failed. Its saved failure is retained; no successful output is assumed." : "Saved Photoshop result verified. Original sources and previous versions are retained."); return true;
  }, [clearRetained]);
  useEffect(() => {
    mounted.current = true; let cancelled = false;
    void (async () => {
      let saved: Retained | null = null;
      try { const raw = sessionStorage.getItem(storageKey); if (raw) { const parsed = object(JSON.parse(raw)), body = object(parsed.body); if (typeof parsed.key !== "string" || !/^[a-zA-Z0-9_-]{8,128}$/u.test(parsed.key) || body.projectId !== projectId || body.shotId !== shotId || !["register", "inspect", "prepare", "apply", "review"].includes(String(body.action))) throw Error("Invalid retained request"); saved = { key: parsed.key, body }; pending.current = saved; setRetained(saved); } }
      catch { setStorageProblem(true); setNotice("The retained Photoshop request could not be read. No new operation is allowed; storage was not cleared."); }
      try { const next = await readStatus(saved); if (cancelled) return; if (saved) { if (!await reconcile(saved, next)) setNotice("A retained request needs a saved-result check. No request was replayed."); } else setNotice("Saved Photoshop sources loaded. Inspect a source before preparing a change."); }
      catch (error) { if (!cancelled) { setView(null); setNotice(error instanceof Error ? error.message : "Saved Photoshop status unavailable."); } }
      finally { if (!cancelled) setReady(true); }
    })();
    return () => { cancelled = true; mounted.current = false; };
  }, [projectId, readStatus, reconcile, shotId, storageKey]);

  async function refresh() {
    if (active.current) return; active.current = true; setWorking(true);
    try { const saved = pending.current, next = await readStatus(saved); if (!saved) setNotice("Saved Photoshop status refreshed. No native action was started."); else if (!await reconcile(saved, next)) setNotice("The exact request is retained, but its final result is not established. No resend or automatic retry is available."); }
    catch (error) { setView(null); setNotice(error instanceof Error ? error.message : "Saved result unavailable."); }
    finally { active.current = false; setWorking(false); }
  }
  async function submit(fields: Record<string, unknown>) {
    if (active.current || locked || (fields.action !== "review" && !view?.available)) return;
    const saved: Retained = { key: `photoshop_${crypto.randomUUID().replaceAll("-", "")}`, body: { ...fields, projectId, shotId, requestedAt: new Date().toISOString() } };
    active.current = true; setWorking(true); setApproval(null);
    try {
      try { sessionStorage.setItem(storageKey, JSON.stringify(saved)); if (sessionStorage.getItem(storageKey) !== JSON.stringify(saved)) throw Error("Storage mismatch"); }
      catch { throw Error("The exact request could not be retained. Nothing was sent."); }
      pending.current = saved; setRetained(saved);
      const result = await response(ENDPOINT, { method: "POST", headers: { ...HEADERS, "Content-Type": "application/json", "Idempotency-Key": saved.key }, body: JSON.stringify(saved.body) });
      if (fields.action === "inspect") {
        const value = object(result), inspection = validatePhotoshopInspection(value.inspection);
        if (!source || inspection.psdSha256 !== source.sha256 || inspection.psdBytes !== source.byteLength || !hash(value.inspectionDigest)) throw Error("The inspection did not confirm the selected PSD version.");
        setInspected({ key: sourceKey(source), inspection, digest: value.inspectionDigest as string }); setLayerId(""); clearRetained(); setNotice("Native layers inspected. Select a visible, unlocked text layer; no text was changed.");
      } else { const next = await readStatus(saved); if (!await reconcile(saved, next)) setNotice("The response did not establish the saved result. The exact request is retained; check saved status before any other action."); }
    } catch (error) {
      if (pending.current === saved && await isExactPreAdmissionRejection(error, saved, view)) {
        try {
          const next = await readStatus(saved), rejected = next.jobs.find(j => j.jobId === saved.body.jobId && j.execution.proposalDigest === saved.body.proposalDigest);
          if (!(error instanceof PhotoshopResponseError) || rejected?.execution.phase !== "REJECTED" || rejected.execution.rejection?.code !== error.code || !await reconcile(saved, next)) throw Error("The durable rejection has not been confirmed.");
        } catch (confirmationError) {
          setNotice(`${confirmationError instanceof Error ? confirmationError.message : "Saved rejection unavailable."} Exact request retained; no automatic retry. Use saved status to reconcile it.`);
        }
      } else setNotice(`${error instanceof Error ? error.message : "The Photoshop request was not confirmed."}${pending.current ? " Exact request retained; no automatic retry." : ""}`);
    }
    finally { active.current = false; setWorking(false); }
  }
  function selectSource(value: string) { if (locked) return; setSelected(value); setInspected(null); setLayerId(""); setReplacement(""); setApproval(null); setPreviewJob(null); }
  const gate = disabled ? "Resolve the current editor, chat, render or native operation first." : retained ? "Resolve the retained request using saved status; no resend is performed." : unresolvedJob ? "An active or interrupted native operation must be reconciled before another operation." : view?.reason ?? (!view ? "Saved source status must be available." : "Changes require an inspected source, a saved proposal and separate explicit approval.");
  return <section className={styles.panel} aria-label="Qualified local Photoshop text edit">
    <h3>Qualified local Photoshop text edit</h3>
    <p>Manual, operator-authored text replacement—not an AI-generated instruction. This first slice supports only the qualified two-layer, 640 × 360 RGB/8-bit point-text source and its verified versions; arbitrary PSDs are not supported.</p>
    <p id={`${prefix}-gate`} className={styles.hint}>{gate}</p>
    <p role="status" aria-live="polite" className={styles.notice}>{notice}</p>
    <button type="button" disabled={working} onClick={() => void refresh()}>Refresh saved Photoshop status</button>
    <div className={styles.grid}>
      <label>Approved source catalogue<select value={catalogueId} disabled={nativeLocked} aria-describedby={`${prefix}-gate`} onChange={event => setCatalogueId(event.target.value)}><option value="">Choose an approved source</option>{view?.catalogue.map(c => <option key={c.sourceId} value={c.sourceId} disabled={c.registered}>{c.label}{c.registered ? " · already registered" : ""}</option>)}</select></label>
      <button type="button" disabled={nativeLocked || !catalogueId || !view?.catalogue.some(c => c.sourceId === catalogueId && !c.registered)} aria-describedby={`${prefix}-gate`} onClick={() => void submit({ action: "register", sourceId: catalogueId, expectedProjectRevision: view?.projectRevision })}>Register approved Photoshop source</button>
      <label>Editable Photoshop source version<select value={selected} disabled={locked} aria-describedby={`${prefix}-gate`} onChange={event => selectSource(event.target.value)}><option value="">Choose a saved PSD version</option>{view?.sources.map(s => <option key={sourceKey(s)} value={sourceKey(s)}>{s.label} · version {s.version}</option>)}</select></label>
      <button type="button" disabled={nativeLocked || !source} aria-describedby={`${prefix}-gate`} onClick={() => source && void submit({ action: "inspect", assetId: source.assetId, version: source.version })}>Inspect Photoshop text layers</button>
    </div>
    {inspected?.key === selected && <div className={styles.edit}>
      <label>Inspected Photoshop layer<select value={layerId} disabled={nativeLocked} onChange={event => { setLayerId(event.target.value); setReplacement(""); setApproval(null); }}><option value="">Choose an inspected layer</option>{inspected.inspection.layers.map(layer => <option key={layer.layerId} value={layer.layerId}>{layer.path.join(" / ")} · {layer.kind}{layer.locked ? " · locked" : ""}{!layer.visible ? " · hidden" : ""}</option>)}</select></label>
      {target && <><p>Current text: <span className={styles.exact}>{target.text ?? "Not a text layer"}</span></p><p id={`${prefix}-target`}>{editable ? "Only this text value may change. Styling, geometry, other layers and the original PSD stay protected." : "This layer is not an eligible visible, unlocked text layer."}</p></>}
      <label>Replacement text<input value={replacement} maxLength={100} disabled={nativeLocked || !editable} aria-describedby={`${prefix}-text ${prefix}-target`} onChange={event => { setReplacement(event.target.value); setApproval(null); }} /></label>
      <p id={`${prefix}-text`}>One complete line, 1–100 characters. This prepares a proposal; it does not edit Photoshop.</p>
      <div className={styles.actions}><button type="button" disabled={nativeLocked || !editable || !validText} aria-describedby={`${prefix}-text ${prefix}-gate`} onClick={() => source && inspected && target && void submit({ action: "prepare", assetId: source.assetId, version: source.version, expectedProjectRevision: view?.projectRevision, inspectionDigest: inspected.digest, layerId: target.layerId, replacementText: replacement })}>Prepare manual Photoshop change</button><button type="button" disabled={locked || !replacement} onClick={() => { setReplacement(""); setApproval(null); }}>Discard unsaved replacement</button></div>
    </div>}
    <div className={styles.jobs}>{view?.jobs.map(job => {
      const e = job.execution, p = e.proposal, jobId = `${prefix}-${job.jobId}`, complete = e.phase === "COMPLETED", approved = approval === e.proposalDigest;
      return <article key={job.jobId} className={styles.job} aria-label={`Photoshop edit ${job.jobId}`}>
        <h4>{p.target.name} · source version {p.source.version}</h4><p>Operator-authored proposal · {e.phase.toLowerCase()}</p>
        <dl className={styles.comparison}><div><dt>Before</dt><dd>{p.target.originalText}</dd></div><div><dt>After · proposed text</dt><dd>{p.replacementText}</dd></div></dl>
        {e.phase === "PREPARED" && <><p id={`${jobId}-approval`}>Approval creates a new editable PSD and a PNG preview. It does not overwrite the source, place a Take or start a render.</p><label className={styles.checkbox}><input type="checkbox" checked={approved} disabled={nativeLocked} onChange={event => setApproval(event.target.checked ? e.proposalDigest : null)} />I approve this exact Photoshop text change and a new editable version.</label><button type="button" disabled={nativeLocked || !approved} aria-describedby={`${jobId}-approval ${prefix}-gate`} onClick={() => approved && void submit({ action: "apply", jobId: job.jobId, proposalDigest: e.proposalDigest, approved: true })}>Apply approved Photoshop text change</button></>}
        {e.phase === "REJECTED" && e.rejection && <p role="status">Saved rejection before native execution: {e.rejection.code}. No Photoshop edit or new output was created. This proposal cannot execute; fresh inspection and a new proposal are required.</p>}
        {(e.phase === "RUNNING" || e.phase === "INTERRUPTED") && <p>Native outcome unresolved. Use saved-status inspection; no retry or successful completion is assumed.</p>}
        {e.phase === "FAILED" && <p role="alert">Native edit failed. {job.error?.message ?? "See the retained failure details."} No verified new version is claimed.</p>}
        {complete && e.source && e.preview && e.verification && <>
          <p>New editable PSD version {e.source.version} saved and reopened. The qualified check verified only the intended text change. Original and earlier versions remain retained.</p>
          <div className={styles.actions}><button type="button" disabled={working} onClick={() => setPreviewJob(previewJob === job.jobId ? null : job.jobId)}>{previewJob === job.jobId ? "Hide Photoshop preview" : "Show verified Photoshop preview"}</button><button type="button" disabled={locked} onClick={() => { selectSource(sourceKey(e.source!)); setNotice("New PSD version selected for follow-up. Inspect it again before preparing a separate change."); }}>Select this PSD version for follow-up</button></div>
          {/* Exact local PNG response; image optimisation would change the verified delivery route. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {previewJob === job.jobId && <img className={styles.preview} src={`${ENDPOINT}/output?${new URLSearchParams({ projectId, assetId: e.preview.assetId, version: String(e.preview.version), contentHash: e.verification.pngSha256 })}`} alt={`Verified Photoshop preview: ${p.replacementText}`} onError={() => setNotice("The verified preview could not be displayed. No replacement image or native rerun was requested.")} />}
          {e.review ? <p>Saved review: {e.review.decision === "KEEP_BOTH" ? "Keep both" : e.review.decision === "ACCEPT" ? "Accepted" : "Rejected"}. {e.review.note} All versions remain preserved.</p> : <><label>Photoshop review note (optional)<textarea value={note} maxLength={512} disabled={locked} onChange={event => setNote(event.target.value)} /></label><p id={`${jobId}-review`}>Review records your choice only. Reject keeps the original and new files; no Take is selected and no further edit is authorised.</p><div className={styles.actions}>{([ ["ACCEPT", "Accept Photoshop version"], ["REJECT", "Reject Photoshop version"], ["KEEP_BOTH", "Keep both Photoshop versions"] ] as const).map(([decision, label]) => <button key={decision} type="button" disabled={locked} aria-describedby={`${jobId}-review ${prefix}-gate`} onClick={() => void submit({ action: "review", jobId: job.jobId, proposalDigest: e.proposalDigest, decision, note })}>{label}</button>)}<button type="button" disabled={locked || !note} onClick={() => setNote("")}>Discard unsaved review note</button></div></>}
        </>}
        <details><summary>Saved identity and provenance</summary><p>Job: {job.jobId}</p><p>Source: {p.source.assetId} · version {p.source.version}</p><p>Proposal: {e.proposalDigest}</p><p>Source SHA-256: {p.psdSha256}</p>{e.rejection && <><p>Rejected at: {e.rejection.at}</p><p>Rejected request SHA-256: {e.rejection.requestKeySha256}</p><p>Exact request digest: {e.rejection.requestDigest}</p></>}{e.verification && <p>New PSD SHA-256: {e.verification.outputSha256}</p>}</details>
      </article>;
    })}</div>
  </section>;
}
