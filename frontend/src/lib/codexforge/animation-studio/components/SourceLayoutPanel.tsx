"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { SourceLayoutAssignment, SourceLayoutMode, SourceLayoutType } from "../source-layout-contract";
import type { SourceLayoutView } from "../source-layout-service.server";
import styles from "./SourceLayoutPanel.module.css";

const ENDPOINT = "/api/codexforge/animation-studio/source-layout";
const HEADERS = { "X-CodexForge-Animation-Studio": "local-operator-v1" };
const TYPES: readonly SourceLayoutType[] = ["heading", "action", "character", "character-extension", "dialogue", "parenthetical", "text", "blank", "unsupported"];
const PAGE_SIZE = 20;
const HASH = /^[a-f0-9]{64}$/u;
const bytes = (value: string) => new TextEncoder().encode(value).byteLength;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const integer = (value: unknown, max: number) => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= max;
const copy = (items: SourceLayoutAssignment[]) => items.map(item => ({ ...item }));
type Props = { projectId: string; active: boolean; disabled: boolean; sourceVersion: number; sourceSha256: string | null; onBusyChange?: (busy: boolean) => void; request?: typeof fetch };

/** Client shape/range protection only. The server owns parser, hashes, provenance and authoritative overlay validation. */
function checkedView(value: unknown, projectId: string): SourceLayoutView {
  const fail = (): never => { throw Error("Saved source layout could not be verified. Your draft is retained; nothing was repeated."); };
  if (!object(value) || value.format !== "studio-source-layout-view-v1" || !integer(value.revision, 128) || !integer(value.historyCount, 128) || value.revision !== value.historyCount || typeof value.stale !== "boolean") return fail();
  if (value.source !== null && (!object(value.source) || typeof value.source.text !== "string" || bytes(value.source.text) > 16384 || !HASH.test(String(value.source.sha256)) || !integer(value.source.sourceVersion, 128) || Number(value.source.sourceVersion) < 1)) return fail();
  if (value.current === null) { if (value.revision !== 0 || value.stale) return fail(); return value as unknown as SourceLayoutView; }
  const current = value.current;
  if (!object(current) || typeof current.originalSourceText !== "string" || bytes(current.originalSourceText) > 16384 || !object(current.layout) || !object(current.overlay)) return fail();
  const layout = current.layout, overlay = current.overlay, identity = layout.identity;
  if (layout.format !== "studio-source-layout-v1" || !HASH.test(String(layout.binding)) || !object(identity) || identity.projectId !== projectId || identity.parserVersion !== "fountain-subset-v1" || !["fountain", "text"].includes(String(identity.mode)) || !HASH.test(String(identity.sourceSha256)) || !integer(identity.sourceVersion, 128) || Number(identity.sourceVersion) < 1 || layout.sourceLength !== current.originalSourceText.length || layout.sourceBytes !== bytes(current.originalSourceText) || !Array.isArray(layout.records) || layout.records.length < 1 || layout.records.length > 16384 || !Array.isArray(layout.warnings) || layout.warnings.some(item => typeof item !== "string")) return fail();
  const records = layout.records, ids = new Set<string>(); let offset = 0, byteOffset = 0;
  for (const record of records) {
    if (!object(record) || typeof record.id !== "string" || !HASH.test(record.id) || ids.has(record.id) || !TYPES.includes(record.type as SourceLayoutType) || record.start !== offset || !integer(record.end, current.originalSourceText.length) || Number(record.end) <= offset || record.startByte !== byteOffset || !integer(record.lineStart, 16385) || Number(record.lineStart) < 1 || !integer(record.lineEnd, 16385) || Number(record.lineEnd) < Number(record.lineStart) || record.reason !== null && typeof record.reason !== "string") return fail();
    byteOffset += bytes(current.originalSourceText.slice(offset, Number(record.end))); offset = Number(record.end);
    if (record.endByte !== byteOffset) return fail(); ids.add(record.id);
  }
  if (offset !== current.originalSourceText.length || byteOffset !== layout.sourceBytes || overlay.format !== "studio-source-layout-overlay-v1" || !HASH.test(String(overlay.id)) || overlay.layoutBinding !== layout.binding || !object(overlay.identity) || Object.keys(identity).some(key => overlay.identity && (overlay.identity as Record<string, unknown>)[key] !== identity[key]) || overlay.version !== value.revision || !["draft", "reviewed"].includes(String(overlay.reviewStatus)) || !object(overlay.provenance) || !["parser-interpretation", "user-correction"].includes(String(overlay.provenance.kind)) || typeof overlay.provenance.requestedAt !== "string" || (overlay.reviewStatus === "reviewed" ? typeof overlay.provenance.reviewedAt !== "string" : overlay.provenance.reviewedAt !== null) || !Array.isArray(overlay.assignments) || overlay.assignments.length !== records.length) return fail();
  for (const [index, item] of overlay.assignments.entries()) {
    if (!object(item) || item.id !== (records[index] as Record<string, unknown>).id || !TYPES.includes(item.type as SourceLayoutType) || typeof item.groupId !== "string" || !ids.has(item.groupId) || item.speakerId !== null && (typeof item.speakerId !== "string" || !ids.has(item.speakerId)) || item.dialogueId !== null && (typeof item.dialogueId !== "string" || !ids.has(item.dialogueId))) return fail();
  }
  const source = value.source;
  const stale = !object(source) || identity.sourceVersion !== source.sourceVersion || identity.sourceSha256 !== source.sha256;
  if (value.stale !== stale || !stale && source && current.originalSourceText !== source.text) return fail();
  return value as unknown as SourceLayoutView;
}

