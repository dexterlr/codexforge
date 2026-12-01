import type { JarvisChatBrainDecision, JarvisChatBrainResultOrigin } from "../jarvis-chat-types";
import styles from "./JarvisChatPanel.module.css";

export function JarvisAnswerProvenance({
  decision,
  origin,
  localModel,
}: Readonly<{
  decision: JarvisChatBrainDecision;
  origin: JarvisChatBrainResultOrigin | null;
  localModel?: string;
}>) {
  const { route, reason, teacherModel, inputTokens, outputTokens, guidance } = decision;
  const source = origin === "brain-memory" ? "Brain memory"
    : origin === "brain-teacher-guided-local" ? "Local model with ChatGPT guidance"
    : origin === "ollama-local" ? "Local model"
    : route === "memory" ? "Brain memory selected"
    : route === "teacher" ? "ChatGPT guidance selected"
    : "Local model selected";
  const noConsultation = route !== "teacher" && teacherModel === null && inputTokens === 0 && outputTokens === 0;
  return (
    <div className={styles.answerProvenance} role="group" aria-label={origin ? "Answer provenance" : "Routing decision"}>
      <strong>{source}</strong>
      {reason && <p className={styles.provenanceReason}>{reason}</p>}
      {localModel && <span>Local reply model · {localModel}</span>}
      {noConsultation ? <span>ChatGPT tokens used · 0</span> : (teacherModel || inputTokens != null || outputTokens != null) && (
        <dl className={styles.teacherUsage} aria-label="ChatGPT consultation">
          {teacherModel && <div><dt>ChatGPT model</dt><dd>{teacherModel}</dd></div>}
          {inputTokens != null && <div><dt>Input tokens</dt><dd>{inputTokens.toLocaleString()}</dd></div>}
          {outputTokens != null && <div><dt>Output tokens</dt><dd>{outputTokens.toLocaleString()}</dd></div>}
        </dl>
      )}
      {guidance && (
        <details className={styles.answerGuidance}>
          <summary>{origin ? "Guidance used" : "Guidance for this turn"}</summary>
          <p>{guidance}</p>
        </details>
      )}
    </div>
  );
}
