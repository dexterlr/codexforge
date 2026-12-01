import type { NextRequest } from "next/server";
import { readPrivateAlphaJsonBody } from "@/lib/codexforge/private-alpha/private-alpha-http.server";
import {
  getChatGPTAccountsService,
} from "@/lib/codexforge/chatgpt/accounts.server";
import {
  assertChatGPTAccountsRequest,
  chatGPTAccountsFailure,
  chatGPTAccountsJson,
} from "@/lib/codexforge/chatgpt/accounts-http.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return (
    actual.length === expected.length &&
    actual.every((key, index) => key === expected[index])
  );
}

export async function GET(request: NextRequest) {
  try {
    assertChatGPTAccountsRequest(request, "read");
    const result = await getChatGPTAccountsService().getStatus();
    return chatGPTAccountsJson({ ok: true, result });
  } catch (error) {
    return chatGPTAccountsFailure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const context = assertChatGPTAccountsRequest(request, "write");
    const body = await readPrivateAlphaJsonBody(request);
    if (!isRecord(body) || typeof body.action !== "string") {
      return chatGPTAccountsJson(
        { ok: false, error: { code: "invalid_request", message: "Choose a ChatGPT account action." } },
        400
      );
    }
    const service = getChatGPTAccountsService();
    if (body.action === "begin") {
      const keys = body.profileId === undefined ? ["action"] : ["action", "profileId"];
      if (
        !hasExactKeys(body, keys) ||
        (body.profileId !== undefined && typeof body.profileId !== "string")
      ) {
        return chatGPTAccountsJson(
          { ok: false, error: { code: "invalid_request", message: "Choose a valid ChatGPT account to connect." } },
          400
        );
      }
      const result = await service.beginAuthorization({
        callbackUrl: context.callbackUrl,
        ...(typeof body.profileId === "string" ? { profileId: body.profileId } : {}),
      });
      return chatGPTAccountsJson({
        ok: true,
        result: { action: "begin", ...result },
      });
    }
    if (
      (body.action === "select" || body.action === "refresh") &&
      hasExactKeys(body, ["action", "profileId"]) &&
      typeof body.profileId === "string"
    ) {
      const status =
        body.action === "select"
          ? await service.selectProfile(body.profileId)
          : await service.refreshProfile(body.profileId);
      return chatGPTAccountsJson({
        ok: true,
        result: { action: body.action, status },
      });
    }
    if (
      body.action === "disconnect" &&
      hasExactKeys(body, ["action", "profileId", "confirm"]) &&
      typeof body.profileId === "string" &&
      body.confirm === true
    ) {
      const result = await service.disconnectProfile(body.profileId);
      return chatGPTAccountsJson({
        ok: true,
        result: { action: "disconnect", ...result },
      });
    }
    return chatGPTAccountsJson(
      { ok: false, error: { code: "invalid_request", message: "Choose a valid ChatGPT account action." } },
      400
    );
  } catch (error) {
    return chatGPTAccountsFailure(error);
  }
}