async function responseView(response: Response, projectId: string): Promise<SourceLayoutView> {
  if (!response.body) throw Error("Source-layout response is missing.");
  const reader = response.body.getReader(), decoder = new TextDecoder("utf-8", { fatal: true }); let length = 0, text = "";
  try { for (;;) { const part = await reader.read(); if (part.done) break; length += part.value.length; if (length > 16 * 1024 * 1024) { void reader.cancel(); throw Error("Source-layout response exceeds its bound."); } text += decoder.decode(part.value, { stream: true }); } text += decoder.decode(); } finally { reader.releaseLock(); }
  const body: unknown = JSON.parse(text);
  if (!response.ok || !object(body) || body.ok !== true) {
    if (object(body) && object(body.error) && /^PLAN_LAYOUT_[A-Z_]+$/u.test(String(body.error.code)) && typeof body.error.message === "string" && body.error.message.length <= 600 && !/[\r\n\t]|(?:[a-z]:[\\/]|\\\\|https?:\/\/)/iu.test(body.error.message)) throw Error(body.error.message);
    throw Error("Source-layout action was not confirmed. Refresh saved status before any further action.");
  }
  return checkedView(body.result, projectId);
}

export function SourceLayoutPanel({ projectId, active, disabled, sourceVersion, sourceSha256, onBusyChange, request = fetch }: Props) {
  const [open, setOpen] = useState(false), [view, setView] = useState<SourceLayoutView | null>(null);
  const [assignments, setAssignments] = useState<SourceLayoutAssignment[]>([]), [mode, setMode] = useState<SourceLayoutMode>("text");
  const [busy, setBusy] = useState(false), [uncertain, setUncertain] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [acknowledged, setAcknowledged] = useState(false), [selected, setSelected] = useState(0), [page, setPage] = useState(0);
  const operation = useRef<AbortController | null>(null), mounted = useRef(false), currentProject = useRef(projectId), loaded = useRef<string | null>(null);
  const callback = useRef(onBusyChange); callback.current = onBusyChange;
  const current = view?.current, sourceToken = `${projectId}:${sourceVersion}:${sourceSha256 || "none"}`;
  const incompatibleDraft = !!current && (assignments.length !== current.layout.records.length || assignments.some((item, index) => item.id !== current.layout.records[index]?.id));
  const displayedAssignments = incompatibleDraft ? current!.overlay.assignments : assignments;
  const dirty = !!current && JSON.stringify(assignments) !== JSON.stringify(current.overlay.assignments);
  const modeDirty = !!current && mode !== current.layout.identity.mode;
  const guard = busy || uncertain || dirty || modeDirty || acknowledged;
  const guardRef = useRef(guard); guardRef.current = guard;
  const scopeMismatch = currentProject.current !== projectId;
  const locked = disabled || !active || !open || busy || uncertain || scopeMismatch || incompatibleDraft;
  const sourceMatches = !!view?.source && view.source.sourceVersion === sourceVersion && view.source.sha256 === sourceSha256;
  const canInterpret = !locked && !!view?.source && sourceMatches && !dirty && !acknowledged && view.revision < 128;
  const canSave = !locked && !!current && sourceMatches && !view?.stale && !modeDirty && view!.revision < 128;
  const selectedRecord = current?.layout.records[selected], selectedAssignment = displayedAssignments[selected];
  const pages = Math.max(1, Math.ceil((current?.layout.records.length || 0) / PAGE_SIZE));
  const prefix = `source-layout-${projectId}`;
  const reason = scopeMismatch ? "Return to the original project; this draft cannot be retargeted." : disabled ? "Resolve the other Studio drafts or requests first." : busy ? "One explicit layout request is in progress; no automatic retry." : uncertain ? "The last outcome is uncertain. Your correction draft is retained. Refresh saved layout explicitly; do not repeat the operation." : incompatibleDraft ? "The saved interpretation now has different source record IDs. Your incompatible draft is preserved separately, not attached to the current records. Explicitly discard the local draft before correcting or saving this layout." : !view ? "Open or refresh saved layout first." : !sourceMatches ? "Save a script and refresh its current source binding first." : view.stale ? "The source changed. Prior layout approval is stale and cannot transfer. Create a new interpretation explicitly." : modeDirty ? "Mode changed. Discard correction drafts before creating a new interpretation in this mode." : view.revision >= 128 ? "Layout history is full; nothing has been deleted." : "Review concerns document layout only, not complete story meaning, AI planning or execution.";

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; operation.current?.abort(); callback.current?.(false); }; }, []);
  useEffect(() => { callback.current?.(guard); }, [guard]);
  useEffect(() => { if (!guard) return; const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; }; window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn); }, [guard]);
  const refresh = useCallback(async (replaceDraft = false) => {
    if (!active || !open || operation.current || currentProject.current !== projectId) return;
    const controller = new AbortController(); operation.current = controller; setBusy(true); setError("");
    const timer = window.setTimeout(() => controller.abort(), 20_000);
    try {
      const next = await responseView(await request(`${ENDPOINT}?${new URLSearchParams({ projectId })}`, { cache: "no-store", credentials: "same-origin", redirect: "error", headers: HEADERS, signal: controller.signal }), projectId);
      if (!mounted.current || controller.signal.aborted) return;
      setView(next); setUncertain(false); loaded.current = sourceToken;
      if (replaceDraft) { setAssignments(copy(next.current?.overlay.assignments || [])); setMode(next.current?.layout.identity.mode || "text"); setAcknowledged(false); setSelected(0); setPage(0); }
      else { setSelected(0); setPage(0); }
      setNotice(replaceDraft ? "Saved source layout loaded. No model request was made." : "Saved status checked; your local correction draft has not been replaced. Compare or discard it explicitly before saving.");
    } catch (failure) { if (mounted.current) { setError(failure instanceof Error ? failure.message : "Saved layout could not be verified."); setUncertain(true); } }
    finally { window.clearTimeout(timer); if (operation.current === controller) operation.current = null; if (mounted.current) setBusy(false); }
  }, [active, open, projectId, request, sourceToken]);
  useEffect(() => {
    if (!active || !open) return;
    if (currentProject.current !== projectId) { if (guardRef.current) return; currentProject.current = projectId; loaded.current = null; setView(null); setAssignments([]); setAcknowledged(false); }
    if (loaded.current !== sourceToken && !guardRef.current) { loaded.current = sourceToken; void refresh(true); }
  }, [active, open, projectId, sourceToken, refresh]);

  async function submit(action: "interpret" | "save", reviewStatus: "draft" | "reviewed" = "draft") {
    if (operation.current || !view?.source || (action === "interpret" ? !canInterpret : !canSave || reviewStatus === "reviewed" && !acknowledged)) return;
    const body = { action, projectId, expectedRevision: view.revision, sourceVersion: view.source.sourceVersion, sourceSha256: view.source.sha256, requestedAt: new Date().toISOString(), ...(action === "interpret" ? { mode } : { assignments, reviewStatus }) };
    const serialized = JSON.stringify(body);
    if (bytes(serialized) > 8 * 1024 * 1024) { setError("The complete correction overlay exceeds its bound; nothing was shortened or submitted."); return; }
    const controller = new AbortController(); operation.current = controller; setBusy(true); setError(""); setNotice("");
    const timer = window.setTimeout(() => controller.abort(), 20_000);
    try {
      const next = await responseView(await request(ENDPOINT, { method: "POST", cache: "no-store", credentials: "same-origin", redirect: "error", headers: { ...HEADERS, "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() }, body: serialized, signal: controller.signal }), projectId);
      if (!mounted.current || controller.signal.aborted) return;
      setView(next); setAssignments(copy(next.current?.overlay.assignments || [])); setMode(next.current?.layout.identity.mode || mode); setAcknowledged(false); setUncertain(false);
      if (action === "interpret") { setSelected(0); setPage(0); }
      setNotice(action === "interpret" ? "Source-format interpretation saved as a draft. Review it; no AI was used." : `Layout ${reviewStatus} saved with provenance. Original text unchanged; no inference or execution authorised.`);
    } catch (failure) { if (mounted.current) { setError(`${failure instanceof Error ? failure.message : "Layout action was not confirmed."} Your draft is retained. Refresh saved status before any further action; nothing is automatically retried.`); setUncertain(true); } }
    finally { window.clearTimeout(timer); if (operation.current === controller) operation.current = null; if (mounted.current) setBusy(false); }
  }
  function change(patch: Partial<SourceLayoutAssignment>) { if (!canSave || !selectedAssignment) return; setAssignments(items => items.map((item, index) => index === selected ? { ...item, ...patch } : item)); setAcknowledged(false); }
  function group(joinPrevious: boolean) {
    if (!canSave || !selectedAssignment || joinPrevious && selected === 0) return;
    const oldGroup = selectedAssignment.groupId, newGroup = joinPrevious ? assignments[selected - 1].groupId : selectedAssignment.id;
    setAssignments(items => { let inRange = true; return items.map((item, index) => { if (index < selected) return item; if (item.groupId !== oldGroup) inRange = false; return inRange ? { ...item, groupId: newGroup } : item; }); }); setAcknowledged(false);
  }
  const label = (id: string | null) => { if (id === null || !current) return "None"; const index = current.layout.records.findIndex(record => record.id === id), record = current.layout.records[index]; return record ? `Record ${index + 1}: ${current.originalSourceText.slice(record.start, record.end).replace(/\r\n|\r|\n/gu, " ↵ ").slice(0, 80)}` : "Unavailable source reference"; };
  const recordNumber = (id: string) => (current?.layout.records.findIndex(record => record.id === id) ?? -1) + 1;

  return <section className={styles.panel} aria-labelledby={`${prefix}-heading`}>
    <header className={styles.header}><div><h4 id={`${prefix}-heading`} tabIndex={-1}>Source layout &amp; review</h4><p className={styles.note}>Document formatting, not AI planning. Original script remains unchanged.</p></div><button type="button" disabled={!active || disabled || guard || scopeMismatch} onClick={() => setOpen(value => !value)}>{open ? "Close source layout" : "Open source layout"}</button></header>
    {open && <>
      <p className={styles.notice}>Choose how to interpret the full saved document. Ordinary text never becomes a screenplay merely because it contains uppercase lines. No model allowance is used.</p>
      <p id={`${prefix}-reason`} className={styles.note}>{reason}</p>
      <div className={styles.buttons}><button type="button" disabled={busy || !active || scopeMismatch} onClick={() => void refresh(!dirty && !modeDirty && !acknowledged)}>Refresh saved layout</button><button type="button" disabled={!current || busy || !(dirty || modeDirty || acknowledged)} onClick={() => { if (!current || busy) return; setAssignments(copy(current.overlay.assignments)); setMode(current.layout.identity.mode); setAcknowledged(false); setError(""); }}>Discard local layout changes</button></div>
      {error && <p className={styles.error} role="alert">{error}</p>}{notice && <p className={styles.status} role="status">{notice}</p>}
      {incompatibleDraft && <section className={styles.warning} aria-label="Incompatible local layout draft"><p role="alert">{reason}</p><p>The ordered records and inspector below show the current saved overlay only. No draft has been remapped, rebased or discarded.</p><details><summary>Preserved incompatible draft details</summary><p>{assignments.length} local assignment records remain in browser memory. Showing the first {Math.min(assignments.length, PAGE_SIZE)} IDs and correction values without associating them with the current source. All remaining assignments are retained unchanged.</p><pre className={styles.exact}>{JSON.stringify(assignments.slice(0, PAGE_SIZE), null, 2)}</pre></details></section>}
      <section className={styles.block}><label htmlFor={`${prefix}-mode`}>Source interpretation mode<select id={`${prefix}-mode`} aria-label="Source interpretation mode" value={mode} disabled={locked || dirty || acknowledged} onChange={event => { if (!locked && !dirty && !acknowledged) setMode(event.target.value as SourceLayoutMode); }}><option value="text">Ordinary text</option><option value="fountain">Supported Fountain screenplay subset</option></select></label><p className={styles.note}>Mode is saved with each layout version. Filename alone never chooses it.</p><button type="button" disabled={!canInterpret} aria-describedby={`${prefix}-reason`} onClick={() => void submit("interpret")}>{current ? "Create new layout interpretation" : "Create layout from saved script"}</button>
        <details><summary>Supported format and limits</summary><p>Full saved source up to 16 KiB, independent of AI request chunks. Fountain subset: scene headings, action, character cues, inline character extensions, dialogue and standalone parentheticals; forced heading/action/character markers are supported by the declared parser.</p><p>Notes, comments, title material and other unsupported syntax stay visible and source-linked. Ambiguity is not always detectable. Corrections are your interpretation, not rewritten source or proof of story understanding.</p></details>
      </section>
      {current && <>
        <section className={styles.block}><h5>Saved layout identity</h5><p>Mode: {current.layout.identity.mode === "text" ? "Ordinary text" : "Fountain subset"} · source version {current.layout.identity.sourceVersion} · layout version {current.overlay.version} · {current.overlay.reviewStatus}{view?.stale ? " — STALE, approval not current" : ""}</p><p className={styles.note}>Parser {current.layout.identity.parserVersion}. {current.layout.sourceBytes} original UTF-8 bytes; {current.layout.records.length} ordered records. {view?.historyCount} retained layout versions.</p><p className={styles.note}>Provenance: {current.overlay.provenance.kind} · saved {current.overlay.provenance.requestedAt}{current.overlay.provenance.reviewedAt ? ` · explicitly reviewed ${current.overlay.provenance.reviewedAt}` : " · not reviewed"}.</p>
          {view?.stale && <p className={styles.warning}>This layout addresses the previous source version shown below. New source text has not been substituted into its IDs. Prior review cannot approve the new source.</p>}
          {current.layout.warnings.length > 0 && <ul>{current.layout.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
          <details><summary>Exact source bound to this layout</summary><pre className={styles.exact}>{current.originalSourceText}</pre></details>
        </section>
        <section className={styles.block} aria-label="Ordered source layout"><h5>Ordered source records</h5><p className={styles.note}>Showing {Math.min(page * PAGE_SIZE + 1, current.layout.records.length)}–{Math.min((page + 1) * PAGE_SIZE, current.layout.records.length)} of {current.layout.records.length}. All records remain in the saved layout and correction overlay; pagination never truncates the document.</p><div className={styles.paging}><button type="button" disabled={page === 0} onClick={() => setPage(value => Math.max(0, value - 1))}>Previous records</button><button type="button" disabled={page + 1 >= pages} onClick={() => setPage(value => Math.min(pages - 1, value + 1))}>Next records</button></div>
          <ol className={styles.records} start={page * PAGE_SIZE + 1}>{current.layout.records.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((record, offset) => { const index = page * PAGE_SIZE + offset, effective = displayedAssignments[index]; return <li key={record.id} className={`${styles.record} ${selected === index ? styles.selected : ""}`}><button type="button" aria-pressed={selected === index} onClick={() => setSelected(index)}>Inspect record {index + 1} · {effective.type} · line {record.lineStart}</button><blockquote className={styles.exact}>{current.originalSourceText.slice(record.start, record.end)}</blockquote><p className={styles.note}>Parser: {record.type} · overlay: {effective.type} · group begins at record {recordNumber(effective.groupId)}. Original UTF-16 [{record.start}, {record.end}); UTF-8 bytes [{record.startByte}, {record.endByte}).</p>{record.reason && <p className={styles.warning}>{record.reason} Original interpretation remains recorded even after correction.</p>}</li>; })}</ol>
        </section>
        {selectedRecord && selectedAssignment && <section className={styles.inspector} aria-label="Source layout correction inspector"><h5>Correction overlay · record {selected + 1}</h5><blockquote className={styles.exact}>{current.originalSourceText.slice(selectedRecord.start, selectedRecord.end)}</blockquote><div className={styles.comparison}><div><strong>Original format interpretation</strong><p>{selectedRecord.type} · group {recordNumber(selectedRecord.groupId)}</p><p>Speaker: {label(selectedRecord.speakerId)}</p><p>Dialogue: {label(selectedRecord.dialogueId)}</p></div><div><strong>{incompatibleDraft ? "Current saved overlay (read-only)" : "Your current overlay"}</strong><p>{selectedAssignment.type} · group {recordNumber(selectedAssignment.groupId)}</p><p>Speaker: {label(selectedAssignment.speakerId)}</p><p>Dialogue: {label(selectedAssignment.dialogueId)}</p></div></div>
          <label>Correct element type<select aria-label="Correct element type" value={selectedAssignment.type} disabled={!canSave} onChange={event => change({ type: event.target.value as SourceLayoutType })}>{TYPES.map(type => <option key={type} value={type}>{type}</option>)}</select></label>
          <p className={styles.note}>Type changes do not silently repair associations. Set relevant links explicitly. The server checks complete groups and associations before saving; invalid drafts remain local.</p>
          <div className={styles.buttons}><button type="button" disabled={!canSave || selected === 0 || selectedAssignment.groupId === assignments[selected - 1]?.groupId} onClick={() => group(true)}>Join previous group</button><button type="button" disabled={!canSave || selectedAssignment.groupId === selectedAssignment.id} onClick={() => group(false)}>Start separate group here</button></div>
          <label>Explicit character association<select aria-label="Explicit character association" value={selectedAssignment.speakerId || ""} disabled={!canSave} onChange={event => change({ speakerId: event.target.value || null })}><option value="">None</option>{displayedAssignments.filter(item => item.type === "character" && item.id !== selectedAssignment.id).map(item => <option key={item.id} value={item.id}>{label(item.id)}</option>)}</select></label>
          <label>Explicit dialogue association<select aria-label="Explicit dialogue association" value={selectedAssignment.dialogueId || ""} disabled={!canSave} onChange={event => change({ dialogueId: event.target.value || null })}><option value="">None</option>{displayedAssignments.filter(item => item.type === "dialogue" && item.id !== selectedAssignment.id).map(item => <option key={item.id} value={item.id}>{label(item.id)}</option>)}</select></label>
        </section>}
        <section className={styles.block}><h5>Save and review the layout</h5><p id={`${prefix}-review`} className={styles.note}>{reason} A reviewed layout is a version-bound production decision about structure; it does not approve AI suggestions or execute tools.</p><label className={styles.check}><input type="checkbox" aria-label="Confirm source layout review" aria-describedby={`${prefix}-review`} checked={acknowledged} disabled={!canSave || current.overlay.reviewStatus === "reviewed" && !dirty} onChange={event => { if (canSave) setAcknowledged(event.target.checked); }}/><span>I reviewed the whole source layout, supported/unsupported material, grouping and explicit speaker/dialogue links. This is not a claim of complete story understanding.</span></label><div className={styles.buttons}><button type="button" disabled={!canSave || !dirty} aria-describedby={`${prefix}-review`} onClick={() => void submit("save", "draft")}>Save correction draft</button><button type="button" disabled={!canSave || !acknowledged || current.overlay.reviewStatus === "reviewed" && !dirty} aria-describedby={`${prefix}-review`} onClick={() => void submit("save", "reviewed")}>Save reviewed layout</button></div><p className={styles.note}>{dirty ? "Unsaved correction overlay." : "No unsaved corrections."} Saved decisions reopen without inference. Suggestions and historical AI proposal states are not changed.</p></section>
      </>}
    </>}
  </section>;
}
