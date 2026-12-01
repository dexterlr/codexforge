import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { GmailInboxSearch, WorkEmailInboxPage, WorkEmailMessage, WorkEmailSummary } from "./work-email-types";
import { plainEmailHtml } from "./work-email-text.server";

export type OAuthProvider = "gmail" | "hotmail";

const gmailScope = "https://www.googleapis.com/auth/gmail.readonly";
const graphScope = "https://graph.microsoft.com/Mail.Read";
const microsoftAuthority = "https://login.microsoftonline.com/consumers/oauth2/v2.0";
const gmailInbox = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
const graphInbox = "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages";
const inboxLimit = 10;
const bodyLimit = 8_000;

export class WorkEmailProviderError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function registration(provider: OAuthProvider) {
  const google = provider === "gmail";
  return {
    clientId: (google ? process.env.CODEXFORGE_GMAIL_CLIENT_ID : process.env.CODEXFORGE_HOTMAIL_CLIENT_ID)?.trim(),
    clientSecret: (google ? process.env.CODEXFORGE_GMAIL_CLIENT_SECRET : process.env.CODEXFORGE_HOTMAIL_CLIENT_SECRET)?.trim(),
    authorize: google ? "https://accounts.google.com/o/oauth2/v2/auth" : microsoftAuthority + "/authorize",
    token: google ? "https://oauth2.googleapis.com/token" : microsoftAuthority + "/token",
    scope: google ? gmailScope : graphScope,
  };
}

export function oauthConfigured(provider: OAuthProvider) {
  const app = registration(provider);
  return Boolean(app.clientId && (provider === "hotmail" || app.clientSecret));
}

function connectionConfig(provider: OAuthProvider, redirectUri: string) {
  const app = registration(provider);
  if (!app.clientId || (provider === "gmail" && !app.clientSecret)) {
    throw new WorkEmailProviderError("Set up the provider's application credentials before connecting.", 400);
  }
  const url = URL.canParse(redirectUri) ? new URL(redirectUri) : null;
  if (!url || !["http:", "https:"].includes(url.protocol) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.username || url.password ||
      url.search || url.hash || url.pathname !== "/api/codexforge/work-email/callback") {
    throw new WorkEmailProviderError("Open Work Assistant on localhost and connect from there.", 400);
  }
  return { ...app, clientId: app.clientId };
}

export function beginEmailOAuth(provider: OAuthProvider, redirectUri: string) {
  const app = connectionConfig(provider, redirectUri);
  const verifier = randomBytes(48).toString("base64url");
  const state = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const url = new URL(app.authorize);
  url.search = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: app.scope,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  if (provider === "gmail") url.searchParams.set("access_type", "online");
  return { authorizationUrl: url.toString(), state, verifier };
}

async function jsonRequest<T>(url: string | URL, init: RequestInit, limit: number, tokenExchange = false): Promise<T> {
  const signal = AbortSignal.timeout(15_000);
  try {
    const response = await fetch(url, { ...init, signal, cache: "no-store", redirect: "error" });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429) throw new WorkEmailProviderError("The mail provider is busy. Try again shortly.", 429);
      if (tokenExchange && response.status < 500) throw new WorkEmailProviderError("Sign-in could not be completed. Check the registered callback and start Connect again.", 400);
      if (response.status === 401 || response.status === 403) {
        throw new WorkEmailProviderError("Mail access has expired or was declined. Reconnect this inbox.", 401);
      }
      if (response.status === 404) throw new WorkEmailProviderError("This email is no longer in your inbox. Refresh the list.", 404);
      throw new WorkEmailProviderError("The mail provider could not complete this request. Try again shortly.", 502);
    }
    const reader = response.body?.getReader();
    if (!reader) throw new WorkEmailProviderError("The mail provider returned an empty response.", 502);
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        throw new WorkEmailProviderError("The provider returned more data than Work Assistant can preview.", 413);
      }
      chunks.push(chunk.value);
    }
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    return data as T;
  } catch (error) {
    if (error instanceof WorkEmailProviderError) throw error;
    if (signal.aborted) throw new WorkEmailProviderError("The mail provider took too long. Please try again.", 504);
    throw new WorkEmailProviderError("Work Assistant could not read the provider's response. Please try again.", 502);
  }
}

type TokenReply = { access_token?: string; scope?: string; token_type?: string; expires_in?: number };

