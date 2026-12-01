import "server-only";
import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { ChatGPTAccountsError, createChatGPTAccountDataProtector, getChatGPTAccountsService, type ChatGPTAccountsService } from "./accounts.server";
import type { ChatGPTAccountsStatus } from "./accounts.types";
import {
  DEFAULT_TEACHER_DAILY_LIMIT, MIN_TEACHER_DAILY_LIMIT, MAX_TEACHER_DAILY_LIMIT,
  type BrainTeacherPolicy, type BrainTeacherPolicyUpdate, type BrainTeacherReason,
} from "./brain-teacher-policy";
import { ExpertReviewError, profileIdPattern, reviewModelPattern, type ExpertReviewResult } from "./expert-review";

type Value = string | number | null;
type Database = {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...args: Value[]): Record<string, Value> | undefined;
    run(...args: Value[]): { changes: number | bigint };
  };
  close(): void;
};
export type Consultation = { result: ExpertReviewResult | null; reason: BrainTeacherReason; profileId?: string };
type Generate = (profileId: string) => Promise<ExpertReviewResult>;
type Registration = ReturnType<typeof registration>;
type Receipt = NonNullable<BrainTeacherPolicy["latestAttempt"]>;
type Outcome = { status: Exclude<Receipt["status"], "pending">; reason: BrainTeacherReason; result: ExpertReviewResult | null };
type PriorAttempt = { reason: BrainTeacherReason } | { replay: string; owner: string };
const PENDING_WINDOW_MS = 5 * 60_000;

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function turnDigest(key: string): string | null {
  return typeof key === "string" && key.trim() && key.length <= 512 ? hash(key) : null;
}

function registration(status: ChatGPTAccountsStatus) {
  const profile = status.profiles.find(entry => entry.active && entry.profileId === status.activeProfileId);
  if (!profile) return null;
  return {
    profileId: profile.profileId,
    owner: hash(JSON.stringify([status.hostId, profile.profileId])),
    available: profile.connected && profile.planUsageEnabled && !profile.reauthorizationRequired,
  };
}

function openDatabase(root: string, readOnly: boolean): Database | null {
  if (!path.isAbsolute(root) || /^[/\\]{2}/.test(root) || path.relative(root, realpathSync.native(root))) {
    throw new Error("Unexpected teacher policy directory.");
  }
  const file = path.join(root, "brain-teacher-policy.sqlite");
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    const stat = lstatSync(file + suffix, { throwIfNoEntry: false });
    if (readOnly && !suffix && !stat) return null;
    if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)) throw new Error("Unexpected teacher policy file.");
  }
  const sqlite = process.getBuiltinModule("node:sqlite") as { DatabaseSync: new (file: string, options: { readOnly: boolean }) => Database };
  return new sqlite.DatabaseSync(file, { readOnly });
}

function readExisting<T>(root: string, read: (db: Database) => T): T | null {
  const db = openDatabase(root, true);
  if (!db) return null;
  try {
    db.exec("PRAGMA busy_timeout = 5000; BEGIN;");
    return read(db);
  } finally { db.close(); }
}

