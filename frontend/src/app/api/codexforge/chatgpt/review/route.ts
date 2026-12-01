import { ChatGPTAccountsError, getActiveChatGPTReviewAccess } from "@/lib/codexforge/chatgpt/accounts.server";
import { ExpertReviewError, parseExpertReviewRequest } from "@/lib/codexforge/chatgpt/expert-review";
import { listReviewModels, requestExpertReview } from "@/lib/codexforge/chatgpt/review-provider.server";
import { runExpertReviewOnce } from "@/lib/codexforge/chatgpt/review-receipts.server";
import { PrivateAlphaHttpError, assertPrivateAlphaLoopbackRequest, privateAlphaJsonResponse, readPrivateAlphaJsonBody } from "@/lib/codexforge/private-alpha/private-alpha-http.server";
import { readPrivateAlphaKillSwitchState } from "@/lib/codexforge/private-alpha/private-alpha-kill-switch.server";
import { containsPrivateAlphaSecretLikeContent } from "@/lib/codexforge/private-alpha/private-alpha-validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function requireExecutionEnabled() {
  if ((await readPrivateAlphaKillSwitchState()).killSwitchEngaged) {
    throw new ExpertReviewError(409, "execution_paused", "Jarvis execution is paused.");
  }
}

async function activeAccess(profileId: string) {
  try {
    return await getActiveChatGPTReviewAccess(profileId);
  } catch (error) {
    if (error instanceof ChatGPTAccountsError) {
      throw new ExpertReviewError(error.status, error.code, error.safeMessage);
    }
    throw error;
  }
}

export async function POST(request: Request) {
  try {
    assertPrivateAlphaLoopbackRequest(request, true);
    const input = parseExpertReviewRequest(await readPrivateAlphaJsonBody(request));
    await requireExecutionEnabled();
    if (input.action === "review" && (containsPrivateAlphaSecretLikeContent(input.question) || containsPrivateAlphaSecretLikeContent(input.evidence))) {
      throw new ExpertReviewError(400, "private_content", "Remove credentials from the question or evidence before sending.");
    }
    const access = await activeAccess(input.profileId);
    if (input.action === "models") return privateAlphaJsonResponse({ ok: true, models: await listReviewModels(access.accessToken) });

    const review = await runExpertReviewOnce(input, async () => {
      const models = await listReviewModels(access.accessToken);
      if (!models.some(item => item.id === input.model)) throw new ExpertReviewError(409, "model_unavailable", "Choose a model available to this account.");
      await requireExecutionEnabled();
      const selected = await activeAccess(input.profileId);
      return requestExpertReview(input, selected.accessToken);
    });
    return privateAlphaJsonResponse({ ok: true, review });
  } catch (error) {
    const safe = error instanceof ExpertReviewError || error instanceof PrivateAlphaHttpError;
    return privateAlphaJsonResponse({
      ok: false, error: {
        code: error instanceof ExpertReviewError ? error.code : "review_unavailable",
        message: safe ? error.message : "The expert review could not be completed.",
      }
    }, { status: safe ? error.status : 503 });
  }
}
