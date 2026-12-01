import {
  assertPrivateAlphaLoopbackRequest,
  privateAlphaHttpErrorResponse,
  privateAlphaJsonResponse,
  readPrivateAlphaJsonBody,
} from "@/lib/codexforge/private-alpha/private-alpha-http.server";
import { liveAccountConfigStatus, verifyLiveAccount } from "@/lib/codexforge/trading-research/trading212-live-account.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function failure(error: unknown) {
  return privateAlphaHttpErrorResponse(error) ?? privateAlphaJsonResponse({ status: "unavailable" }, { status: 503 });
}

export async function GET(request: Request) {
  try {
    assertPrivateAlphaLoopbackRequest(request);
    return privateAlphaJsonResponse({ status: liveAccountConfigStatus() });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    assertPrivateAlphaLoopbackRequest(request, true);
    const body = await readPrivateAlphaJsonBody(request);
    if (body === null || typeof body !== "object" || Object.keys(body).length !== 1 ||
        !("action" in body) || body.action !== "verify") {
      return privateAlphaJsonResponse({ error: "Expected a connection verification request." }, { status: 400 });
    }
    return privateAlphaJsonResponse({ status: await verifyLiveAccount() });
  } catch (error) {
    return failure(error);
  }
}
