import { useId } from "react";
import styles from "./ReviewableSourcePlan.module.css";

export type ReviewableCheckStatus = "PASS" | "FAIL" | "NOT_ASSESSED" | "NOT_REACHED";

/** Presentation of an independently validated link, never a neighbouring-text guess. */
export type ReviewableSpeakerRelation = Readonly<{
  status: "VERIFIED" | "MISSING" | "INVALID";
  targetRef: string | null;
  speakerText: string | null;
  localCueRef?: string | null;
  utteranceRef?: string | null;
  reason?: string;
}>;

export type ReviewableSourcePlanData = Readonly<{
  mode: "synthetic-workshop" | "proposal";
  contractVersion: string;
  sourceVersion: string | number;
  rawStatus: Readonly<{ structure: ReviewableCheckStatus; plainText: ReviewableCheckStatus }>;
  canonicalStatus: Readonly<{ structure: ReviewableCheckStatus; plainText: ReviewableCheckStatus }>;
  normalization: Readonly<{
    rule: "u0020-note-edges-v1";
    assisted: boolean;
    changes: readonly Readonly<{ path: string; before: string; after: string; leadingSpaces: number; trailingSpaces: number }>[];
  }>;
  sourceUnits: readonly Readonly<{ ref: string; sourceText: string; lineNumber: number }>[];
  continuity: readonly Readonly<{ id: string; name: string; fact: string; version: string; origin: string }>[];
  units: readonly Readonly<{
    ref: string;
    kind: "context" | "action" | "dialogue" | "unresolved";
    note: string;
    speaker: string | null;
    deliverySpeaker: string | null;
    dialogueRelation: ReviewableSpeakerRelation | null;
    deliveryRelation: ReviewableSpeakerRelation | null;
    issues?: readonly string[];
  }>[];
  suggestions: readonly Readonly<{ text: string; units: readonly string[] }>[];
  unresolvedRefs: readonly string[];
  issues: readonly string[];
  reviewState: "pending" | "accepted" | "rejected";
  canApprove: boolean;
}>;

type Props = Readonly<{
  data: ReviewableSourcePlanData;
  reviewAcknowledged?: boolean;
  onReviewAcknowledgedChange?: (value: boolean) => void;
  onReview?: (decision: "accepted" | "rejected") => void;
}>;

const statusText = (status: ReviewableCheckStatus) => status === "NOT_ASSESSED" ? "Not assessed" : status === "NOT_REACHED" ? "Not reached" : status;

/**
 * Read-only projection renderer with optional controlled review callbacks.
 * It does not resolve source, validate a model response, infer names, normalise
 * text, fetch an API, persist a review or grant native execution authority.
 */