function readOnlyGrant(provider: OAuthProvider, granted?: string) {
  if (typeof granted !== "string") return false;
  const scopes = granted.trim().split(/\s+/);
  if (provider === "gmail") return scopes.every(scope => scope === gmailScope);
  const names = scopes.map(scope => scope.toLowerCase().replace(/^https:\/\/graph\.microsoft\.com\//, ""));
  return names.includes("mail.read") && names.every(name => ["mail.read", "openid", "profile", "email"].includes(name));
}

export async function finishEmailOAuth(provider: OAuthProvider, redirectUri: string, code: string, verifier: string) {
  const app = connectionConfig(provider, redirectUri);
  if (!code || code.length > 8192 || !/^[A-Za-z0-9_-]{43,128}$/.test(verifier)) {
    throw new WorkEmailProviderError("The sign-in request is incomplete. Start Connect again.", 400);
  }
  const body = new URLSearchParams({
    client_id: app.clientId,
    code,
    code_verifier: verifier,
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
  });
  if (app.clientSecret) body.set("client_secret", app.clientSecret);
  if (provider === "hotmail") body.set("scope", app.scope);
  const reply = await jsonRequest<TokenReply>(app.token, { method: "POST", body }, 64 * 1024, true);
  if (!readOnlyGrant(provider, reply.scope)) {
    throw new WorkEmailProviderError("The provider did not confirm read-only mail access. Check the app permissions and reconnect.", 403);
  }
  if (typeof reply.access_token !== "string" || reply.access_token.length > 32768 ||
      !/^[A-Za-z0-9._~+/\-]+=*$/.test(reply.access_token) ||
      typeof reply.token_type !== "string" || reply.token_type.toLowerCase() !== "bearer" ||
      typeof reply.expires_in !== "number" || !Number.isFinite(reply.expires_in) || reply.expires_in <= 0) {
    throw new WorkEmailProviderError("The provider returned an incomplete authorization. Reconnect this inbox.", 502);
  }
  return { accessToken: reply.access_token, expiresAt: Date.now() + Math.min(reply.expires_in, 86_400) * 1000 };
}

function getMail<T>(url: URL, token: string, maxBytes: number, preferText = false) {
  const headers = new Headers({ Authorization: "Bearer " + token, Accept: "application/json" });
  if (preferText) headers.set("Prefer", 'outlook.body-content-type="text"');
  return jsonRequest<T>(url, { method: "GET", headers }, maxBytes);
}

function validId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9+_=/\-]{1,1024}$/.test(id);
}

export async function getGmailMailboxKey(token: string) {
  const url = new URL("https://gmail.googleapis.com/gmail/v1/users/me/profile?fields=emailAddress");
  const profile = await getMail<{ emailAddress?: string }>(url, token, 16 * 1024);
  const address = typeof profile.emailAddress === "string" ? profile.emailAddress.trim().toLowerCase() : "";
  if (!/^[^@\s]+@[^@\s]+$/u.test(address)) throw new WorkEmailProviderError("Gmail could not confirm the connected mailbox. Try again.", 502);
  return createHash("sha256").update("gmail-mailbox:" + address).digest("hex");
}

function headerText(value: unknown) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 500) : "";
}

function isoDate(value: string | number | undefined) {
  if (value === undefined) return "";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : "";
}

function bodyPreview(raw: string) {
  const text = raw.replace(/\r\n?/g, "\n").replaceAll("\u0000", "").trim();
  return { body: text.slice(0, bodyLimit), truncated: text.length > bodyLimit };
}

type GraphMessage = {
  id: string; receivedDateTime?: string; subject?: string;
  from?: { emailAddress?: { name?: string; address?: string } };
  body?: { contentType?: string; content?: string };
};

function graphSummary(message: GraphMessage): WorkEmailSummary {
  const sender = message.from?.emailAddress;
  const name = headerText(sender?.name);
  const address = headerText(sender?.address);
  return {
    id: message.id, subject: headerText(message.subject),
    from: name && address && name !== address ? name + " <" + address + ">" : address || name,
    date: isoDate(message.receivedDateTime),
  };
}

type GmailPart = {
  mimeType?: string; filename?: string; headers?: { name: string; value: string }[];
  body?: { attachmentId?: string; data?: string }; parts?: GmailPart[];
};
type GmailMessage = { id: string; labelIds?: string[]; internalDate?: string; payload?: GmailPart };

function gmailHeader(part: GmailPart | undefined, header: string) {
  return headerText(part?.headers?.find(item => item.name?.toLowerCase() === header)?.value);
}

function gmailSummary(message: GmailMessage): WorkEmailSummary {
  return {
    id: message.id, subject: gmailHeader(message.payload, "subject"),
    from: gmailHeader(message.payload, "from"), date: isoDate(message.internalDate ? Number(message.internalDate) : undefined),
  };
}

