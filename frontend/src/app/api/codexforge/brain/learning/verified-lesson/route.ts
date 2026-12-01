import { publishProjectStartupContext } from "@/lib/codexforge/brain/learning/startup-context.server";
import { BrainStorageUnavailable } from "@/lib/codexforge/brain/learning/brain-storage.server";
import { saveVerifiedLesson } from "@/lib/codexforge/brain/learning/verified-lesson.server";
import { JarvisChatPolicyError } from "@/lib/codexforge/jarvis-chat/jarvis-chat-policy";
import {
  assertJarvisChatRequest, jarvisChatErrorResponse, jarvisChatJsonResponse, readJarvisChatJsonBody,
} from "@/lib/codexforge/jarvis-chat/jarvis-chat-http.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    assertJarvisChatRequest(request, true);
    if (new URL(request.url).search) throw new JarvisChatPolicyError(400, "invalid_request", "Unexpected query on a lesson save.");
    const result = saveVerifiedLesson(await readJarvisChatJsonBody(request));
    try { await publishProjectStartupContext(); }
    catch { throw new JarvisChatPolicyError(503, "briefing_pending", "Lesson saved. Retry the same lesson to finish publishing the Brain briefing."); }
    return jarvisChatJsonResponse({ ok: true, result }, result.replayed ? 200 : 201);
  } catch (error) {
    if (error instanceof BrainStorageUnavailable) {
      return jarvisChatErrorResponse(new JarvisChatPolicyError(503, "brain_storage_unavailable",
        "The selected Brain drive is unavailable. Reconnect it and retry this lesson."));
    }
    return jarvisChatErrorResponse(error);
  }
}
