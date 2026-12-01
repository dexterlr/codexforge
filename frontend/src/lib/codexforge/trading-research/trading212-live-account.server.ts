import "server-only";
import { createHash } from "node:crypto";
import { hasLiveCredentials, readLiveCredentials } from "./live-account-credentials.server";

export type LiveAccountStatus = "unconfigured" | "unverified" | "verified-gbp" | "verified-non-gbp"
  | "authentication-failed" | "permission-denied" | "rate-limited" | "unavailable";

const accountSummary = "https://live.trading212.com/api/v0/equity/account/summary";
const pendingVerifications = new Map<string, Promise<LiveAccountStatus>>();

export function liveAccountConfigStatus(): "unconfigured" | "unverified" {
  return hasLiveCredentials() ? "unverified" : "unconfigured";
}

async function readAccountSummary(key: string, secret: string): Promise<LiveAccountStatus> {
  const response = await fetch(accountSummary, {
    method: "GET",
    headers: {
      Authorization: "Basic " + Buffer.from(key + ":" + secret, "utf8").toString("base64"),
      Accept: "application/json",
    },
    credentials: "omit", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== 200) {
    // Headers already identify the failure, even if the connection closed before the body drained.
    void response.body?.cancel().catch(() => {});
    switch (response.status) {
      case 401: return "authentication-failed";
      case 403: return "permission-denied";
      case 429: return "rate-limited";
      default: return "unavailable";
    }
  }
  const summary = await response.json();
  if (!Number.isSafeInteger(summary?.id) || summary.id <= 0 ||
      typeof summary.currency !== "string" || !/^[A-Z]{3}$/.test(summary.currency)) return "unavailable";
  return summary.currency === "GBP" ? "verified-gbp" : "verified-non-gbp";
}

export async function verifyLiveAccount(): Promise<LiveAccountStatus> {
  try {
    const credentials = await readLiveCredentials();
    if (!credentials) return "unconfigured";
    const { key, secret } = credentials;
    const pairId = createHash("sha256").update(JSON.stringify([key, secret])).digest("hex");
    let pending = pendingVerifications.get(pairId);
    if (!pending) {
      pending = readAccountSummary(key, secret).finally(() => pendingVerifications.delete(pairId));
      pendingVerifications.set(pairId, pending);
    }
    return await pending;
  } catch {
    return "unavailable";
  }
}
