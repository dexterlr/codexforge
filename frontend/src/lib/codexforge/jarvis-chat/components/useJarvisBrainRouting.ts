"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  MAX_TEACHER_DAILY_LIMIT,
  MIN_TEACHER_DAILY_LIMIT,
  type BrainTeacherPolicy,
  type BrainTeacherPolicyUpdate,
} from "../../chatgpt/brain-teacher-policy";
import { profileIdPattern } from "../../chatgpt/expert-review";

const ACCOUNTS_PATH = "/api/codexforge/chatgpt/accounts";
const POLICY_PATH = "/api/codexforge/chatgpt/brain-policy";
const LOAD_ERROR = "The Brain routing setting is unavailable. Reload it to try again.";
const SAVE_ERROR = "The Brain routing setting could not be saved. Your last confirmed setting is shown.";
const ACCOUNT_DETAILS_ERROR = "You can still send messages. Reload the routing setting to edit this account’s preferences.";
const ACCOUNT_BUSY_RETRY_MS = 150;

class RoutingRequestError extends Error {
  constructor(message: string, readonly accountStoreBusy = false) {
    super(message);
  }
}

type RoutingRead = {
  generation: number;
  accountLabel: string | null;
  policy: BrainTeacherPolicy | null;
  error: string | null;
};

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function validDailyLimit(value: unknown): value is number {
  return count(value) && value >= MIN_TEACHER_DAILY_LIMIT && value <= MAX_TEACHER_DAILY_LIMIT;
}

function readAttempt(value: unknown): BrainTeacherPolicy["latestAttempt"] {
  if (value === null) return null;
  const attempt = object(value);
  if (!attempt || typeof attempt.startedAt !== "string" || !Number.isFinite(Date.parse(attempt.startedAt)) ||
    (attempt.status !== "pending" && attempt.status !== "completed" && attempt.status !== "failed" && attempt.status !== "uncertain") ||
    (attempt.inputTokens !== null && !count(attempt.inputTokens)) ||
    (attempt.outputTokens !== null && !count(attempt.outputTokens))) {
    throw new RoutingRequestError(LOAD_ERROR);
  }
  return { startedAt: attempt.startedAt, status: attempt.status, inputTokens: attempt.inputTokens, outputTokens: attempt.outputTokens };
}

function readPolicy(value: unknown): BrainTeacherPolicy {
  const item = object(value);
  if (!item || (item.profileId !== null && (typeof item.profileId !== "string" || !profileIdPattern.test(item.profileId))) ||
    typeof item.available !== "boolean" || typeof item.enabled !== "boolean" ||
    (item.profileId === null && (item.available || item.enabled)) || !validDailyLimit(item.dailyLimit) ||
    !count(item.usedToday) ||
    item.remainingToday !== (item.profileId === null ? 0 : Math.max(0, item.dailyLimit - item.usedToday)) ||
    typeof item.dayUtc !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(item.dayUtc)) {
    throw new RoutingRequestError(LOAD_ERROR);
  }
  return {
    profileId: item.profileId, available: item.available, enabled: item.enabled, dailyLimit: item.dailyLimit,
    dayUtc: item.dayUtc, usedToday: item.usedToday, remainingToday: item.remainingToday,
    latestAttempt: readAttempt(item.latestAttempt),
  };
}

function readActiveAccount(value: unknown) {
  const status = object(value);
  if (!status || !Array.isArray(status.profiles)) throw new RoutingRequestError(LOAD_ERROR);
  if (status.activeProfileId === null) return null;
  if (typeof status.activeProfileId !== "string" || !profileIdPattern.test(status.activeProfileId)) {
    throw new RoutingRequestError(LOAD_ERROR);
  }
  const profileId = status.activeProfileId;
  const active = status.profiles.map(object).find((profile) => profile?.profileId === profileId);
  if (typeof active?.displayLabel !== "string" || !active.displayLabel.trim()) throw new RoutingRequestError(LOAD_ERROR);
  return { profileId, label: active.displayLabel };
}

