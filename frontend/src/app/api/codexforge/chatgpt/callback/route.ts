import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getChatGPTAccountsService } from "@/lib/codexforge/chatgpt/accounts.server";
import {
  CHATGPT_ACCOUNTS_RESPONSE_HEADERS,
  assertChatGPTAccountsRequest,
  chatGPTAccountsFailure,
} from "@/lib/codexforge/chatgpt/accounts-http.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_CALLBACK_KEYS = new Set([
  "code",
  "state",
  "scope",
  "client_id",
  "error",
  "error_description",
]);

function one(params: URLSearchParams, key: string): string | undefined {
  const values = params.getAll(key);
  return values.length === 1 && values[0] ? values[0] : undefined;
}

export async function GET(request: NextRequest) {
  let origin: string;
  let callbackUrl: string;
  try {
    ({ origin, callbackUrl } = assertChatGPTAccountsRequest(request, "callback"));
  } catch (error) {
    return chatGPTAccountsFailure(error);
  }
  const destination = new URL("/jarvis-chatbot/review", origin);
  destination.searchParams.set("chatgpt", "failed");
  try {
    const params = request.nextUrl.searchParams;
    if (
      [...params.keys()].some((key) => !ALLOWED_CALLBACK_KEYS.has(key)) ||
      [...ALLOWED_CALLBACK_KEYS].some((key) => params.getAll(key).length > 1)
    ) {
      throw new Error("ambiguous callback");
    }
    const state = one(params, "state");
    if (!state) throw new Error("missing state");
    const providerError = one(params, "error");
    const code = one(params, "code");
    if ((providerError && code) || (!providerError && !code)) {
      throw new Error("invalid callback outcome");
    }
    const result = await getChatGPTAccountsService().completeCallback({
      callbackUrl,
      state,
      ...(providerError ? { error: providerError } : { code }),
      ...(one(params, "client_id")
        ? { clientId: one(params, "client_id") }
        : {}),
    });
    destination.searchParams.set("chatgpt", result.outcome);
  } catch {
    // OAuth query fields can contain sensitive values. Never log or render them.
  }
  return NextResponse.redirect(destination, {
    status: 303,
    headers: CHATGPT_ACCOUNTS_RESPONSE_HEADERS,
  });
}
