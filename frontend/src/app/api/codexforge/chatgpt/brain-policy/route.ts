import { assertChatGPTAccountsRequest, chatGPTAccountsFailure, chatGPTAccountsJson } from "@/lib/codexforge/chatgpt/accounts-http.server";
import { getBrainTeacherPolicy, updateBrainTeacherPolicy } from "@/lib/codexforge/chatgpt/brain-teacher-policy.server";
import { PrivateAlphaHttpError, readPrivateAlphaJsonBody } from "@/lib/codexforge/private-alpha/private-alpha-http.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    assertChatGPTAccountsRequest(request, "read");
    return chatGPTAccountsJson({ ok: true, policy: await getBrainTeacherPolicy() });
  } catch (error) {
    return chatGPTAccountsFailure(error);
  }
}

export async function POST(request: Request) {
  try {
    assertChatGPTAccountsRequest(request, "write");
    const input = await readPrivateAlphaJsonBody(request);
    return chatGPTAccountsJson({ ok: true, policy: await updateBrainTeacherPolicy(input) });
  } catch (error) {
    if (error instanceof PrivateAlphaHttpError && [400, 413, 415].includes(error.status)) {
      return chatGPTAccountsJson({ ok: false, error: { code: "invalid_body", message: "Send a valid JSON settings update." } }, error.status);
    }
    return chatGPTAccountsFailure(error);
  }
}
