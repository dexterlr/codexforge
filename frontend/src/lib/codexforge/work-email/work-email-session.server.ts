import "server-only";
import { randomBytes } from "node:crypto";
import type { WorkEmailProvider } from "./work-email-types";

export type MailConnection = {
  accessToken: string;
  expiresAt: number;
  email?: string;
  gmailMailboxKey?: string;
};

export type PendingConsent = {
  provider: WorkEmailProvider;
  state: string;
  verifier: string;
  redirectUri: string;
  conversationId: string | null;
  expiresAt: number;
};

type MailAccount = { connection?: MailConnection; pending?: PendingConsent };
type MailSession = {
  id: string;
  origin: string;
  expiresAt: number;
  accounts: Partial<Record<WorkEmailProvider, MailAccount>>;
};

export const MAIL_SESSION_COOKIE = "jarvis_work_email";
export const MAIL_SESSION_SECONDS = 4 * 60 * 60;
export const CONSENT_WINDOW_MS = 10 * 60 * 1000;
const runtime = globalThis as typeof globalThis & {
  __jarvisWorkEmailSessions?: Map<string, MailSession>;
};
const sessions = runtime.__jarvisWorkEmailSessions ??= new Map<string, MailSession>();

function pruneSessions() {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (session.expiresAt <= now) {
      sessions.delete(id);
      continue;
    }
    for (const account of Object.values(session.accounts)) {
      if (account.pending && account.pending.expiresAt <= now) delete account.pending;
      if (account.connection && account.connection.expiresAt <= now) delete account.connection;
    }
  }
}

export function findMailSession(id: string | undefined, origin: string) {
  pruneSessions();
  const session = id && sessions.get(id);
  return session && session.origin === origin ? session : undefined;
}

export function newMailSession(origin: string): MailSession {
  pruneSessions();
  if (sessions.size >= 64) throw new Error("Local email session limit reached.");
  const id = randomBytes(32).toString("base64url");
  const session = { id, origin, expiresAt: Date.now() + MAIL_SESSION_SECONDS * 1000, accounts: {} };
  sessions.set(id, session);
  return session;
}

export function startConsent(session: MailSession, pending: PendingConsent) {
  const existing = session.accounts[pending.provider];
  session.accounts[pending.provider] = { connection: existing?.connection, pending };
}

export function takeConsent(session: MailSession, state: string, redirectUri: string) {
  for (const account of Object.values(session.accounts)) {
    const pending = account.pending;
    if (!pending || pending.state !== state || pending.redirectUri !== redirectUri) continue;
    delete account.pending;
    if (pending.expiresAt <= Date.now()) return;
    // Revoking access or starting another sign-in replaces the account slot.
    return {
      pending,
      save(connection: MailConnection) {
        if (session.accounts[pending.provider] !== account || session.expiresAt <= Date.now()) return false;
        account.connection = connection;
        return true;
      },
    };
  }
}
