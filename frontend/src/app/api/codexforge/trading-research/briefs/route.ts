import { assertJarvisChatRequest, jarvisChatErrorResponse, jarvisChatJsonResponse } from "@/lib/codexforge/jarvis-chat/jarvis-chat-http.server";
import { readDailyBriefHistory } from "@/lib/codexforge/trading-research/daily-brief.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    assertJarvisChatRequest(request);
  } catch (error) {
    return jarvisChatErrorResponse(error);
  }
  try {
    return jarvisChatJsonResponse(readDailyBriefHistory());
  } catch {
    return jarvisChatJsonResponse({ error: "Saved brief storage is unavailable." }, 503);
  }
}