function gmailBody(root?: GmailPart) {
  // Only inline text from the message itself is eligible. Prefer the plain alternative.
  const pending = root ? [root] : [];
  let html: GmailPart | undefined;
  let plain: GmailPart | undefined;
  while (pending.length) {
    const part = pending.pop()!;
    if (part.filename || part.body?.attachmentId || /^attachment\b/i.test(gmailHeader(part, "content-disposition"))) continue;
    const type = part.mimeType?.toLowerCase();
    if (type === "text/plain" && part.body?.data) { plain = part; break; }
    if (type === "text/html" && part.body?.data) html ??= part;
    if (type?.startsWith("multipart/") && Array.isArray(part.parts)) {
      for (let index = part.parts.length - 1; index >= 0; index--) pending.push(part.parts[index]);
    }
  }
  const part = plain ?? html;
  if (!part?.body?.data) return "";
  const bytes = Buffer.from(part.body.data, "base64url");
  const charset = gmailHeader(part, "content-type").match(/charset\s*=\s*["']?([\w.-]+)/i)?.[1];
  let decoded: string;
  try { decoded = new TextDecoder(charset ?? "utf-8").decode(bytes); }
  catch { decoded = bytes.toString("utf8"); }
  return plain ? decoded : plainEmailHtml(decoded);
}

async function gmailInboxItem(token: string, id: string, full: boolean) {
  const url = new URL(gmailInbox + "/" + encodeURIComponent(id));
  url.searchParams.set("format", full ? "full" : "metadata");
  url.searchParams.set("fields", full ? "id,labelIds,internalDate,payload" : "id,labelIds,internalDate,payload/headers");
  if (!full) {
    url.searchParams.append("metadataHeaders", "From");
    url.searchParams.append("metadataHeaders", "Subject");
  }
  const item = await getMail<GmailMessage>(url, token, full ? 2 * 1024 * 1024 : 64 * 1024);
  if (item.id !== id || !item.labelIds?.includes("INBOX")) {
    throw new WorkEmailProviderError("This email is no longer in your inbox. Refresh the list.", 404);
  }
  return item;
}

export async function listOAuthInbox(provider: OAuthProvider, token: string): Promise<WorkEmailSummary[]> {
  if (provider === "hotmail") {
    const url = new URL(graphInbox);
    url.search = new URLSearchParams({
      "$top": String(inboxLimit), "$orderby": "receivedDateTime desc", "$select": "id,subject,from,receivedDateTime",
    }).toString();
    const list = await getMail<{ value: GraphMessage[] }>(url, token, 512 * 1024);
    if (!Array.isArray(list.value)) throw new WorkEmailProviderError("The provider returned an incomplete inbox.", 502);
    return list.value.slice(0, inboxLimit).filter(item => validId(item?.id)).map(graphSummary);
  }
  return (await listGmailInboxPage(token)).messages;
}

export async function listGmailInboxPage(token: string, pageToken?: string, search?: GmailInboxSearch): Promise<WorkEmailInboxPage> {
  const url = new URL(gmailInbox);
  url.search = new URLSearchParams({ labelIds: "INBOX", maxResults: String(inboxLimit), fields: "messages/id,nextPageToken" }).toString();
  if (pageToken) url.searchParams.set("pageToken", pageToken);
  if (search) url.searchParams.set("q", (search.field === "sender" ? "from" : "subject") + ':"' + search.text + '"');
  const list = await getMail<{ messages?: { id: string }[]; nextPageToken?: string }>(url, token, 64 * 1024);
  if (list.messages !== undefined && !Array.isArray(list.messages)) {
    throw new WorkEmailProviderError("The provider returned an incomplete inbox.", 502);
  }
  const ids = (list.messages ?? []).slice(0, inboxLimit).map(item => item?.id).filter(validId);
  const summaries: WorkEmailSummary[] = [];
  for (let start = 0; start < ids.length; start += 4) {
    const batch = await Promise.all(ids.slice(start, start + 4).map(async id => {
      try { return gmailSummary(await gmailInboxItem(token, id, false)); }
      catch (error) {
        if (error instanceof WorkEmailProviderError && error.status === 404) return null;
        throw error;
      }
    }));
    for (const item of batch) if (item) summaries.push(item);
  }
  return { messages: summaries, nextPageToken: list.nextPageToken };
}

export async function readOAuthMessage(provider: OAuthProvider, token: string, id: string): Promise<WorkEmailMessage> {
  if (!validId(id)) throw new WorkEmailProviderError("Choose a message from the inbox list.", 400);
  if (provider === "gmail") {
    const item = await gmailInboxItem(token, id, true);
    const summary = gmailSummary(item);
    const text = gmailBody(item.payload);
    // A lookup in a reconnected inbox must still identify the original message.
    const sourceFingerprint = createHash("sha256").update(JSON.stringify([
      id, gmailHeader(item.payload, "message-id"), summary.date, summary.from,
      gmailHeader(item.payload, "to"), summary.subject, text,
    ])).digest("hex");
    return { ...summary, ...bodyPreview(text), sourceFingerprint };
  }
  const url = new URL(graphInbox + "/" + encodeURIComponent(id));
  url.searchParams.set("$select", "id,subject,from,receivedDateTime,body");
  const item = await getMail<GraphMessage>(url, token, 2 * 1024 * 1024, true);
  if (item.id !== id) throw new WorkEmailProviderError("The provider could not find this message.", 404);
  const raw = item.body?.content ?? "";
  const content = item.body?.contentType?.toLowerCase() === "html" ? plainEmailHtml(raw) : raw;
  return { ...graphSummary(item), ...bodyPreview(content) };
}
