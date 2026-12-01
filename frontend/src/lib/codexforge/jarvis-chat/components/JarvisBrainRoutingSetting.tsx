"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { MAX_TEACHER_DAILY_LIMIT, MIN_TEACHER_DAILY_LIMIT } from "../../chatgpt/brain-teacher-policy";
import { EXPERT_REVIEW_PATH } from "../../chatgpt/review-handoff";
import styles from "./JarvisBrainRoutingSetting.module.css";

export type JarvisBrainRoutingMode = "loading" | "unavailable" | "local-only" | "automatic";

type JarvisBrainRoutingSettingProps = Readonly<{
  accountLabel: string | null;
  accountDetailsUnavailable?: boolean;
  mode: JarvisBrainRoutingMode;
  available?: boolean;
  allowance?: string | null;
  dailyLimit?: number;
  saving: boolean;
  error: string | null;
  onChange: (allow: boolean) => void;
  onDailyLimitChange?: (limit: number) => void;
  onRetry?: () => void;
}>;

const MODE_LABELS: Readonly<Record<JarvisBrainRoutingMode, string>> = {
  loading: "Loading setting…",
  unavailable: "Setting unavailable",
  "local-only": "Local only",
  automatic: "Automatic routing on",
};

const DAILY_LIMITS = Array.from(
  { length: MAX_TEACHER_DAILY_LIMIT - MIN_TEACHER_DAILY_LIMIT + 1 },
  (_, offset) => MIN_TEACHER_DAILY_LIMIT + offset,
);

function DailyAllowance({
  currentLimit, disabled, onSave,
}: { currentLimit: number; disabled: boolean; onSave: (limit: number) => void }) {
  const id = useId();
  const [draft, setDraft] = useState<{ baseline: number; limit: number } | null>(null);
  const limit = draft?.baseline === currentLimit ? draft.limit : currentLimit;
  const saveDisabled = disabled || currentLimit === limit;

  return (
    <div className={styles.allowance}>
      <div className={styles.limitField}>
        <label htmlFor={id}>Daily ChatGPT limit</label>
        <select id={id} value={limit} disabled={disabled}
          onChange={(event) => setDraft({ baseline: currentLimit, limit: Number(event.target.value) })}>
          {DAILY_LIMITS.map((value) => <option key={value} value={value}>{value}</option>)}
        </select>
      </div>
      <button
        className={styles.retry}
        type="button"
        aria-disabled={saveDisabled || undefined}
        onClick={() => { if (!saveDisabled) onSave(limit); }}
      >
        Save daily allowance
      </button>
    </div>
  );
}

export function JarvisBrainRoutingSetting({
  accountLabel, accountDetailsUnavailable = false, mode, available = true, allowance, dailyLimit, saving, error, onChange, onDailyLimitChange, onRetry,
}: JarvisBrainRoutingSettingProps) {
  const id = useId();
  const stateId = `${id}-state`;
  const scopeId = `${id}-scope`;
  const accountId = `${id}-account`;
  const allowanceId = `${id}-allowance`;
  const connected = Boolean(accountLabel);
  const disconnected = mode === "local-only" && !connected && !accountDetailsUnavailable;
  const needsAccountAccess = connected && !available && (mode === "local-only" || mode === "automatic");
  const visibleMode = needsAccountAccess ? "local-only" : mode;
  const disabled = !connected || !available || mode === "loading" || mode === "unavailable";
  const checked = available && mode === "automatic";
  const canRetry = !saving && (mode === "unavailable" || error !== null) && onRetry !== undefined;
  const showAccountLink = disconnected || needsAccountAccess;
  const description = [stateId, scopeId, connected || disconnected || accountDetailsUnavailable ? accountId : null, allowance ? allowanceId : null]
    .filter(Boolean).join(" ");

  return (
    <section className={styles.setting} aria-label="Brain routing">
      <div className={styles.header}>
        <label className={styles.toggle}>
          <input
            type="checkbox"
            checked={checked}
            disabled={disabled}
            aria-disabled={saving || undefined}
            aria-describedby={description}
            onChange={(event) => {
              if (!saving) onChange(event.currentTarget.checked);
            }}
          />
          <span>Allow Brain to ask ChatGPT</span>
        </label>
        <p className={styles.state} id={stateId} role="status" data-mode={visibleMode}>
          {saving ? "Saving setting…" : MODE_LABELS[visibleMode]}
        </p>
      </div>
      {accountLabel || accountDetailsUnavailable ? (
        <p className={styles.note} id={accountId}>Active ChatGPT account · <strong>{accountLabel ?? "Details unavailable"}</strong></p>
      ) : disconnected ? (
        <p className={styles.note} id={accountId}>Connect a ChatGPT account to use automatic routing.</p>
      ) : null}
      {needsAccountAccess ? <p className={styles.note}>Check this account’s connection and plan access to use automatic routing.</p> : null}
      {allowance ? <p className={styles.note} id={allowanceId}>ChatGPT allowance · <strong>{allowance}</strong></p> : null}
      {dailyLimit !== undefined && onDailyLimitChange && connected && available && mode !== "unavailable" ? (
        <DailyAllowance currentLimit={dailyLimit} disabled={disabled || saving} onSave={onDailyLimitChange} />
      ) : null}
      <p className={styles.note} id={scopeId}>
        On Send, Brain can ask ChatGPT for a short method based on the current question. Your question text,
        chat history and files stay local. Brain chooses the model.
      </p>
      {error ? <p className={styles.error} role="alert">{error}</p> : null}
      {showAccountLink || canRetry ? (
        <div className={styles.actions}>
          {showAccountLink ? <Link href={EXPERT_REVIEW_PATH} className={styles.link} prefetch={false}>Manage ChatGPT accounts</Link> : null}
          {canRetry ? (
            <button className={styles.retry} type="button" onClick={onRetry}>Reload routing setting</button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
