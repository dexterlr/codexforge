import {
  assertPrivateAlphaLoopbackRequest, privateAlphaHttpErrorResponse, privateAlphaJsonResponse, readPrivateAlphaJsonBody,
} from "@/lib/codexforge/private-alpha/private-alpha-http.server";
import { applyHypothesisAction, HypothesisRequestError, listHypotheses } from "@/lib/codexforge/trading-research/hypothesis-store.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type RouteContext = { params: Promise<{ briefId: string }> };

function failure(error: unknown) {
  if (error instanceof HypothesisRequestError) return privateAlphaJsonResponse({ error: error.message }, { status: error.status });
  return privateAlphaHttpErrorResponse(error) ?? privateAlphaJsonResponse({ error: "Local research storage is unavailable. Retry the request." }, { status: 503 });
}

export async function GET(request: Request, { params }: RouteContext) {
  try {
    assertPrivateAlphaLoopbackRequest(request);
    return privateAlphaJsonResponse({ items: listHypotheses((await params).briefId) });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request, { params }: RouteContext) {
  try {
    assertPrivateAlphaLoopbackRequest(request, true);
    const body = await readPrivateAlphaJsonBody(request);
    return privateAlphaJsonResponse({ item: applyHypothesisAction((await params).briefId, body) });
  } catch (error) { return failure(error); }
}