async function request(path: typeof POLICY_PATH | typeof ACCOUNTS_PATH, signal: AbortSignal, change?: BrainTeacherPolicyUpdate) {
  const response = await fetch(path, {
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal,
    ...(change && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(change),
    }),
  });
  const payload = object(await response.json().catch(() => null));
  if (!response.ok || payload?.ok !== true) {
    const problem = object(payload?.error);
    const message = problem?.message;
    throw new RoutingRequestError(
      typeof message === "string" && message.trim() && message.length <= 240
        ? message
        : change ? SAVE_ERROR : LOAD_ERROR,
      response.status === 409 && problem?.code === "account_store_busy"
    );
  }
  return payload;
}

async function loadAccountLabel(signal: AbortSignal) {
  let payload;
  try {
    payload = await request(ACCOUNTS_PATH, signal);
  } catch (error) {
    if (!(error instanceof RoutingRequestError) || !error.accountStoreBusy) throw error;
    await new Promise((resolve) => globalThis.setTimeout(resolve, ACCOUNT_BUSY_RETRY_MS));
    signal.throwIfAborted();
    payload = await request(ACCOUNTS_PATH, signal);
  }
  return readActiveAccount(payload.result);
}

async function loadRouting(signal: AbortSignal): Promise<Omit<RoutingRead, "generation">> {
  let policy;
  try {
    policy = readPolicy((await request(POLICY_PATH, signal)).policy);
  } catch (error) {
    return { accountLabel: null, policy: null, error: error instanceof RoutingRequestError ? error.message : LOAD_ERROR };
  }
  if (policy.profileId === null) return { accountLabel: null, policy, error: null };

  let account;
  try {
    account = await loadAccountLabel(signal);
  } catch {
    return { accountLabel: null, policy, error: ACCOUNT_DETAILS_ERROR };
  }
  if (policy.profileId !== account?.profileId) {
    return {
      accountLabel: account?.label ?? null,
      policy: null,
      error: "The active ChatGPT account changed. Reload the setting before making changes.",
    };
  }
  return { accountLabel: account.label, policy, error: null };
}

export function useJarvisBrainRouting(active = true) {
  const [generation, setGeneration] = useState(0);
  const [read, setRead] = useState<RoutingRead | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const saveRequest = useRef<AbortController | null>(null);
  const current = active ? read : null;
  const loading = active && current?.generation !== generation;
  const policy = current?.policy ?? null;

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void loadRouting(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setRead({ ...result, generation });
      setSaveError(null);
      setSaving(false);
    });
    return () => {
      controller.abort();
      saveRequest.current?.abort();
      saveRequest.current = null;
    };
  }, [active, generation]);

  const reload = useCallback(() => {
    if (!active || saveRequest.current) return;
    setGeneration((previous) => previous + 1);
  }, [active]);

  async function update(enabled: boolean, dailyLimit?: number) {
    if (loading || !current?.accountLabel || !policy?.profileId || !policy.available || saveRequest.current ||
      (dailyLimit !== undefined && !validDailyLimit(dailyLimit))) return;
    const controller = new AbortController();
    saveRequest.current = controller;
    const change: BrainTeacherPolicyUpdate = {
      profileId: policy.profileId,
      enabled,
      ...(dailyLimit === undefined ? {} : { dailyLimit }),
    };
    setSaving(true);
    setSaveError(null);
    try {
      const payload = await request(POLICY_PATH, controller.signal, change);
      if (controller.signal.aborted) return;
      const confirmed = readPolicy(payload.policy);
      if (confirmed.profileId !== change.profileId || !confirmed.available || confirmed.enabled !== change.enabled ||
        (change.dailyLimit !== undefined && confirmed.dailyLimit !== change.dailyLimit)) {
        throw new RoutingRequestError(SAVE_ERROR);
      }
      setRead((previous) => previous?.generation === generation ? { ...previous, policy: confirmed, error: null } : previous);
    } catch (error) {
      if (!controller.signal.aborted) setSaveError(error instanceof RoutingRequestError ? error.message : SAVE_ERROR);
    } finally {
      if (saveRequest.current === controller) saveRequest.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return {
    policy,
    sendReady: policy !== null && saveError === null,
    accountLabel: current?.accountLabel ?? null,
    loading,
    saving: active && saving,
    error: active ? saveError ?? current?.error ?? null : null,
    update,
    reload,
  };
}
