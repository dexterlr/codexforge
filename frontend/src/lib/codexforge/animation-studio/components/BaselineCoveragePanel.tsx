"use client";

import type { ScenePlanBaselineCoverage } from "../scene-plan-baseline-coverage";
import type { ScenePlanResponse } from "../scene-plan-contract";
import styles from "./ReviewedScenePlanCard.module.css";

type Props = { baseline: Pick<ScenePlanBaselineCoverage, "coverageItems">; response: ScenePlanResponse; prefix: string; approved?: boolean; onStartTreatment?: (workId: string) => void };

/** The application supplies the unchanged required work. Treatments are joined
 * for presentation only; missing or removed treatment never removes a row. */
export function BaselineCoveragePanel({ baseline, response, prefix, approved = false, onStartTreatment }: Props) {
  return <section aria-label="Required work and baseline coverage" className={styles.baseline}>
    <h5>Required work · baseline production coverage</h5>
    <p className={styles.note}>Every reviewed source group stays here in its original order. A treatment is an editable production idea, not a replacement for your script. Baseline coverage does not prove that the scene has been fully understood or that assets are ready.</p>
    <ol className={styles.sources}>{baseline.coverageItems.map((item, index) => {
      const ids = item.source.recordIds;
      const treatments = response.shots.map((shot, treatmentIndex) => ({ shot, treatmentIndex })).filter(({ shot }) => ids.every(id => shot.sourceIds.includes(id)));
      const partial = response.shots.some(shot => ids.some(id => shot.sourceIds.includes(id)) && !ids.every(id => shot.sourceIds.includes(id)));
      const assets = response.assets.filter(asset => ids.some(id => asset.sourceIds.includes(id)));
      const questions = response.unresolved.filter(question => ids.some(id => question.sourceIds.includes(id)));
      const label = item.presentation.mode === "deliver-exact-dialogue-turns" ? "Preserve the dialogue and delivery" : item.presentation.mode === "perform-complete-action-passage" ? "Perform the complete action" : item.presentation.mode === "establish-source-context" ? "Establish the source context" : "Resolve this source group before approval";
      return <li key={item.id} id={`${prefix}-work-${item.id}`} tabIndex={-1} className={item.presentation.mode === "review-hold" ? styles.warning : undefined}>
        <h6>Requirement {index + 1} · {label}</h6>
        <blockquote>{item.source.originalText}</blockquote>
        {item.source.speaker && <p className={styles.note}>Reviewed speaker: <span className={styles.exact}>{item.source.speaker.text}</span></p>}
        {item.source.dialogue.map(turn => <div key={turn.dialogueId} className={styles.note}>{turn.delivery.length > 0 && <p>Exact delivery: {turn.delivery.map(delivery => delivery.text).join("")}</p>}<p>Dialogue remains linked to its reviewed speaker and its place in the source.</p></div>)}
        <p className={styles.status}>{approved ? "Plan reviewed and approved · execution still separate" : "Needs your review"}</p>
        {treatments.length ? <ul className={styles.treatments}>{treatments.map(({ shot, treatmentIndex }) => <li key={treatmentIndex}><strong>Treatment {treatmentIndex + 1}: {shot.purpose}</strong><p>{shot.description}</p></li>)}</ul> : <p><strong>No treatment yet.</strong> The baseline requirement is still retained. You can write a treatment yourself or leave it visibly unresolved for later production decisions.</p>}
        {!treatments.length && onStartTreatment && <button id={`${prefix}-write-${item.id}`} type="button" onClick={() => onStartTreatment(item.requiredWorkId)}>Write treatment for requirement {index + 1}</button>}
        {partial && <p className={styles.note}>A treatment refers to only part of this group. Review the whole requirement; a partial association is not full treatment coverage.</p>}
        <p className={styles.note}>Assets: {assets.length ? assets.map(asset => `${asset.name} — ${asset.availability === "existing" ? "catalogue reference; suitability and rights need review" : asset.availability === "needs-creation" ? "needs creation" : "unresolved"}`).join("; ") : "not assigned · unresolved"}.</p>
        <p className={styles.note}>Continuity: {assets.some(asset => asset.continuityRefs.length) ? "references proposed below; relevance still needs review" : "no relevance decision recorded; review the approved continuity below"}.</p>
        {questions.map((question, questionIndex) => <p key={questionIndex} className={question.blocking ? styles.warning : styles.note}>{question.blocking ? "Blocks approval: " : "Open decision: "}{question.question}</p>)}
      </li>;
    })}</ol>
    <p className={styles.note}>No automatic continuity updates, asset creation, native edits or rendering. Approval applies to this saved planning revision only.</p>
  </section>;
}
