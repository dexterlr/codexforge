import "server-only";

import { ImapFlow, type FetchMessageObject, type ImapFlowError, type MailboxObject, type MessageStructureObject } from "imapflow";
import { plainEmailHtml } from "./work-email-text.server";
import type { WorkEmailMessage, WorkEmailSummary } from "./work-email-types";

const inboxLimit = 20;
const downloadLimit = 64 * 1024;
const bodyLimit = 6000;

export class AolReadError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
  }
}

async function withInbox<T>(
  email: string,
  accessToken: string,
  read: (client: ImapFlow, mailbox: MailboxObject) => Promise<T>,
): Promise<T> {
  const client = new ImapFlow({
    host: "imap.aol.com",
    port: 993,
    secure: true,
    tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
    auth: { user: email, accessToken },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 12000,
    maxLiteralSize: 256 * 1024,
    maxLineLength: 256 * 1024,
    maxResponseSize: 512 * 1024,
    maxResponseTokens: 16000,
  });
  // A socket error also rejects the in-flight command. Never log its raw OAuth response.
  client.on("error", () => {});
  let timedOut = false;
  const deadline = setTimeout(() => {
    timedOut = true;
    client.close();
  }, 25000);
  try {
    await client.connect();
    const mailbox = await client.mailboxOpen("INBOX", { readOnly: true });
    if (!mailbox.readOnly || !mailbox.uidValidity) {
      throw new AolReadError("AOL could not open this inbox in read-only mode.");
    }
    return await read(client, mailbox);
  } catch (error) {
    if (error instanceof AolReadError) throw error;
    const providerError = error as ImapFlowError | undefined;
    if (timedOut || ["CONNECT_TIMEOUT", "GREETING_TIMEOUT", "ETIMEDOUT", "ETIMEOUT"].includes(providerError?.code ?? "")) {
      throw new AolReadError("AOL took too long to respond. Try again.", 504);
    }
    if (providerError?.authenticationFailed) {
      throw new AolReadError("AOL did not accept this connection. Reconnect your account to read the inbox.", 401);
    }
    throw new AolReadError("AOL could not read the inbox. Try again or reconnect your account.");
  } finally {
    clearTimeout(deadline);
    client.close();
  }
}

function summary(row: FetchMessageObject, mailbox: MailboxObject): WorkEmailSummary {
  const sender = row.envelope?.from?.[0];
  const from = sender?.name && sender.address ? `${sender.name} <${sender.address}>` : sender?.address || sender?.name;
  const date = new Date(row.internalDate || row.envelope?.date || "");
  return {
    id: `${mailbox.uidValidity}.${row.uid}`,
    subject: row.envelope?.subject?.slice(0, 500) || "(No subject)",
    from: from?.slice(0, 500) || "",
    date: Number.isFinite(date.getTime()) ? date.toISOString() : "",
  };
}

export function listAolInbox(email: string, accessToken: string): Promise<WorkEmailSummary[]> {
  return withInbox(email, accessToken, async (client, mailbox) => {
    if (mailbox.exists === 0) return [];
    const first = Math.max(1, mailbox.exists - inboxLimit + 1);
    const rows = await client.fetchAll(`${first}:${mailbox.exists}`, { uid: true, envelope: true, internalDate: true });
    return rows.sort((a, b) => b.uid - a.uid).map(row => summary(row, mailbox));
  });
}

function messageTextPart(root: MessageStructureObject): MessageStructureObject | undefined {
  if (root.disposition === "attachment" || root.dispositionParameters?.filename || root.parameters?.name) return;
  if (root.type === "text/plain" || root.type === "text/html") return root;
  if (!root.type.startsWith("multipart/")) return;
  let html: MessageStructureObject | undefined;
  for (const child of root.childNodes ?? []) {
    const part = messageTextPart(child);
    if (part?.type === "text/plain") return part;
    html ??= part;
  }
  return html;
}

export async function readAolMessage(email: string, accessToken: string, id: string): Promise<WorkEmailMessage> {
  const match = /^([1-9]\d{0,9})\.([1-9]\d{0,9})$/.exec(id);
  if (!match || Number(match[1]) > 0xffffffff || Number(match[2]) > 0xffffffff) {
    throw new AolReadError("Invalid AOL message.", 400);
  }
  const missing = "This message is no longer in the AOL inbox. Refresh the inbox and try again.";
  return withInbox(email, accessToken, async (client, mailbox) => {
    if (mailbox.uidValidity.toString() !== match[1]) throw new AolReadError(missing, 404);
    const uid = Number(match[2]);
    const row = await client.fetchOne(uid, { uid: true, envelope: true, internalDate: true, bodyStructure: true }, { uid: true });
    if (!row || row.uid !== uid) throw new AolReadError(missing, 404);
    const headers = summary(row, mailbox);
    const part = row.bodyStructure && messageTextPart(row.bodyStructure);
    if (!part) return { ...headers, body: "", truncated: false };

    // ImapFlow fetches the selected part using BODY.PEEK and decodes its charset and transfer encoding.
    const { content } = await client.download(uid, part.part ?? "1", {
      uid: true,
      maxBytes: downloadLimit + 1,
      chunkSize: 16 * 1024,
    });
    if (!content) throw new AolReadError(missing, 404);
    const chunks: Buffer[] = [];
    for await (const chunk of content) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    const raw = bytes.subarray(0, downloadLimit).toString("utf8");
    const text = part.type === "text/html" ? plainEmailHtml(raw) : raw.trim();
    return { ...headers, body: text.slice(0, bodyLimit), truncated: bytes.length > downloadLimit || text.length > bodyLimit };
  });
}
