import { parseSupersession, writeDecisionSupersession } from "@/lib/codexforge/brain/learning/decision-supersession.server";
import { readProjectMemoryFeed } from "@/lib/codexforge/brain/learning/project-learning.server";
import { publishProjectStartupContext } from "@/lib/codexforge/brain/learning/startup-context.server";
import { withProjectMemoryWriter } from "@/lib/codexforge/brain/learning/project-memory-writer.server";
import { JarvisChatPolicyError } from "@/lib/codexforge/jarvis-chat/jarvis-chat-policy";
import {
  assertJarvisChatRequest, jarvisChatErrorResponse, jarvisChatJsonResponse, readJarvisChatJsonBody,
} from "@/lib/codexforge/jarvis-chat/jarvis-chat-http.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    assertJarvisChatRequest(request, true);
    if (new URL(request.url).search) throw new JarvisChatPolicyError(400, "invalid_request", "Unexpected query on decision replacement.");
    const { decisionId, replacementText } = parseSupersession(await readJarvisChatJsonBody(request));
    const feed = await readProjectMemoryFeed();
    const original = feed.result.find(entry => entry.id === decisionId);
    if (!original) throw new JarvisChatPolicyError(404, "decision_missing", "This decision is no longer in project memory.");
    const result = await withProjectMemoryWriter(() => writeDecisionSupersession(original, replacementText));
    try {
      // Identical requests also retry this step if a previous save was interrupted before publication.
      await publishProjectStartupContext();
    } catch {
      throw new JarvisChatPolicyError(503, "briefing_pending",
        "Decision saved. Retry the same replacement to finish publishing the new-chat briefing.");
    }
    return jarvisChatJsonResponse({ ok: true, result });
  } catch (error) {
    return jarvisChatErrorResponse(error);
  }
}
