import { assertJarvisChatRequest, jarvisChatErrorResponse, jarvisChatJsonResponse } from "@/lib/codexforge/jarvis-chat/jarvis-chat-http.server";
import { readDailyBriefById } from "@/lib/codexforge/trading-research/daily-brief.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ briefId: string }> }) {
  try {
    assertJarvisChatRequest(request);
    const { briefId } = await params;
    const brief = readDailyBriefById(briefId);
    return brief ? jarvisChatJsonResponse({ brief }) : jarvisChatJsonResponse({ error: "Brief not found" }, 404);
  } catch (error) {
    return jarvisChatErrorResponse(error);
  }
}