export function ReviewableSourcePlan({ data, reviewAcknowledged = false, onReviewAcknowledgedChange, onReview }: Props) {
  const id = useId();
  const sourceId = (ref: string) => `${id}-source-${ref}`;
  const synthetic = data.mode === "synthetic-workshop";
  const relationIsCoherent = (relation: ReviewableSpeakerRelation | null) => relation?.status === "VERIFIED" &&
    typeof relation.targetRef === "string" && typeof relation.speakerText === "string" && relation.speakerText.length > 0 &&
    data.sourceUnits.some(unit => unit.ref === relation.targetRef && unit.sourceText === relation.speakerText) &&
    (!relation.localCueRef || data.sourceUnits.some(unit => unit.ref === relation.localCueRef)) &&
    (!relation.utteranceRef || data.sourceUnits.some(unit => unit.ref === relation.utteranceRef));
  const relationshipsBlocked = data.units.some(unit =>
    ((unit.kind === "dialogue" || unit.speaker !== null) && !relationIsCoherent(unit.dialogueRelation)) ||
    (unit.deliverySpeaker !== null && !relationIsCoherent(unit.deliveryRelation)) ||
    [unit.dialogueRelation, unit.deliveryRelation].some(relation => relation !== null && !relationIsCoherent(relation)) ||
    (unit.issues?.length ?? 0) > 0);
  const canonicalPassed = data.canonicalStatus.structure === "PASS" && data.canonicalStatus.plainText === "PASS";
  const reviewBlocked = !data.canApprove || !canonicalPassed || data.issues.length > 0 || data.unresolvedRefs.length > 0 || relationshipsBlocked;
  const reviewAvailable = !!onReview && !!onReviewAcknowledgedChange && data.reviewState === "pending";
  const approvalExplanation = data.reviewState !== "pending"
    ? `This ${synthetic ? "synthetic " : ""}review is ${data.reviewState}; no repeat approval is available.`
    : reviewBlocked
      ? "Approval unavailable: unresolved material, invalid relationships or validation findings remain. A likely speaker is not a verified link."
      : !reviewAvailable
        ? "Review actions are not connected in this read-only display."
        : !reviewAcknowledged
          ? "Read the source, associations and proposed meaning, then confirm your review before approving."
          : "A plan approval does not rewrite the script, save suggestions as continuity or authorise native execution.";

  function SourceLink({ reference }: { reference: string }) {
    const present = data.sourceUnits.some(unit => unit.ref === reference);
    return present ? <a href={`#${sourceId(reference)}`}>{reference}</a> : <span className={styles.invalidReference}>{reference} — unavailable source</span>;
  }

  function Relationship({ label, relation }: { label: string; relation: ReviewableSpeakerRelation | null }) {
    if (!relation || !relationIsCoherent(relation)) return <p className={styles.warning}>
      <strong>{label}: {relation && relation.status !== "MISSING" ? "invalid explicit link" : "missing explicit link"}.</strong>{" "}
      {relation?.status === "VERIFIED" ? "The supplied link projection is inconsistent with the displayed source. No verified name can be shown." : relation?.reason ?? "No verified name is available. Nearby source text is not used to guess one."}
      {relation?.targetRef ? <> Target: <SourceLink reference={relation.targetRef}/>.</> : null}
    </p>;
    return <div className={styles.relationship}>
      <p><strong>{label}: verified explicit link.</strong> Target: {relation.targetRef ? <SourceLink reference={relation.targetRef}/> : "not supplied"}.</p>
      <p>Application-resolved exact speaker cue: <span className={styles.exactInline}>{relation.speakerText ?? "not supplied"}</span></p>
      {relation.localCueRef || relation.utteranceRef ? <p className={styles.note}>Verified relationship context: {relation.localCueRef ? <>cue <SourceLink reference={relation.localCueRef}/></> : null}{relation.localCueRef && relation.utteranceRef ? " · " : ""}{relation.utteranceRef ? <>utterance <SourceLink reference={relation.utteranceRef}/></> : null}.</p> : null}
    </div>;
  }

  return <section className={styles.panel} aria-labelledby={`${id}-heading`}>
    <header className={styles.header}>
      <h2 id={`${id}-heading`}>Review the section plan</h2>
      <p>{synthetic ? "Synthetic workshop review" : "Proposed section plan"} · {data.reviewState}</p>
      <p className={styles.note}>Contract: {data.contractVersion} · Source: {data.sourceVersion}</p>
    </header>

    <section className={styles.block} aria-labelledby={`${id}-validation`}>
      <h3 id={`${id}-validation`}>Response and formatting checks</h3>
      <div className={styles.statuses}>
        <div><h4>Raw response</h4><p>Structure: {statusText(data.rawStatus.structure)}</p><p>Plain-text formatting: {statusText(data.rawStatus.plainText)}</p></div>
        <div><h4>Canonical record</h4><p>Structure: {statusText(data.canonicalStatus.structure)}</p><p>Plain-text formatting: {statusText(data.canonicalStatus.plainText)}</p></div>
      </div>
      <p className={data.normalization.assisted ? styles.warning : styles.note}>{data.normalization.assisted ? "FORMATTING-ASSISTED — the raw response did not satisfy every formatting rule. This is not a raw model PASS." : "No generated-note edge-space changes are reported."}</p>
      <p className={styles.note}>Rule {data.normalization.rule}: only ordinary U+0020 spaces at generated-note edges. Original response retained; source text, IDs, bindings, categories and speaker links are not changed.</p>
      {data.normalization.changes.length > 0 ? <details>
        <summary>Show exact generated-note formatting changes ({data.normalization.changes.length})</summary>
        <ol className={styles.items}>{data.normalization.changes.map(change => <li key={change.path}>
          <p><strong>{change.path}</strong> · leading U+0020: {change.leadingSpaces}; trailing U+0020: {change.trailingSpaces}</p>
          <p>Original, quoted for visible edges:</p><pre className={styles.exactText}>{JSON.stringify(change.before)}</pre>
          <p>Canonical, quoted:</p><pre className={styles.exactText}>{JSON.stringify(change.after)}</pre>
        </li>)}</ol>
      </details> : null}
      <p className={styles.note}>Structural checks and exact textual presence do not prove complete or correct interpretation. Meaning, classification and relevance still need review.</p>
    </section>

    <section className={`${styles.block} ${styles.evidence}`} aria-labelledby={`${id}-source`}>
      <h3 id={`${id}-source`}>A · Exact script evidence</h3>
      <p className={styles.note}>Application-resolved passages from the preserved source version. These are not model paraphrases.</p>
      <ol className={styles.items}>{data.sourceUnits.map(unit => <li key={unit.ref} id={sourceId(unit.ref)} tabIndex={-1}>
        <p><strong>{unit.ref}</strong> · line {unit.lineNumber}</p>
        <blockquote className={styles.exactText}>{unit.sourceText}</blockquote>
      </li>)}</ol>
    </section>

    <section className={`${styles.block} ${styles.continuity}`} aria-labelledby={`${id}-continuity`}>
      <h3 id={`${id}-continuity`}>B · Approved continuity</h3>
      <p className={styles.note}>Explicitly saved production facts with their own origin and version; not claims about what the script says.</p>
      {data.continuity.length === 0 ? <p>No approved continuity is supplied.</p> : <ul className={styles.items}>{data.continuity.map(fact => <li key={fact.id}>
        <h4>{fact.name}</h4><p>{fact.fact}</p><p className={styles.note}>{fact.version} · {fact.origin} · {fact.id}</p>
      </li>)}</ul>}
    </section>

    <section className={`${styles.block} ${styles.proposals}`} aria-labelledby={`${id}-interpretation`}>
      <h3 id={`${id}-interpretation`}>C · Model interpretation — review required</h3>
      <p>Classifications, action notes and associations below are interpretations. A valid source reference does not make the note an exact script fact.</p>
      {data.unresolvedRefs.length > 0 ? <p className={styles.warning}><strong>Unassigned or unresolved source:</strong> {data.unresolvedRefs.map((reference, index) => <span key={reference}>{index > 0 ? ", " : ""}<SourceLink reference={reference}/></span>)}. Approval remains unavailable.</p> : null}
      {data.issues.length > 0 ? <ul className={styles.warning}>{data.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul> : null}
      <ol className={styles.items}>{data.units.map(unit => <li key={unit.ref}>
        <p><strong>Proposed {unit.kind}</strong> · source <SourceLink reference={unit.ref}/></p>
        <p className={styles.modelNote}>{unit.note}</p>
        {unit.kind === "dialogue" || unit.speaker !== null || unit.dialogueRelation !== null ? <Relationship label="Dialogue speaker" relation={unit.dialogueRelation}/> : null}
        {unit.deliverySpeaker !== null || unit.deliveryRelation !== null ? <Relationship label="Delivery attribution" relation={unit.deliveryRelation}/> : null}
        {unit.kind === "unresolved" ? <p className={styles.warning}>Unresolved interpretation — do not infer a completed assignment.</p> : null}
        {unit.issues?.length ? <ul className={styles.warning}>{unit.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul> : null}
      </li>)}</ol>
    </section>

    <section className={`${styles.block} ${styles.proposals}`} aria-labelledby={`${id}-suggestions`}>
      <h3 id={`${id}-suggestions`}>D · Optional creative suggestions</h3>
      <p>Unapproved ideas, not source facts or approved continuity. Plan review does not automatically save them as production choices.</p>
      {data.suggestions.length === 0 ? <p>No optional suggestions were returned.</p> : <ul className={styles.items}>{data.suggestions.map((suggestion, index) => <li key={index}>
        <p><strong>Unapproved suggestion:</strong> {suggestion.text}</p>
        <p className={styles.note}>Intended source associations: {suggestion.units.map((reference, referenceIndex) => <span key={reference}>{referenceIndex > 0 ? ", " : ""}<SourceLink reference={reference}/></span>)}. Relevance still needs review.</p>
      </li>)}</ul>}
    </section>

    <section className={styles.block} aria-labelledby={`${id}-review`}>
      <h3 id={`${id}-review`}>{synthetic ? "Synthetic review controls" : "Explicit plan review"}</h3>
      {synthetic ? <p className={styles.note}>These callbacks change this workshop display only. Nothing is saved, inferred, promoted to continuity or executed.</p> : null}
      <label className={styles.check}>
        <input type="checkbox" checked={reviewAcknowledged} disabled={!reviewAvailable || reviewBlocked} aria-describedby={`${id}-approval-help`} onChange={event => { if (reviewAvailable && !reviewBlocked) onReviewAcknowledgedChange?.(event.target.checked); }}/>
        <span>I reviewed the source, speaker links, action meaning and optional suggestions.</span>
      </label>
      <p id={`${id}-approval-help`} className={reviewBlocked ? styles.warning : styles.note}>{approvalExplanation}</p>
      <div className={styles.buttons}>
        <button type="button" disabled={!reviewAvailable || reviewBlocked || !reviewAcknowledged} aria-describedby={`${id}-approval-help`} onClick={() => { if (reviewAvailable && !reviewBlocked && reviewAcknowledged) onReview?.("accepted"); }}>{synthetic ? "Simulate plan approval" : "Approve reviewed plan"}</button>
        <button type="button" disabled={!reviewAvailable} aria-describedby={`${id}-rejection-help`} onClick={() => { if (reviewAvailable) onReview?.("rejected"); }}>{synthetic ? "Simulate rejection" : "Reject proposal"}</button>
      </div>
      <p id={`${id}-rejection-help`} className={styles.note}>Rejection does not turn suggestions into approved continuity. {synthetic ? "Reset or change the synthetic scenario to review again." : "No native edit or execution is authorised by this review."}</p>
    </section>
  </section>;
}
