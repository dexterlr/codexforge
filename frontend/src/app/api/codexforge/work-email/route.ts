import { type NextRequest } from "next/server";
import { readPrivateAlphaJsonBody } from "@/lib/codexforge/private-alpha/private-alpha-http.server";
import { beginAolConsent } from "@/lib/codexforge/work-email/work-email-aol-oauth.server";
import { mailFailure, mailJson, mailRequest, providerConfigured } from "@/lib/codexforge/work-email/work-email-http.server";
import { beginEmailOAuth } from "@/lib/codexforge/work-email/work-email-oauth.server";
import {
  CONSENT_WINDOW_MS, MAIL_SESSION_COOKIE, MAIL_SESSION_SECONDS, newMailSession, startConsent,
} from "@/lib/codexforge/work-email/work-email-session.server";
import { isWorkEmailProvider, workEmailProviders } from "@/lib/codexforge/work-email/work-email-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  try {
    const { callbackUrl, session } = mailRequest(request, "read");
    return mailJson({
      callbackUrl,
      providers: workEmailProviders.map(id => ({
        id, configured: providerConfigured(id), connected: Boolean(session?.accounts[id]?.connection),
      })),
    });
  } catch (error) {
    return mailFailure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const context = mailRequest(request, "write");
    const input = await readPrivateAlphaJsonBody(request);
    if (!input || typeof input !== "object" || !("action" in input) || !("provider" in input) ||
        !isWorkEmailProvider(input.provider)) {
      return mailJson({ error: "Choose an email provider." }, 400);
    }
    const { action, provider } = input;
    if (action === "disconnect") {
      if (context.session) delete context.session.accounts[provider];
      return mailJson({ ok: true });
    }
    if (action !== "connect") return mailJson({ error: "Unknown email action." }, 400);
    if (!providerConfigured(provider)) return mailJson({ error: "This provider needs app setup before you can sign in." }, 409);
    const conversationId = "conversationId" in input ? input.conversationId : null;
    if (conversationId !== null && !(typeof conversationId === "string" && /^[a-f0-9]{24}$/u.test(conversationId))) {
      return mailJson({ error: "Open an existing chat or start a new chat before connecting." }, 400);
    }
    const session = context.session ?? newMailSession(context.origin);
    const grant = provider === "aol" ? beginAolConsent(context.callbackUrl) : beginEmailOAuth(provider, context.callbackUrl);
    startConsent(session, { provider, conversationId, verifier: grant.verifier, state: grant.state,
      redirectUri: context.callbackUrl, expiresAt: Date.now() + CONSENT_WINDOW_MS });
    const response = mailJson({ url: grant.authorizationUrl });
    if (!context.session) {
      response.cookies.set(MAIL_SESSION_COOKIE, session.id, {
        path: "/api/codexforge/work-email", httpOnly: true, sameSite: "lax",
        secure: context.origin.startsWith("https:"), maxAge: MAIL_SESSION_SECONDS,
      });
    }
    return response;
  } catch (error) {
    return mailFailure(error);
  }
}
