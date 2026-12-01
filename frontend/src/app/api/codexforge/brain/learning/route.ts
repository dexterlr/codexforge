import { readCodexProjectMemoryFeed, readProjectMemoryFeed } from "@/lib/codexforge/brain/learning/project-learning.server";
import { startChatCapture } from "@/lib/codexforge/brain/learning/chat-capture.server";
import { openCodexReport } from "@/lib/codexforge/brain/learning/development-chat.server";
import {
  assertJarvisChatRequest,
  jarvisChatErrorResponse,
  jarvisChatJsonResponse,
} from "@/lib/codexforge/jarvis-chat/jarvis-chat-http.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    assertJarvisChatRequest(request);
    startChatCapture();
    const query = new URL(request.url).searchParams;
    const report = query.get("report");
    if (query.size === 1 && report?.startsWith("codex-chat:") && report.length <= 512) {
      const message = openCodexReport(await readProjectMemoryFeed(), report);
      return jarvisChatJsonResponse({ ok: message !== null, message }, message === null ? 404 : 200);
    }
    if (query.size === 1 && query.get("source") === "codex-chat") {
      return jarvisChatJsonResponse({ ok: true, ...await readCodexProjectMemoryFeed() });
    }
    if (query.size !== 0) {
      return jarvisChatJsonResponse({
        ok: false,
        error: { code: "invalid_request", message: "Unknown Brain memory source." },
      }, 400);
    }
    return jarvisChatJsonResponse({ ok: true, ...await readProjectMemoryFeed() });
  } catch (error) {
    return jarvisChatErrorResponse(error);
  }
}
