"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ProductionPlanChoiceGroup, ProductionPlanContinuity, ProductionPlanContinuityOrigin, ProductionPlanModelResponse, ProductionPlanRecord } from "../production-plan-contract";
import { resolveSourceBreakdown, validateSourceBreakdownResponse, type SourceBreakdownResponse } from "../production-plan-breakdown";
import type { StudioChatAiStatus } from "../studio-chat-contract";
import { SourceLayoutPanel } from "./SourceLayoutPanel";
import styles from "./ProductionPlanPanel.module.css";

const ENDPOINT = "/api/codexforge/animation-studio/production-plan";
const HEADERS = { "X-CodexForge-Animation-Studio": "local-operator-v1" };
const HASH = /^[a-f0-9]{64}$/u;
const DEFAULT_INSTRUCTION = "Account for context, actions and dialogue in source order. Keep direction and negatives. Link optional creative choices to their source requirements.";
const CATEGORIES = ["character", "environment", "prop", "rule"] as const;
const GROUPS = ["characters", "environments", "props", "beats", "risks"] as const;
type View = { projectId: string; projectName: string; projectDigest: string; record: ProductionPlanRecord; ai: StudioChatAiStatus; staleSections: number[] };
type ScriptDraft = { fileName: string; title: string; text: string };
type Props = { projectId: string; disabled: boolean; active: boolean; scenePlanningTarget?: string; onBusyChange?: (busy: boolean) => void; request?: typeof fetch };
class PlanningReplyError extends Error {}
const EMPTY_SCRIPT: ScriptDraft = { fileName: "script.txt", title: "Untitled script", text: "" };
const bytes = (value: string) => new TextEncoder().encode(value).byteLength;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const plain = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);
const unicode = (value: string) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value);
const scriptDraft = (view: View | null): ScriptDraft => view?.record.source ? { fileName: view.record.source.fileName, title: view.record.source.title, text: view.record.source.text } : { ...EMPTY_SCRIPT };
const continuitySize = (entries: ProductionPlanContinuity[]) => entries.reduce((total, entry) => total + bytes(entry.category) + bytes(entry.name) + bytes(entry.fact), 0);
function scriptError(draft: ScriptDraft): string {
  if (!draft.title.trim() || draft.title !== draft.title.trim() || !plain(draft.title, 64) || bytes(draft.title) > 64 || !unicode(draft.title) || /[\r\n\t]/u.test(draft.title)) return "Use a script title of 1–64 UTF-8 bytes, without surrounding whitespace.";
  if (!plain(draft.fileName, 128) || /[\\/:<>"|?*]/u.test(draft.fileName) || !/\.(txt|md|fountain)$/iu.test(draft.fileName) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./iu.test(draft.fileName)) return "Choose a .txt, .md or .fountain filename, not a path.";
  if (!draft.text.trim() || bytes(draft.text) > 16_384 || !plain(draft.text, 16_384) || !unicode(draft.text) || /[\ufeff\ufffd]/u.test(draft.text)) return "Use nonempty UTF-8 script text, at most 16 KiB, without invalid encoding or control characters.";
  return "";
}
function continuityError(entries: ProductionPlanContinuity[]): string {
  if (entries.length > 4 || continuitySize(entries) > 384) return "Use at most four continuity facts and 384 UTF-8 bytes total (category, name and fact).";
  if (entries.some(entry => !CATEGORIES.includes(entry.category) || !entry.name.trim() || entry.name !== entry.name.trim() || !plain(entry.name, 32) || !entry.fact.trim() || entry.fact !== entry.fact.trim() || !plain(entry.fact, 160) || /[\r\n\t]/u.test(entry.name + entry.fact) || !unicode(entry.name + entry.fact))) return "Give each fact a name (up to 32 characters) and one-line fact (up to 160 characters), without surrounding whitespace.";
  return "";
}
function originText(origin: ProductionPlanContinuityOrigin): string {
  return origin.kind === "user-supplied" ? `User-supplied · saved at revision ${origin.savedRevision}` : `User-approved production choice · saved at revision ${origin.savedRevision} · approved plan revision ${origin.approvedPlanRevision}, section ${origin.sectionIndex + 1}, ${origin.group} item ${origin.index + 1}. Not a script fact.`;
}
function choiceFact(item: SourceBreakdownResponse["suggestions"][number]): ProductionPlanContinuity {
  return { category: item.category === "beat" || item.category === "risk" ? "rule" : item.category, name: item.name, fact: item.text };
}
/** The server owns hashes and authoritative validation. Validate actionable scope
 * and citations here without importing server-only crypto into the browser. */
function verifyView(value: unknown, projectId: string): View {
  const invalid = () => { throw Error("Saved planning state could not be verified for this project. No action was repeated."); };
  if (!object(value) || value.projectId !== projectId || !plain(value.projectName, 256) || !HASH.test(String(value.projectDigest)) || !object(value.record) || !object(value.ai) || !Array.isArray(value.staleSections)) return invalid();
  const record = value.record, ai = value.ai;
  if (!["studio-production-plan-v1", "studio-production-plan-v2", "studio-production-plan-v3"].includes(String(record.format)) || record.projectId !== projectId || !Number.isSafeInteger(record.revision) || Number(record.revision) < 0 || Number(record.revision) > 128 || record.previousHash !== null && !HASH.test(String(record.previousHash)) || !Array.isArray(record.continuity) || !Array.isArray(record.sectionPlans) || record.sectionPlans.length > 64 || !Array.isArray(record.receipts) || record.receipts.length > 128 || record.lastError !== null && !plain(record.lastError, 1000)) return invalid();
  if (record.continuity.some(entry => !object(entry) || !CATEGORIES.includes(entry.category as ProductionPlanContinuity["category"]) || typeof entry.name !== "string" || typeof entry.fact !== "string") || continuityError(record.continuity as ProductionPlanContinuity[])) return invalid();
  const savedContinuity = record.continuity as ProductionPlanContinuity[];
  const versioned = record.format !== "studio-production-plan-v1";
  const sourceBreakdown = record.format === "studio-production-plan-v3";
  const version = (item: unknown) => Number.isSafeInteger(item) && Number(item) >= 0 && Number(item) <= Number(record.revision);
  const originValid = (item: unknown): boolean => object(item) && Number.isSafeInteger(item.savedRevision) && Number(item.savedRevision) > 0 && Number(item.savedRevision) <= Number(record.revision) && (item.kind === "user-supplied" || item.kind === "approved-choice" && Number.isSafeInteger(item.approvedPlanRevision) && Number(item.approvedPlanRevision) > 0 && Number(item.approvedPlanRevision) < Number(item.savedRevision) && Number.isSafeInteger(item.sectionIndex) && Number(item.sectionIndex) >= 0 && Number(item.sectionIndex) < 64 && HASH.test(String(item.proposalDigest)) && (sourceBreakdown ? item.group === "suggestions" : GROUPS.includes(item.group as typeof GROUPS[number])) && Number.isSafeInteger(item.index) && Number(item.index) >= 0 && Number(item.index) < 3);
  if (versioned && (!version(record.sourceVersion) || !version(record.continuityVersion) || record.source !== null && Number(record.sourceVersion) < 1 || !Array.isArray(record.continuityOrigins) || record.continuityOrigins.length !== record.continuity.length || !record.continuityOrigins.every(originValid))) return invalid();
  const sections = new Map<number, Set<number>>();
  if (record.source !== null) {
    const source = record.source;
    if (!object(source) || typeof source.fileName !== "string" || typeof source.title !== "string" || typeof source.text !== "string" || scriptError(source as ScriptDraft) || !HASH.test(String(source.sha256)) || !Array.isArray(source.sections) || source.sections.length > 64 || (source.planningCapacityExceeded === true ? source.sections.length !== 0 : source.sections.length < 1) || source.planningCapacityExceeded !== undefined && source.planningCapacityExceeded !== true) return invalid();
    const originalLines = source.text.split(/\r\n|\r|\n/u), reconstructed = new Map<number, string>(); let previousLine = 0;
    for (const [index, section] of source.sections.entries()) {
      if (!object(section) || section.index !== index || !Array.isArray(section.lines) || section.lines.length < 1 || section.lines.length > 8 || section.lines.some(line => !object(line) || !Number.isSafeInteger(line.n) || Number(line.n) < 1 || !plain(line.text, 256)) || section.lines.reduce((sum, line) => sum + bytes(line.text), 0) > 256) return invalid();
      sections.set(index, new Set(section.lines.map(line => line.n)));
      for (const line of section.lines) {
        if (line.n < previousLine || line.n > originalLines.length || line.n > previousLine + 1) return invalid();
        reconstructed.set(line.n, (reconstructed.get(line.n) || "") + line.text); previousLine = line.n;
      }
    }
    if (source.planningCapacityExceeded !== true && originalLines.some((line, index) => reconstructed.get(index + 1) !== line)) return invalid();
  }
  if (value.staleSections.some(index => !Number.isSafeInteger(index) || !sections.has(Number(index))) || new Set(value.staleSections).size !== value.staleSections.length) return invalid();
  const planSections = new Set<number>();
  for (const plan of record.sectionPlans) {
    if (!object(plan) || !Number.isSafeInteger(plan.sectionIndex) || !sections.has(Number(plan.sectionIndex)) || planSections.has(Number(plan.sectionIndex)) || !HASH.test(String(plan.contextDigest)) || !HASH.test(String(plan.proposalDigest)) || !HASH.test(String(plan.requestId)) || !["pending", "accepted", "rejected"].includes(String(plan.review)) || !object(plan.provenance)) return invalid();
    planSections.add(Number(plan.sectionIndex));
    const response = versioned ? plan.interpretation : plan.response;
    if (!object(response)) return invalid();
    if (versioned) {
      const evidence = plan.evidence, source = record.source;
      if (!object(evidence) || !HASH.test(String(evidence.projectDigest)) || !object(evidence.source) || !object(evidence.continuity) || !object(source) || !Array.isArray(source.sections) || !version(evidence.continuity.version) || Number(evidence.continuity.version) > Number(record.continuityVersion) || !Array.isArray(evidence.continuity.entries) || !Array.isArray(evidence.source.entries) || evidence.source.sha256 !== source.sha256 || evidence.source.version !== record.sourceVersion || evidence.source.sectionIndex !== plan.sectionIndex || (plan.review === "pending" ? plan.reviewRevision !== null : !Number.isSafeInteger(plan.reviewRevision) || Number(plan.reviewRevision) < 1 || Number(plan.reviewRevision) > Number(record.revision))) return invalid();
      const original = source.sections[Number(plan.sectionIndex)] as { lines: { n: number; text: string }[] };
      if (evidence.source.entries.length !== original.lines.length || evidence.source.entries.some((entry, index) => !object(entry) || entry.index !== index || entry.n !== original.lines[index].n || entry.text !== original.lines[index].text)) return invalid();
      if (evidence.continuity.entries.length > 4 || evidence.continuity.entries.some((entry, index) => !object(entry) || entry.index !== index || !originValid(entry.origin) || !CATEGORIES.includes(entry.category as ProductionPlanContinuity["category"]) || typeof entry.name !== "string" || typeof entry.fact !== "string") || continuityError(evidence.continuity.entries as ProductionPlanContinuity[])) return invalid();
      if (evidence.continuity.version === record.continuityVersion) {
        if (evidence.continuity.entries.length !== record.continuity.length || evidence.continuity.entries.some((entry, index) => {
          const saved = savedContinuity[index], origin = (record.continuityOrigins as Record<string, unknown>[])[index], snapshot = entry as Record<string, unknown>;
          return snapshot.category !== saved.category || snapshot.name !== saved.name || snapshot.fact !== saved.fact || Object.keys(origin).some(key => (snapshot.origin as Record<string, unknown>)[key] !== origin[key]);
        })) return invalid();
      } else if (!value.staleSections.includes(plan.sectionIndex)) return invalid();
      if (evidence.projectDigest !== value.projectDigest && !value.staleSections.includes(plan.sectionIndex)) return invalid();
    }
    if (sourceBreakdown) {
      const source = record.source as { sections: { lines: { n: number; text: string }[] }[] };
      try { validateSourceBreakdownResponse(response, source.sections[Number(plan.sectionIndex)].lines); } catch { return invalid(); }
    } else {
      if (!["plan", "clarification"].includes(String(response.kind)) || !plain(response.summary, 160)) return invalid();
      for (const [key, maximum] of [["characters", 2], ["environments", 1], ["props", 2], ["beats", 3], ["risks", 2]] as const) {
        const items = response[key];
        if (!Array.isArray(items) || items.length > maximum || items.some(item => !object(item) || item.line !== null && (!Number.isSafeInteger(item.line) || !sections.get(Number(plan.sectionIndex))!.has(Number(item.line))) || (key === "beats" || key === "risks" ? !plain(item.text, 80) : !plain(item.name, 32) || !plain(item.detail, 80)))) return invalid();
      }
    }
    const provenance = plan.provenance;
    if (!plain(provenance.model, 128) || !plain(provenance.adapterId, 128) || ["modelDigest", "requestDigest", "responseDigest"].some(key => !HASH.test(String(provenance[key])))) return invalid();
  }
  if (record.pending !== null && (!object(record.pending) || !Number.isSafeInteger(record.pending.sectionIndex) || !sections.has(Number(record.pending.sectionIndex)) || !HASH.test(String(record.pending.requestId)) || !HASH.test(String(record.pending.contextDigest)) || !plain(record.pending.sessionId, 160))) return invalid();
  if (typeof ai.configured !== "boolean" || typeof ai.available !== "boolean" || ai.model !== null && !plain(ai.model, 128) || ai.reason !== null && !plain(ai.reason, 1000) || !object(ai.policy) || !["unconfigured", "ready", "busy", "exhausted", "recovery-required", "unavailable"].includes(String(ai.policy.state))) return invalid();
  const policy = ai.policy, unknown = policy.used === null && policy.remaining === null;
  if (unknown && policy.maximum !== null && (!Number.isSafeInteger(policy.maximum) || Number(policy.maximum) < 1) || !unknown && (!Number.isSafeInteger(policy.maximum) || Number(policy.maximum) < 1 || !Number.isSafeInteger(policy.used) || Number(policy.used) < 0 || Number(policy.used) > Number(policy.maximum) || policy.remaining !== Number(policy.maximum) - Number(policy.used)) || policy.reason !== null && !plain(policy.reason, 1000)) return invalid();
  return value as unknown as View;
}
async function readView(response: Response, projectId: string): Promise<View> {
  if (!response.body) throw Error("Saved planning response is missing.");
  const reader = response.body.getReader(), decoder = new TextDecoder("utf-8", { fatal: true }); let size = 0, text = "";
  try { while (true) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > 262_144) { void reader.cancel(); throw Error("Saved planning response exceeds its bound."); } text += decoder.decode(part.value, { stream: true }); } text += decoder.decode(); } finally { reader.releaseLock(); }
  const value: unknown = JSON.parse(text);
  if (!response.ok || !object(value) || value.ok !== true) {
    if (object(value) && object(value.error) && /^PLAN_[A-Z_]+$/u.test(String(value.error.code)) && plain(value.error.message, 600) && !/[\r\n\t]|(?:[a-z]:[\\/]|\\\\|https?:\/\/|(?:^|\s)\/[a-z])/iu.test(value.error.message)) throw new PlanningReplyError(value.error.message);
    throw Error("The planning request was not confirmed. Refresh saved status before any further action.");
  }
  return verifyView(value.result, projectId);
}

