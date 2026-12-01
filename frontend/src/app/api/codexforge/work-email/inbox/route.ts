import { type NextRequest } from "next/server";
import { AolReadError, listAolInbox, readAolMessage } from "@/lib/codexforge/work-email/work-email-aol.server";
import { mailFailure, mailJson, mailRequest } from "@/lib/codexforge/work-email/work-email-http.server";
import { getGmailMailboxKey, listGmailInboxPage, listOAuthInbox, readOAuthMessage, WorkEmailProviderError } from "@/lib/codexforge/work-email/work-email-oauth.server";
import { gmailSearchPhrase, isGmailMessageSource, isWorkEmailProvider, type GmailInboxSearch } from "@/lib/codexforge/work-email/work-email-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const { session } = mailRequest(request, "read");
    const params = request.nextUrl.searchParams;
    const provider = params.get("provider");
    if (!isWorkEmailProvider(provider) || params.getAll("provider").length !== 1) {
      return mailJson({ error: "Choose an email provider." }, 400);
    }
    const account = session?.accounts[provider];
    const connection = account?.connection;
    if (!connection) return mailJson({ error: "Sign in to this inbox to see its messages." }, 401);
    const id = params.get("id");
    if (id !== null && (!id || id.length > 1024 || params.getAll("id").length !== 1)) {
      return mailJson({ error: "Choose a message from the inbox." }, 400);
    }
    const fingerprint = params.get("fingerprint");
    const mailboxKey = params.get("mailboxKey");
    if ((fingerprint !== null || mailboxKey !== null) && (provider !== "gmail" || params.getAll("fingerprint").length !== 1 ||
        params.getAll("mailboxKey").length !== 1 || !isGmailMessageSource({ mailboxKey, id, fingerprint }))) {
      return mailJson({ error: "This source reference is invalid." }, 400);
    }
    const pageToken = params.get("pageToken");
    if (pageToken !== null && (provider !== "gmail" || id !== null || !pageToken || pageToken.length > 2048 || params.getAll("pageToken").length !== 1)) {
      return mailJson({ error: "Refresh the inbox to load older messages." }, 400);
    }
    const terms = [...params.getAll("sender"), ...params.getAll("subject")];
    let search: GmailInboxSearch | undefined;
    if (terms.length) {
      const text = gmailSearchPhrase(terms[0]);
      if (terms.length !== 1 || provider !== "gmail" || id !== null || !text) {
        return mailJson({ error: "Search the Gmail inbox with one sender or subject." }, 400);
      }
      search = { field: params.has("sender") ? "sender" : "subject", text };
    }
    const { accessToken, email } = connection;
    try {
      let result;
      if (provider === "aol") {
        if (!email) return mailJson({ error: "Reconnect your AOL account." }, 401);
        result = id === null ? { messages: await listAolInbox(email, accessToken) }
          : { message: await readAolMessage(email, accessToken, id) };
      } else if (provider === "gmail") {
        if (id === null) {
          result = await listGmailInboxPage(accessToken, pageToken ?? undefined, search);
        } else {
          const connectedKey = connection.gmailMailboxKey ??= await getGmailMailboxKey(accessToken);
          if (session?.accounts.gmail?.connection !== connection || connection.expiresAt <= Date.now()) {
            return mailJson({ error: "Your email connection changed. Open the inbox again." }, 401);
          }
          if (mailboxKey !== null && mailboxKey !== connectedKey) {
            return mailJson({ error: "This source belongs to a different Gmail account. Connect the original account to open it." }, 409);
          }
          const message = await readOAuthMessage(provider, accessToken, id);
          result = { message: { ...message, mailboxKey: connectedKey } };
        }
      } else {
        result = id === null ? { messages: await listOAuthInbox(provider, accessToken) }
          : { message: await readOAuthMessage(provider, accessToken, id) };
      }
      if (session?.accounts[provider]?.connection !== connection || connection.expiresAt <= Date.now()) {
        return mailJson({ error: "Your email connection changed. Open the inbox again." }, 401);
      }
      if (fingerprint !== null && (!("message" in result) || result.message.sourceFingerprint !== fingerprint)) {
        return mailJson({ error: "The original email could not be verified in the connected inbox." }, 409);
      }
      return mailJson(result);
    } catch (error) {
      if (error instanceof AolReadError || error instanceof WorkEmailProviderError) {
        if (error.status === 401 && account?.connection === connection) delete account.connection;
        return mailJson({ error: error.message }, error.status);
      }
      throw error;
    }
  } catch (error) {
    return mailFailure(error);
  }
}