function transaction<T>(root: string, operate: (db: Database) => T): T {
  const db = openDatabase(root, false)!;
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = FULL;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS preferences (
        owner TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        daily_limit INTEGER NOT NULL CHECK (daily_limit BETWEEN 1 AND 10)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS attempts (
        turn TEXT PRIMARY KEY, owner TEXT NOT NULL, day TEXT NOT NULL, started TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending','completed','failed','uncertain')),
        reason TEXT NOT NULL, input_tokens INTEGER, output_tokens INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS attempts_owner_day ON attempts(owner, day);
      CREATE TABLE IF NOT EXISTS completed_results (turn TEXT PRIMARY KEY, protected_result TEXT NOT NULL) STRICT;
    `);
    const value = operate(db);
    db.exec("COMMIT");
    return value;
  } finally {
    // SQLite rolls an uncommitted transaction back when the connection closes.
    db.close();
  }
}

function preferences(db: Database, owner: string) {
  const row = db.prepare("SELECT enabled, daily_limit FROM preferences WHERE owner = ?").get(owner);
  return { enabled: row?.enabled === 1, dailyLimit: Number(row?.daily_limit ?? DEFAULT_TEACHER_DAILY_LIMIT) };
}

function usedToday(db: Database, owner: string, day: string) {
  return Number(db.prepare("SELECT COUNT(*) AS count FROM attempts WHERE owner = ? AND day = ?").get(owner, day)!.count);
}

function pendingStatus(started: Value, now: string): "pending" | "uncertain" {
  const elapsed = Date.parse(now) - Date.parse(String(started));
  return elapsed >= 0 && elapsed < PENDING_WINDOW_MS ? "pending" : "uncertain";
}

function policy(db: Database, current: Registration, now: string): BrainTeacherPolicy {
  const dayUtc = now.slice(0, 10);
  if (!current) return {
    profileId: null, available: false, enabled: false, dailyLimit: DEFAULT_TEACHER_DAILY_LIMIT,
    dayUtc, usedToday: 0, remainingToday: 0, latestAttempt: null,
  };
  const settings = preferences(db, current.owner);
  const used = usedToday(db, current.owner, dayUtc);
  const row = db.prepare(`SELECT started, status, input_tokens, output_tokens FROM attempts
    WHERE owner = ? ORDER BY rowid DESC LIMIT 1`).get(current.owner);
  return {
    profileId: current.profileId, available: current.available, ...settings, dayUtc,
    usedToday: used, remainingToday: Math.max(0, settings.dailyLimit - used),
    latestAttempt: row ? {
      startedAt: String(row.started), status: row.status === "pending" ? pendingStatus(row.started, now) : row.status as Receipt["status"],
      inputTokens: row.input_tokens as number | null, outputTokens: row.output_tokens as number | null,
    } : null,
  };
}

function parseUpdate(raw: unknown): BrainTeacherPolicyUpdate {
  const item = raw as Partial<BrainTeacherPolicyUpdate> | null;
  const limit = item?.dailyLimit;
  if (!item || typeof item !== "object" || Array.isArray(item) ||
    Object.keys(item).some(key => !["profileId", "enabled", "dailyLimit"].includes(key)) ||
    typeof item.profileId !== "string" || !profileIdPattern.test(item.profileId) || typeof item.enabled !== "boolean" ||
    (limit !== undefined && (!Number.isInteger(limit) || limit < MIN_TEACHER_DAILY_LIMIT || limit > MAX_TEACHER_DAILY_LIMIT))) {
    throw new ChatGPTAccountsError(400, "invalid_policy", "Choose an active account, consent setting and daily allowance from 1 to 10.");
  }
  return { profileId: item.profileId, enabled: item.enabled, dailyLimit: limit };
}

function previousAttempt(db: Database, current: Registration, turn: string, now: string): PriorAttempt | null {
  const prior = db.prepare("SELECT owner, reason, started FROM attempts WHERE turn = ?").get(turn);
  if (!prior) return null;
  if (!current?.available) return { reason: "uncertain" };
  if (prior.owner !== current.owner) return { reason: "account_changed" };
  if (!preferences(db, current.owner).enabled) return { reason: "uncertain" };
  if (prior.reason === "pending") return { reason: pendingStatus(prior.started, now) };
  if (prior.reason !== "already_completed") {
    const reason = prior.reason;
    return { reason: reason === "failed" || reason === "provider_limit" ? reason : "uncertain" };
  }
  const saved = db.prepare("SELECT protected_result FROM completed_results WHERE turn = ?").get(turn);
  return typeof saved?.protected_result === "string" ? { replay: saved.protected_result, owner: current.owner } : { reason: "uncertain" };
}

function claim(db: Database, current: NonNullable<Registration>, turn: string, now: string): PriorAttempt | null {
  const settings = preferences(db, current.owner);
  if (!settings.enabled) return { reason: "disabled" };
  const prior = previousAttempt(db, current, turn, now);
  if (prior) return prior;
  const day = now.slice(0, 10);
  if (usedToday(db, current.owner, day) >= settings.dailyLimit) return { reason: "daily_limit" };
  db.prepare(`INSERT INTO attempts (turn, owner, day, started, status, reason)
    VALUES (?, ?, ?, ?, 'pending', 'pending')`).run(turn, current.owner, day, now);
  return null;
}

function tokens(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function checkedResult(result: ExpertReviewResult | undefined): ExpertReviewResult | null {
  if (!result || typeof result.id !== "string" || !result.id.trim() || result.id.length > 256 ||
    typeof result.model !== "string" || !reviewModelPattern.test(result.model) ||
    typeof result.text !== "string" || !result.text.trim() || result.text.length > 16000) return null;
  return { id: result.id, model: result.model, text: result.text, inputTokens: tokens(result.inputTokens), outputTokens: tokens(result.outputTokens) };
}

async function generateOnce(generate: Generate, profileId: string): Promise<Outcome> {
  try {
    const result = checkedResult(await generate(profileId));
    return result ? { result, status: "completed", reason: "completed" } : { result: null, status: "uncertain", reason: "uncertain" };
  } catch (error) {
    if (error instanceof ExpertReviewError || error instanceof ChatGPTAccountsError) {
      if (error.status === 429) return { result: null, status: "failed", reason: "provider_limit" };
      if (error.code === "review_pending" || error.status === 408) return { result: null, status: "uncertain", reason: "uncertain" };
      if (error.status < 500) return { result: null, status: "failed", reason: "failed" };
    }
    // An interrupted response can already have incurred usage.
    return { result: null, status: "uncertain", reason: "uncertain" };
  }
}

export function createBrainTeacherPolicy(
  withRegistration: ChatGPTAccountsService["withRegistrationSnapshot"],
  protector: ReturnType<typeof createChatGPTAccountDataProtector>,
  now: () => number = Date.now,
) {
  const stamp = () => new Date(now()).toISOString();
  function getPolicy() {
    return withRegistration((status, root) => transaction(root, db => policy(db, registration(status), stamp())));
  }

  async function updatePolicy(raw: unknown) {
    const input = parseUpdate(raw);
    return withRegistration((status, root) => {
      const current = registration(status);
      if (!current || current.profileId !== input.profileId) {
        throw new ChatGPTAccountsError(409, "account_changed", "The active ChatGPT account changed. Reload the setting.");
      }
      if (input.enabled && !current.available) {
        throw new ChatGPTAccountsError(409, "disconnected", "Reconnect the active ChatGPT account with plan access before enabling this setting.");
      }
      return transaction(root, db => {
        const limit = input.dailyLimit ?? preferences(db, current.owner).dailyLimit;
        db.prepare(`INSERT INTO preferences (owner, enabled, daily_limit) VALUES (?, ?, ?)
          ON CONFLICT(owner) DO UPDATE SET enabled = excluded.enabled, daily_limit = excluded.daily_limit`)
          .run(current.owner, Number(input.enabled), limit);
        return policy(db, current, stamp());
      });
    });
  }

  function releaseResult(owner: string, result: ExpertReviewResult, reason: "completed" | "already_completed") {
    return withRegistration((status, root): Consultation => {
      const current = registration(status);
      if (!current?.available) return { result: null, reason: "uncertain" };
      if (current.owner !== owner) return { result: null, reason: "account_changed" };
      if (!readExisting(root, db => preferences(db, owner).enabled)) return { result: null, reason: "uncertain" };
      return { result, profileId: current.profileId, reason };
    });
  }

  async function reopen(turn: string, owner: string, replay: string): Promise<Consultation> {
    if (!replay || replay.length > 512_000) return { result: null, reason: "uncertain" };
    const plain = await protector.unprotect(Buffer.from(replay, "base64"));
    const saved = JSON.parse(Buffer.from(plain).toString("utf8"));
    const result = checkedResult(saved.result);
    if (saved.owner !== owner || saved.turn !== turn || !result) return { result: null, reason: "uncertain" };
    return releaseResult(owner, result, "already_completed");
  }

  /** Recovery lookup only. A null means this turn has no claim in the local ledger. */
  async function readBrainTeacherConsultation(turnKey: string): Promise<Consultation | null> {
    const turn = turnDigest(turnKey);
    if (!turn) return { result: null, reason: "invalid_turn" };
    try {
      const prior = await withRegistration((status, root) =>
        readExisting(root, db => previousAttempt(db, registration(status), turn, stamp())));
      if (!prior) return null;
      if ("reason" in prior) return { result: null, reason: prior.reason };
      return await reopen(turn, prior.owner, prior.replay);
    } catch {
      return { result: null, reason: "uncertain" };
    }
  }

  // turnKey must identify the original user turn, including on transport/UI retries.
  // generate must use this exact profile with getActiveChatGPTReviewAccess and issue at most one inference.
  async function runBrainTeacherConsultation(turnKey: string, generate: Generate): Promise<Consultation> {
    const turn = turnDigest(turnKey);
    if (!turn) return { result: null, reason: "invalid_turn" };
    let possibleSpend = false;
    try {
      const decision = await withRegistration((status, root) => {
        const current = registration(status);
        if (!current?.available) return { reason: "disconnected" } as const;
        const prior = transaction(root, db => claim(db, current, turn, stamp()));
        if (prior && "reason" in prior) return { reason: prior.reason };
        possibleSpend = true;
        if (prior) return prior;
        // The claim is durable. Start transport before releasing the registration lock;
        // the wrapper allows the lock to release without waiting for the provider.
        return { root, owner: current.owner, outcome: generateOnce(generate, current.profileId) };
      });
      if ("reason" in decision && decision.reason) return { result: null, reason: decision.reason };
      if ("replay" in decision) return await reopen(turn, decision.owner, decision.replay);
      const outcome = await decision.outcome;
      const result = outcome.result;
      const encrypted = result && Buffer.from(await protector.protect(
        Buffer.from(JSON.stringify({ turn, owner: decision.owner, result })),
      )).toString("base64");
      transaction(decision.root, db => {
        const saved = db.prepare(`UPDATE attempts SET status = ?, reason = ?, input_tokens = ?, output_tokens = ?
          WHERE turn = ? AND owner = ? AND status = 'pending'`).run(
          outcome.status, result ? "already_completed" : outcome.reason,
          result?.inputTokens ?? null, result?.outputTokens ?? null, turn, decision.owner,
        );
        if (Number(saved.changes) !== 1) throw new Error("Missing teacher attempt.");
        if (encrypted) db.prepare("INSERT INTO completed_results VALUES (?, ?)").run(turn, encrypted);
      });
      if (!result) return { result: null, reason: outcome.reason };
      return await releaseResult(decision.owner, result, "completed");
    } catch {
      return { result: null, reason: possibleSpend ? "uncertain" : "unavailable" };
    }
  }
  return { getPolicy, updatePolicy, runBrainTeacherConsultation, readBrainTeacherConsultation };
}

const service = createBrainTeacherPolicy(read => getChatGPTAccountsService().withRegistrationSnapshot(read), createChatGPTAccountDataProtector());
export const { getPolicy: getBrainTeacherPolicy, updatePolicy: updateBrainTeacherPolicy, runBrainTeacherConsultation, readBrainTeacherConsultation } = service;
