import { type NextRequest, NextResponse } from "next/server";
import { finishAolConsent } from "@/lib/codexforge/work-email/work-email-aol-oauth.server";
import { mailFailure, mailHeaders, mailRequest } from "@/lib/codexforge/work-email/work-email-http.server";
import { finishEmailOAuth } from "@/lib/codexforge/work-email/work-email-oauth.server";
import { takeConsent } from "@/lib/codexforge/work-email/work-email-session.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const { session, origin, callbackUrl } = mailRequest(request, "callback");
    const back = new URL("/work-assistant", origin);
    back.searchParams.set("email", "failed");
    const params = request.nextUrl.searchParams;
    const states = params.getAll("state");
    const consent = session && states.length === 1 && takeConsent(session, states[0], callbackUrl);
    if (consent) {
      const { pending } = consent;
      if (pending.conversationId) back.searchParams.set("conversation", pending.conversationId);
      if (params.has("error")) {
        if (params.get("error") === "access_denied") back.searchParams.set("email", "cancelled");
      } else {
        const codes = params.getAll("code");
        if (codes.length === 1 && /^[\x21-\x7e]{1,8192}$/u.test(codes[0])) {
          try {
            const connection = pending.provider === "aol"
              ? await finishAolConsent(callbackUrl, codes[0], pending.verifier)
              : await finishEmailOAuth(pending.provider, callbackUrl, codes[0], pending.verifier);
            if (consent.save(connection)) back.searchParams.set("email", "connected");
          } catch {
            // The provider response can contain sensitive account details.
          }
        }
      }
    }
    return NextResponse.redirect(back, { status: 303, headers: mailHeaders });
  } catch (error) {
    return mailFailure(error);
  }
}
