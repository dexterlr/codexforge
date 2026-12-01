import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { assertPrivateAlphaLoopbackRequest, PrivateAlphaHttpError } from "../private-alpha/private-alpha-http.server";
import { aolConfigured } from "./work-email-aol-oauth.server";
import { oauthConfigured } from "./work-email-oauth.server";
import { findMailSession, MAIL_SESSION_COOKIE } from "./work-email-session.server";
import type { WorkEmailProvider } from "./work-email-types";

export const mailHeaders = {
  "Cache-Control": "no-store, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
};
export const mailCallbackPath = "/api/codexforge/work-email/callback";

export function mailRequest(request: NextRequest, mode: "read" | "write" | "callback") {
  const { origin } = assertPrivateAlphaLoopbackRequest(request, mode === "write");
  if (mode === "read") {
    const site = request.headers.get("sec-fetch-site");
    const source = request.headers.get("origin");
    if ((site && site !== "same-origin") || (source && source !== origin)) {
      throw new PrivateAlphaHttpError(403, "Email is only available inside Work Assistant.");
    }
  }
  return {
    origin,
    callbackUrl: new URL(mailCallbackPath, origin).href,
    session: findMailSession(request.cookies.get(MAIL_SESSION_COOKIE)?.value, origin),
  };
}

export function providerConfigured(provider: WorkEmailProvider) {
  return provider === "aol" ? aolConfigured() : oauthConfigured(provider);
}

export function mailJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: mailHeaders });
}

export function mailFailure(error: unknown) {
  if (error instanceof PrivateAlphaHttpError) {
    return mailJson({ error: "Open Work Assistant on this computer and try again." }, error.status);
  }
  return mailJson({ error: "Work Assistant could not complete the email request. Please try again." }, 503);
}