export function ProductionPlanPanel({ projectId, disabled, active, scenePlanningTarget, onBusyChange, request = fetch }: Props) {
  const [view, setView] = useState<View | null>(null), [draft, setDraft] = useState<ScriptDraft>({ ...EMPTY_SCRIPT });
  const [continuity, setContinuity] = useState<ProductionPlanContinuity[]>([]), [instruction, setInstruction] = useState("");
  const [sectionIndex, setSectionIndex] = useState(0), [approval, setApproval] = useState<string | null>(null);
  const [choiceApproval, setChoiceApproval] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [reading, setReading] = useState(false), [fileReading, setFileReading] = useState(false);
  const [layoutGuard, setLayoutGuard] = useState(false);
  const [uncertain, setUncertain] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const mounted = useRef(false), operation = useRef<AbortController | null>(null), currentProject = useRef(projectId), loaded = useRef<string | null>(null), fileToken = useRef(0), fileLock = useRef(false);
  const localDraft = JSON.stringify(draft) !== JSON.stringify(scriptDraft(view));
  const continuityDraft = JSON.stringify(continuity) !== JSON.stringify(view?.record.continuity || []);
  const pendingReview = !!view?.record.sectionPlans.some(plan => plan.review === "pending");
  // Durable pending records and saved proposals are safe to leave. Keep their
  // planning controls locked below, but only local work/drafts/uncertainty may
  // block unrelated parent navigation. Loading evidence is not owning a job.
  const guard = busy || reading || fileReading || localDraft || continuityDraft || !!instruction || uncertain || layoutGuard;
  const guardRef = useRef(guard); guardRef.current = guard;
  const busyCallback = useRef(onBusyChange); busyCallback.current = onBusyChange;
  const scopeMismatch = currentProject.current !== projectId || !!view && view.projectId !== projectId;
  const section = view?.record.source?.sections.find(item => item.index === sectionIndex);
  const plan = view?.record.sectionPlans.find(item => item.sectionIndex === sectionIndex);
  const versionedRecord = view && view.record.format !== "studio-production-plan-v1" ? view.record : null;
  const legacy = !!view && view.record.format !== "studio-production-plan-v3";
  const versionedPlan = plan && "interpretation" in plan ? plan : null;
  const interpretation = versionedPlan?.interpretation || (plan && "response" in plan ? plan.response : null);
  const breakdown = interpretation && "format" in interpretation && interpretation.format === "source-breakdown-v1" ? interpretation : null;
  const historical = interpretation && !breakdown ? interpretation as ProductionPlanModelResponse : null;
  const accounting = breakdown && section ? resolveSourceBreakdown(breakdown, section.lines) : null;
  const stale = view?.staleSections.includes(sectionIndex) || false;
  const parentLocked = disabled || !active || busy || reading || fileReading || uncertain || scopeMismatch || !view || !!view.record.pending || legacy;
  const locked = parentLocked || layoutGuard;
  const sourceIssue = scriptError(draft), continuityIssue = continuityError(continuity);
  const instructionIssue = bytes(instruction.trim()) > 160 || !plain(instruction, 160) || !unicode(instruction) || /[\r\n\t]/u.test(instruction) ? "Use one line of instructions, at most 160 UTF-8 bytes." : "";
  const planDisabledReason = scopeMismatch ? "Return to the original project; this draft cannot be retargeted."
    : !active ? "Open this planning panel before requesting a breakdown."
    : disabled ? "Resolve the other active Studio work before requesting a breakdown."
    : busy ? "This explicit request is still running. No second request or automatic retry is allowed."
    : reading ? "Wait for the saved planning status to finish loading."
    : fileReading ? "Wait for the local script preview to finish loading."
    : uncertain ? "The last request outcome is uncertain. Refresh saved status explicitly before another action."
    : !view ? "Saved planning status is not confirmed. Refresh saved status before requesting a breakdown."
    : legacy ? "This legacy planning document is read-only. Its saved source, notes and review history are preserved; no migration or replacement is available here."
    : view.record.pending ? "A saved request has no confirmed outcome. Planning stays blocked; refresh saved status explicitly. You can leave this panel."
    : localDraft ? `Save or discard the script draft before requesting a breakdown. ${sourceIssue}`.trim()
    : continuityDraft ? `Save or discard continuity changes before requesting a breakdown. ${continuityIssue}`.trim()
    : pendingReview ? "Review or reject the pending section plans before requesting another breakdown."
    : layoutGuard ? "Save or discard the source-layout draft and resolve its current request before planning."
    : !view.record.source ? "Save a script before requesting a section breakdown."
    : view.record.source.planningCapacityExceeded ? "The complete script is saved, but exceeds the existing AI section capacity. Source layout still covers the full document; no AI planning input was truncated."
    : !section?.lines.some(line => line.text.trim()) ? "The selected section has no non-whitespace script text to break down. Choose a section with content."
    : instructionIssue ? instructionIssue
    : !view.ai.configured ? view.ai.reason || "Local AI is not configured. No planning request can be made."
    : view.ai.policy.state === "exhausted" || view.ai.policy.remaining === 0 ? "The planning allowance is exhausted. No further attempt or automatic renewal is allowed."
    : view.ai.policy.state !== "ready" ? `The planning policy is ${view.ai.policy.state}. ${view.ai.policy.reason || "Refresh saved status explicitly; no attempt can be made."}`
    : !view.ai.available ? `Local AI is unavailable. ${view.ai.reason || "Refresh saved status explicitly before requesting a breakdown."}`
    : view.ai.policy.remaining === null ? "The remaining allowance is not confirmed. Refresh saved status explicitly; no attempt can be made."
    : "";
  const canPlan = !planDisabledReason;
  const canReview = !locked && !localDraft && !continuityDraft && !instruction && plan?.review === "pending";
  const reviewReason = legacy ? "Legacy planning history is read-only; it has no source-accounting approval."
    : stale ? "This proposal is out of date and cannot be accepted."
    : !canReview ? "A current pending proposal and no local drafts or active request are required."
    : !accounting?.readyForSemanticReview ? "Review is not ready: unassigned source material, unresolved requirements, missing dialogue speakers or a clarification remain. Reject this proposal before requesting another."
    : "Character accounting is not semantic completeness. Check every source requirement, its classification, action order, direction, negatives and dialogue, then confirm your review below.";
  const canAccept = canReview && !stale && !!accounting?.readyForSemanticReview;
  const prefix = `production-plan-${projectId}`;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; operation.current?.abort(); operation.current = null; loaded.current = null; fileLock.current = false; busyCallback.current?.(false); }; }, []);
  useEffect(() => { busyCallback.current?.(guard); }, [guard]);
  useEffect(() => { if (!guard) return; const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; }; window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn); }, [guard]);

  const refresh = useCallback(async (initial = false) => {
    if (!active || operation.current || fileLock.current || currentProject.current !== projectId) return;
    const controller = new AbortController(); operation.current = controller; setReading(true); setError(""); setApproval(null); setChoiceApproval(null);
    const timer = window.setTimeout(() => controller.abort(), 20_000);
    try {
      const next = await readView(await request(`${ENDPOINT}?${new URLSearchParams({ projectId })}`, { cache: "no-store", credentials: "same-origin", redirect: "error", headers: HEADERS, signal: controller.signal }), projectId);
      if (mounted.current && !controller.signal.aborted && currentProject.current === projectId) { setView(next); setUncertain(false); if (initial) { setDraft(scriptDraft(next)); setContinuity(next.record.continuity); } setNotice("Saved planning status loaded. No model request or native action was submitted."); }
    } catch { if (mounted.current && operation.current === controller) { setError("Saved planning state could not be verified. Refresh saved status explicitly; no action was repeated."); setUncertain(true); } }
    finally { window.clearTimeout(timer); if (operation.current === controller) { operation.current = null; if (mounted.current) setReading(false); } }
  }, [active, projectId, request]);
  useEffect(() => {
    if (!active) return;
    if (currentProject.current !== projectId) {
      if (guardRef.current) return;
      currentProject.current = projectId; loaded.current = null; fileToken.current++;
      setView(null); setDraft({ ...EMPTY_SCRIPT }); setContinuity([]); setInstruction(""); setApproval(null); setChoiceApproval(null); setSectionIndex(0); setNotice(""); setError("");
    }
    if (loaded.current !== projectId) { loaded.current = projectId; void refresh(true); }
  }, [active, projectId, refresh]);

  function choiceBlockedReason(group: ProductionPlanChoiceGroup, index: number): string {
    const item = group === "suggestions" ? breakdown?.suggestions[index] : undefined;
    return legacy ? "Legacy planning history is read-only; no choice can be saved."
      : !versionedPlan || !item ? "A verified versioned proposal is required."
      : plan?.review !== "accepted" ? "Accept this exact proposal before saving a production choice. Rejected and pending proposals cannot become continuity."
      : !accounting?.readyForSemanticReview ? "This breakdown has unresolved source accounting; no production choice can be saved."
      : stale ? "This proposal is out of date. Request and review a fresh proposal before saving a choice."
      : locked ? "Resolve the active request or refresh saved status before saving a choice."
      : localDraft || continuityDraft || !!instruction ? "Save or discard the local drafts before saving a choice."
      : pendingReview ? "Resolve pending proposal reviews before saving a choice."
      : continuityError([...continuity, choiceFact(item)]) || "";
  }
  async function submit(action: "import" | "continuity" | "plan" | "review" | "choice", decision?: "accepted" | "rejected", choice?: { group: ProductionPlanChoiceGroup; index: number }) {
    if (locked || operation.current || fileLock.current || !view) return;
    if (action === "import" && (!localDraft || sourceIssue || pendingReview) || action === "continuity" && (!continuityDraft || continuityIssue || pendingReview) || action === "plan" && !canPlan || action === "review" && (!canReview || !plan || decision === "accepted" && (!canAccept || approval !== plan.proposalDigest)) || action === "choice" && (!choice || choiceBlockedReason(choice.group, choice.index) || choiceApproval !== `${plan?.proposalDigest}:${choice.group}:${choice.index}`)) return;
    const controller = new AbortController(); operation.current = controller; setBusy(true); setError(""); setNotice(""); setApproval(null); setChoiceApproval(null);
    const body = { projectId, expectedRevision: view.record.revision, requestedAt: new Date().toISOString(), action, ...(action === "import" ? draft : action === "continuity" ? { entries: continuity } : action === "plan" ? { sectionIndex, instruction: instruction.trim() || DEFAULT_INSTRUCTION } : action === "choice" ? { sectionIndex, proposalDigest: plan!.proposalDigest, ...choice } : { sectionIndex, proposalDigest: plan!.proposalDigest, decision }) };
    const timer = window.setTimeout(() => controller.abort(), action === "plan" ? 125_000 : 20_000);
    try {
      const next = await readView(await request(ENDPOINT, { method: "POST", cache: "no-store", credentials: "same-origin", redirect: "error", headers: { ...HEADERS, "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify(body), signal: controller.signal }), projectId);
      if (mounted.current && !controller.signal.aborted && currentProject.current === projectId) { setView(next); setUncertain(false); if (action === "import") { setDraft(scriptDraft(next)); setSectionIndex(0); } if (action === "continuity" || action === "choice") setContinuity(next.record.continuity); if (action === "plan") setInstruction(""); setNotice(action === "plan" ? "One explicit breakdown request completed. All model text remains a creative proposal; it created no assets." : action === "review" ? `Plan ${decision}. Review does not make model text a script fact or authorize tools.` : action === "choice" ? "User-approved production choice saved with its approval origin, not as a script fact. Continuity changed, so the prior proposal is now out of date. No inference or tool was requested." : "Planning document saved. No inference, native edit or timeline change was submitted."); }
    } catch (failure) { if (mounted.current && operation.current === controller) { setUncertain(true); setError(failure instanceof PlanningReplyError ? `${failure.message} Your draft is retained. Refresh saved status before another explicit action; nothing was automatically shortened or retried.` : "The request outcome is uncertain. Your draft is retained. Refresh saved status before any further action; no automatic retry or refund is assumed."); } }
    finally { window.clearTimeout(timer); if (operation.current === controller) { operation.current = null; if (mounted.current) setBusy(false); } }
  }
  async function chooseFile(event: { target: { files: FileList | null; value: string } }) {
    const input = event.target, file = input.files?.[0];
    if (!file || locked || operation.current || fileLock.current) return;
    if (!/\.(txt|md|fountain)$/iu.test(file.name) || file.name.length > 128 || file.size > 16_384) { setError("Choose a UTF-8 .txt, .md or .fountain file no larger than 16 KiB. The file was not read or uploaded."); input.value = ""; return; }
    const token = ++fileToken.current; fileLock.current = true; setFileReading(true); setError("");
    try { const raw = await file.arrayBuffer(); const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw); if (mounted.current && token === fileToken.current && currentProject.current === projectId) { const next = { fileName: file.name, title: file.name.replace(/\.[^.]+$/u, ""), text }; setDraft(next); setNotice("File loaded locally for preview only. Choose Save script to store it; no model request was made. UTF-8 bytes are decoded without stripping a BOM; unsupported encoding is rejected."); if (scriptError(next)) setError(scriptError(next)); } }
    catch { if (mounted.current) setError("The selected file could not be read. No file was uploaded."); }
    finally { input.value = ""; fileLock.current = false; if (mounted.current && token === fileToken.current) setFileReading(false); }
  }
  function editContinuity(index: number, patch: Partial<ProductionPlanContinuity>) { if (locked) return; setContinuity(entries => entries.map((entry, i) => i === index ? { ...entry, ...patch } : entry)); setApproval(null); setChoiceApproval(null); }
  const cite = (line: number | null) => line === null ? <span className={styles.suggested}>Suggestion with no source reference</span> : <><a href={`#${prefix}-section-${sectionIndex}-line-${line}`}>Line {line}</a> · inspiration, not proof</>;
  function choiceControls(group: ProductionPlanChoiceGroup, index: number) {
    const identity = `${plan!.proposalDigest}:${group}:${index}`, reason = choiceBlockedReason(group, index), id = `${prefix}-choice-${group}-${index}`;
    return <div className={styles.choice}><p id={`${id}-reason`} className={styles.note}>{reason || "Optional: explicitly save this reviewed item as your production choice. It remains distinct from script evidence and makes the current proposal out of date."}</p><label className={styles.check} htmlFor={`${id}-confirm`}><input id={`${id}-confirm`} aria-label={`Confirm production choice ${group} ${index + 1}`} aria-describedby={`${id}-reason`} type="checkbox" checked={choiceApproval === identity} disabled={!!reason} onChange={event => { if (!choiceBlockedReason(group, index)) setChoiceApproval(event.target.checked ? identity : null); }}/><span>I choose this exact item for production continuity, not as a script fact.</span></label><button type="button" className={styles.factButton} aria-label={`Save approved production choice ${group} ${index + 1}`} aria-describedby={`${id}-reason`} disabled={!!reason || choiceApproval !== identity} onClick={() => void submit("choice", undefined, { group, index })}>Save approved production choice</button></div>;
  }
  function list(key: typeof GROUPS[number], label: string) {
    const items = historical?.[key] || [];
    return <div><h5>{label}</h5>{items.length ? <ul>{items.map((item, index) => <li key={`${key}-${index}`}><p>{"name" in item ? <><strong>{item.name}</strong>: {item.detail}</> : item.text} <span className={styles.citation}>{cite(item.line)}</span></p>{choiceControls(key, index)}</li>)}</ul> : <p className={styles.note}>None identified in this response.</p>}</div>;
  }
  function sourceAccounting() {
    if (!accounting) return null;
    return <section className={styles.accounting} aria-labelledby={`${prefix}-accounting-heading`}><h5 id={`${prefix}-accounting-heading`}>Source requirements — proposed classification</h5><p className={styles.note}>The passages below come directly from the immutable script, in source order. Their type, grouping and speaker association are model interpretations requiring human review. Coverage is not proof that every action or meaning was understood.</p><p role="status" className={styles.note}>{accounting.accountedCharacters} of {accounting.totalCharacters} source text units assigned (UTF-16, including spaces) · {accounting.unassigned.length} unassigned ranges · {accounting.unresolvedCount} unresolved requirements. {accounting.readyForSemanticReview ? "Ready for human semantic review — not automatically accepted." : "Source-accounting review is incomplete."}</p>
      <ol className={styles.requirements}>{accounting.units.map(unit => <li key={unit.index} id={`${prefix}-section-${sectionIndex}-unit-${unit.index}`} className={unit.kind === "unresolved" ? styles.unresolved : undefined}><p><strong>Requirement {unit.index + 1} · {unit.kind}</strong> · <a href={`#${prefix}-section-${sectionIndex}-line-${unit.lineNumber}`}>Line {unit.lineNumber}</a></p><blockquote className={styles.exactText}>{unit.text}</blockquote>{unit.kind === "dialogue" && <p className={styles.note}>{unit.speakerText === null ? "Speaker unresolved — acceptance is blocked." : <>Speaker reference (exact source): <span className={styles.exactText}>{unit.speakerText}</span></>}</p>}{unit.kind === "unresolved" && <p className={styles.note}>Unresolved source material; this is not a completed requirement.</p>}</li>)}</ol>
      {accounting.unassigned.length > 0 && <div className={styles.unresolved} role="region" aria-label="Unassigned source material"><h5>Not assigned to any requirement</h5><p className={styles.note}>Nothing below is silently dropped. Unassigned material blocks acceptance; formatting-only whitespace is shown but is not a semantic requirement.</p><ul>{accounting.unassigned.map((gap, index) => <li key={index}><p>Line {gap.lineNumber} · source entry {gap.entry + 1}, text units {gap.start + 1}–{gap.end}{gap.text.trim() ? "" : " · formatting-only whitespace"}</p><blockquote className={styles.exactText}>{gap.text}</blockquote></li>)}</ul></div>}
    </section>;
  }
  function suggestions() {
    if (!breakdown) return null;
    return <section aria-labelledby={`${prefix}-suggestions-heading`}><h5 id={`${prefix}-suggestions-heading`}>Optional creative choices</h5><p className={styles.note}>These are proposals, not source facts. Linked requirements explain what each choice is intended to serve; a link is inspiration, not proof of correctness.</p>{breakdown.suggestions.length ? <ul className={styles.suggestions}>{breakdown.suggestions.map((item, index) => <li key={index}><p><strong>{item.name}</strong> · {item.category}</p><p>{item.text}</p><p className={styles.citation}>Serves {item.units.map((unit, i) => <span key={unit}>{i ? ", " : ""}<a href={`#${prefix}-section-${sectionIndex}-unit-${unit}`}>requirement {unit + 1}</a></span>)}</p>{choiceControls("suggestions", index)}</li>)}</ul> : <p className={styles.note}>No optional creative choices proposed. Source coverage and meaning still require review.</p>}</section>;
  }

  return <section className={styles.panel} aria-labelledby={`${prefix}-heading`}>
    <header className={styles.header}><div><h4 id={`${prefix}-heading`}>Script &amp; continuity planning</h4><p>{view?.projectName || "Saved project planning"}</p></div><button type="button" disabled={!active || busy || reading || fileReading || scopeMismatch} onClick={() => void refresh(view === null)}>Refresh saved status</button></header>
    <p className={styles.boundary}>Planning only. No assets, native edits or timeline changes are created here. Accepting a plan does not authorize execution.</p>
    {legacy && <p className={styles.error}>Legacy planning history — read-only ({view?.record.format}). Saved script, continuity notes and reviews are preserved without migration. Historical model text is not verified script evidence; its original review does not establish source completeness or approve any new continuity choice.</p>}
    <p id={`${prefix}-ai-status`} role="status" className={styles.note}>{view ? `${view.ai.model || "Local model unconfigured"} · ${view.ai.available ? "available for an explicit request" : "not available"} · ${view.ai.policy.used === null ? "Allowance unknown" : `${view.ai.policy.used} of ${view.ai.policy.maximum} attempts used; ${view.ai.policy.remaining} remaining`} · ${view.ai.policy.state}.` : "Open this panel to read saved planning status."} {view?.ai.reason || view?.ai.policy.reason}</p>
    <p id={`${prefix}-guard`} className={styles.note}>{scopeMismatch ? "Project changed while planning work was unresolved. Return to the original project; this draft will not be retargeted." : disabled ? "Resolve the other active Studio work before changing planning data." : busy ? "Waiting for this one explicit request. No automatic retry." : view?.record.pending ? "A saved planning request has no confirmed outcome; it may still be running or may have been interrupted. You can leave this panel. Planning changes and another attempt stay blocked; refresh saved status explicitly. No automatic recovery or retry." : pendingReview ? "Review or reject pending section plans before replacing the script or requesting another breakdown." : "Save or discard script, continuity and instruction drafts before leaving this project."}</p>
    {error && <p role="alert" className={styles.error}>{error}</p>}{view?.record.lastError && <p className={styles.error}>Recorded planning error: {view.record.lastError}</p>}{notice && <p role="status" className={styles.note}>{notice}</p>}
    <section className={`${styles.block} ${styles.evidence}`} aria-labelledby={`${prefix}-evidence-heading`}><h4 id={`${prefix}-evidence-heading`}>A. SCRIPT EVIDENCE</h4><p className={styles.note}>Exact passages resolved from the saved script by the application, never a model paraphrase. Importing text does not establish rights to use it.</p>
    {view?.record.source && <p className={styles.note}>Saved script: {view.record.source.title} · {versionedRecord ? `source version ${versionedRecord.sourceVersion}` : "legacy source; version provenance unavailable"} · SHA-256 {view.record.source.sha256}</p>}
    <details className={styles.editor} open={!view?.record.source}><summary id={`${prefix}-source-editor`}>Script source editor {localDraft ? "— unsaved changes" : ""}</summary>
      <label htmlFor={`${prefix}-file`}>Import a local UTF-8 text file</label><input id={`${prefix}-file`} aria-label="Choose a script file" type="file" accept=".txt,.md,.fountain,text/plain,text/markdown" disabled={locked || pendingReview} onChange={event => void chooseFile(event)}/>
      <p className={styles.note}>Or paste below. Up to 16 KiB; .txt, .md or .fountain. File selection reads locally; Save script is separate.</p>
      <label htmlFor={`${prefix}-title`}>Script title</label><input id={`${prefix}-title`} aria-label="Script title" value={draft.title} disabled={locked || pendingReview} onChange={event => { if (!locked && !pendingReview) { setDraft(value => ({ ...value, title: event.target.value })); setApproval(null); } }}/>
      <label htmlFor={`${prefix}-source`}>Script text</label><textarea id={`${prefix}-source`} aria-label="Script text" value={draft.text} rows={8} disabled={locked || pendingReview} onChange={event => { if (!locked && !pendingReview) { setDraft(value => ({ ...value, text: event.target.value })); setApproval(null); } }}/>
      <p className={styles.note}>{draft.fileName} · {bytes(draft.text)} / 16,384 UTF-8 bytes · title {bytes(draft.title)} / 64 bytes. {sourceIssue && <span id={`${prefix}-source-issue`}>{sourceIssue}</span>}</p>
      <div className={styles.buttons}><button type="button" disabled={locked || !localDraft || !!sourceIssue || pendingReview} aria-describedby={`${prefix}-guard${sourceIssue ? ` ${prefix}-source-issue` : ""}`} onClick={() => void submit("import")}>Save script</button><button type="button" disabled={!localDraft || busy || reading || fileReading} onClick={() => { setDraft(scriptDraft(view)); setError(""); }}>Discard script changes</button></div>
    </details>
    <label htmlFor={`${prefix}-section`}>Source section</label><select id={`${prefix}-section`} aria-label="Source section" value={sectionIndex} disabled={!view?.record.source?.sections.length || busy || reading || fileReading || !!instruction || localDraft || continuityDraft || scopeMismatch || layoutGuard} onChange={event => { if (!busy && !reading && !instruction && !localDraft && !continuityDraft && !layoutGuard) { setSectionIndex(Number(event.target.value)); setApproval(null); setChoiceApproval(null); } }}>{view?.record.source?.sections.map(item => <option key={item.index} value={item.index}>Section {item.index + 1} of {view.record.source!.sections.length} · lines {item.lines[0].n}–{item.lines[item.lines.length - 1].n}</option>)}</select>
    <p className={styles.note}>Up to 64 technical sections, each at most 8 line entries and 256 UTF-8 source bytes. These chunks are not automatically narrative scenes. Original line numbers are retained; long lines can continue across sections. Combined model-context limits can require shorter user-edited facts or instructions; nothing is silently trimmed.</p>
    {view?.record.source?.planningCapacityExceeded && <p className={styles.error}>Complete source saved without truncation. It exceeds the current AI technical-section capacity; AI breakdown is unavailable. Open Source layout &amp; review to interpret the whole document without AI.</p>}
    <div className={styles.excerpt} tabIndex={0} role="region" aria-label="Original source excerpt">{section ? section.lines.map((line, index) => <p key={`${line.n}-${index}`} id={section.lines.findIndex(item => item.n === line.n) === index ? `${prefix}-section-${sectionIndex}-line-${line.n}` : undefined}><span className={styles.lineNumber}>{line.n}</span><span>{line.text || "\u00a0"}</span></p>) : view?.record.source ? <pre className={styles.exactText}>{view.record.source.text}</pre> : <p>Save a script to see its original excerpt.</p>}</div>
    {versionedPlan && <p className={styles.note}>Proposal reference: immutable source version {versionedPlan.evidence.source.version}, section {versionedPlan.evidence.source.sectionIndex + 1}. Its stored passages match the exact excerpt above; this does not verify the model’s interpretation.</p>}
    </section>
    <SourceLayoutPanel projectId={projectId} active={active} disabled={parentLocked || localDraft || continuityDraft || !!instruction} sourceVersion={versionedRecord?.sourceVersion || 0} sourceSha256={view?.record.source?.sha256 || null} onBusyChange={setLayoutGuard} request={request}/>
    {scenePlanningTarget && <p className={styles.note}><a href={`#${scenePlanningTarget}`}>Back to scene planning</a>. After saving a reviewed layout, refresh the conversation to see its scenes.</p>}
    <section className={`${styles.block} ${styles.continuity}`} aria-labelledby={`${prefix}-continuity-heading`}><h4 id={`${prefix}-continuity-heading`}>B. APPROVED CONTINUITY</h4><p className={styles.note}>{versionedRecord ? `Saved continuity version ${versionedRecord.continuityVersion}.` : "Legacy saved notes; origin/version provenance unavailable."} Explicitly saved user facts and production choices, separate from script evidence and from unsaved edits below.</p>
    <div role="region" aria-label="Saved continuity">{view?.record.continuity.length ? <ul>{view.record.continuity.map((entry, index) => <li key={index}><p><strong>{entry.name}</strong> ({entry.category}): {entry.fact}</p><p className={styles.note}>{versionedRecord ? originText(versionedRecord.continuityOrigins[index]) : "Legacy note — original approval origin unavailable; not newly approved."}</p></li>)}</ul> : <p className={styles.note}>No continuity has been saved. Model suggestions are never added automatically.</p>}</div>
    {versionedPlan && versionedRecord && versionedPlan.evidence.continuity.version !== versionedRecord.continuityVersion && <details className={styles.editor}><summary>Older continuity used by this proposal — version {versionedPlan.evidence.continuity.version}</summary><p className={styles.note}>This historical snapshot is not the current saved continuity. The proposal is out of date.</p>{versionedPlan.evidence.continuity.entries.length ? <ul>{versionedPlan.evidence.continuity.entries.map(entry => <li key={entry.index}>{entry.name}: {entry.fact}<p className={styles.note}>{originText(entry.origin)}</p></li>)}</ul> : <p className={styles.note}>No saved continuity was supplied to this proposal.</p>}</details>}
    <details className={styles.editor}><summary>Edit continuity draft {continuityDraft ? "— unsaved changes" : ""}</summary><p className={styles.note}>Saving explicitly approves these user-supplied facts for planning and records their origin. Unchanged saved choices keep their existing approval provenance. Saving uses no model attempt.</p>
      {continuity.map((entry, index) => <fieldset key={index} disabled={locked || pendingReview}><legend>Fact {index + 1}</legend><label>Category<select aria-label={`Continuity category ${index + 1}`} value={entry.category} onChange={event => editContinuity(index, { category: event.target.value as ProductionPlanContinuity["category"] })}>{CATEGORIES.map(category => <option key={category} value={category}>{category}</option>)}</select></label><label>Name<input aria-label={`Continuity name ${index + 1}`} value={entry.name} onChange={event => editContinuity(index, { name: event.target.value })}/></label><label>Fact<input aria-label={`Continuity fact ${index + 1}`} value={entry.fact} onChange={event => editContinuity(index, { fact: event.target.value })}/></label><button type="button" disabled={locked || pendingReview} onClick={() => { if (!locked && !pendingReview) setContinuity(entries => entries.filter((_, i) => i !== index)); }}>Remove fact {index + 1}</button></fieldset>)}
      <p className={styles.note}>{continuity.length} / 4 facts · {continuitySize(continuity)} / 384 UTF-8 bytes. {continuityDraft && continuityIssue}</p><div className={styles.buttons}><button type="button" disabled={locked || pendingReview || continuity.length >= 4} onClick={() => { if (!locked && !pendingReview) setContinuity(entries => entries.length >= 4 ? entries : [...entries, { category: "character", name: "", fact: "" }]); }}>Add continuity fact</button><button type="button" disabled={locked || pendingReview || !continuityDraft || !!continuityIssue} onClick={() => void submit("continuity")}>Save continuity</button><button type="button" disabled={!continuityDraft || busy || reading} onClick={() => setContinuity(view?.record.continuity || [])}>Discard continuity changes</button></div>
    </details></section>
    <section className={`${styles.block} ${styles.proposals}`} aria-labelledby={`${prefix}-proposals-heading`}><h4 id={`${prefix}-proposals-heading`}>C. SECTION BREAKDOWN &amp; CREATIVE PROPOSALS</h4><p className={styles.boundary}>Every model-authored summary, classification, grouping, speaker association and creative choice below is interpretation, not verified script meaning. Exact source passages are resolved by the application. A citation is inspiration, not proof. Proposals remain unapproved until you review them; review never makes them script facts or tool authority.</p>
      <label htmlFor={`${prefix}-instruction`}>Section instructions (optional)</label><input id={`${prefix}-instruction`} aria-label="Section instructions" value={instruction} disabled={locked || pendingReview} onChange={event => { if (!locked && !pendingReview) { setInstruction(event.target.value); setApproval(null); } }}/><p className={styles.note}>{instructionIssue || `Default: ${DEFAULT_INSTRUCTION} One explicit request consumes one planning attempt; no retry or refund is assumed.`}</p>
      <p id={`${prefix}-plan-disabled-reason`} className={styles.note}>{planDisabledReason || "Ready for one explicit section breakdown. This uses one planning attempt."}</p>
      <div className={styles.buttons}><button type="button" disabled={!canPlan} aria-describedby={`${prefix}-ai-status ${prefix}-plan-disabled-reason`} onClick={() => void submit("plan")}>Break down this section</button><button type="button" disabled={!instruction || busy || reading} onClick={() => setInstruction("")}>Discard instructions</button></div>
    {plan && interpretation && <article className={styles.result} aria-label="Section planning result"><h4>{interpretation.kind === "clarification" ? "Clarification needed" : "Model-authored interpretation"} · {plan.review === "pending" ? "unapproved" : plan.review}</h4><p className={styles.note}>{plan.review === "accepted" ? `Accepted for planning${versionedPlan ? ` at revision ${versionedPlan.reviewRevision}` : " in legacy history"}; individual continuity choices still require a separate save.` : plan.review === "rejected" ? "Rejected. These suggestions cannot be saved as production choices." : "Not approved. No suggestion has been added to continuity."}</p>{stale && <p className={styles.error}>This plan is out of date: source, continuity or project context changed. It cannot be accepted or saved as a production choice.{plan.review === "pending" ? " Reject this pending proposal before requesting a fresh breakdown." : " Request and review a fresh breakdown to make a new choice."}</p>}<p className={styles.summary}>Model summary (interpretation): {interpretation.summary}</p>{sourceAccounting()}{suggestions()}{historical && <>{list("characters", "Historical character grouping")}{list("environments", "Historical backgrounds / environments")}{list("props", "Historical props")}{list("beats", "Historical beats")}{list("risks", "Historical continuity risks")}</>}<p className={styles.note}>Model: {plan.provenance.model}. This is a planning document, not a generated asset or an execution instruction.</p>
      {plan.review === "pending" && <><p id={`${prefix}-review-reason`} className={styles.note}>{reviewReason}</p><label className={styles.check} htmlFor={`${prefix}-approve`}><input id={`${prefix}-approve`} aria-label="Approve this exact planning proposal" aria-describedby={`${prefix}-review-reason`} type="checkbox" checked={approval === plan.proposalDigest} disabled={!canAccept} onChange={event => { if (canAccept) setApproval(event.target.checked ? plan.proposalDigest : null); }}/><span>I checked the exact source against every requirement: context, actions, dialogue, order, direction and negative instructions, with no missing meaning. I reviewed saved continuity and the optional choices separately. I accept this exact breakdown for planning only, not as script facts or tool authorization.</span></label><div className={styles.buttons}><button type="button" aria-describedby={`${prefix}-review-reason`} disabled={!canAccept || approval !== plan.proposalDigest} onClick={() => void submit("review", "accepted")}>Accept plan</button><button type="button" aria-describedby={`${prefix}-guard`} disabled={!canReview} onClick={() => void submit("review", "rejected")}>Reject plan</button></div></>}
    </article>}
    </section>
    <details className={styles.block}><summary>Tool routing boundaries</summary><ul><li>Blender: limited controlled source/material edits and render-to-Take workflow; not arbitrary modelling. A registered source and a separate approval are required.</li><li>ComfyUI: bounded flat image/video generation workflows; not editable layers, geometry or guaranteed recolour/motion.</li><li>Photoshop: Needs setup. No native text-layer adapter is connected.</li><li>Unreal: Needs setup. No project or remote-editing adapter is connected.</li></ul><p className={styles.note}>This panel does not open apps, run generated code, install tools, submit generation jobs or spend image/video allowances.</p></details>
  </section>;
}
