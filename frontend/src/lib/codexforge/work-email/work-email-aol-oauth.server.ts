import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { MailConnection } from "./work-email-session.server";

const issuer = "https://api.login.aol.com";
const scopes = ["openid", "email", "mail-r"];

export function aolConfigured() {
  return Boolean(process.env.CODEXFORGE_AOL_CLIENT_ID?.trim() && process.env.CODEXFORGE_AOL_CLIENT_SECRET?.trim());
}

export function beginAolConsent(redirectUri: string) {
  const verifier = randomBytes(48).toString("base64url");
  const state = randomBytes(32).toString("base64url");
  const url = new URL("/oauth2/request_auth", issuer);
  url.search = new URLSearchParams({
    client_id: process.env.CODEXFORGE_AOL_CLIENT_ID!,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: scopes.join(" "),
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  return { authorizationUrl: url.href, verifier, state };
}

export async function finishAolConsent(redirectUri: string, code: string, verifier: string): Promise<MailConnection> {
  const options = { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15_000) } as const;
  const exchange = await fetch(issuer + "/oauth2/get_token", {
    ...options,
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: process.env.CODEXFORGE_AOL_CLIENT_ID!,
      client_secret: process.env.CODEXFORGE_AOL_CLIENT_SECRET!,
      redirect_uri: redirectUri, code, code_verifier: verifier,
    }),
  });
  if (!exchange.ok) throw new Error("AOL sign-in failed.");
  const token = await exchange.json();
  if (typeof token.access_token !== "string" || !/^[\x21-\x7e]{1,16384}$/.test(token.access_token) ||
      String(token.token_type).toLowerCase() !== "bearer" || !(Number(token.expires_in) > 0)) {
    throw new Error("Invalid AOL token.");
  }
  // OAuth allows omission when the granted scope equals the requested scope.
  if (token.scope !== undefined) {
    const granted = String(token.scope).split(/[ ,]+/).filter(Boolean);
    if (!granted.includes("mail-r") || !granted.every(scope => scopes.includes(scope))) {
      throw new Error("Unexpected AOL permissions.");
    }
  }
  const userInfo = await fetch(issuer + "/openid/v1/userinfo", {
    ...options, headers: { Authorization: "Bearer " + token.access_token },
  });
  if (!userInfo.ok) throw new Error("AOL account lookup failed.");
  const { email } = await userInfo.json();
  if (typeof email !== "string" || email.length > 254 || /[\p{C}\s]/u.test(email) || !/^[^@]+@[^@]+$/u.test(email)) {
    throw new Error("AOL did not supply an email address.");
  }
  return {
    email, accessToken: token.access_token,
    expiresAt: Date.now() + Math.min(Number(token.expires_in), 14_400) * 1000,
  };
}
