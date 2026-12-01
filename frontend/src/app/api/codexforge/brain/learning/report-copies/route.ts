import { listReportCopies, readReportCopy, keepReportCopy, removeReportCopy } from "@/lib/codexforge/brain/learning/report-copies.server";
import { JarvisChatPolicyError } from "@/lib/codexforge/jarvis-chat/jarvis-chat-policy";
import { assertJarvisChatRequest, jarvisChatErrorResponse, jarvisChatJsonResponse, readJarvisChatJsonBody } from "@/lib/codexforge/jarvis-chat/jarvis-chat-http.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function invalid(): never { throw new JarvisChatPolicyError(400, "invalid_request", "Choose an individual chat report."); }
function id(value: unknown) {
  if (typeof value !== "string" || value.length > 512 || !/^(?:jarvis|codex-chat):[\w.:-]+$/u.test(value)) invalid();
  return value;
}

export async function GET(request: Request) {
  try {
    assertJarvisChatRequest(request);
    const query = new URL(request.url).searchParams;
    if (!query.size) return jarvisChatJsonResponse({ ok: true, copies: listReportCopies() });
    if (query.size !== 1) invalid();
    const search = query.get("q");
    if (search !== null) return jarvisChatJsonResponse({ ok: true, copies: listReportCopies(search) });
    return jarvisChatJsonResponse({ ok: true, copy: readReportCopy(id(query.get("reportId"))) });
  } catch (error) { return jarvisChatErrorResponse(error); }
}

export async function PUT(request: Request) {
  try {
    assertJarvisChatRequest(request, true);
    if (new URL(request.url).search) invalid();
    const body = await readJarvisChatJsonBody(request);
    if (!body || typeof body !== "object" || Object.keys(body).length !== 2 || !("entryId" in body) ||
        !("digest" in body) || typeof body.digest !== "string" || !/^[a-f0-9]{64}$/u.test(body.digest)) invalid();
    return jarvisChatJsonResponse({ ok: true, copy: await keepReportCopy(id(body.entryId), body.digest) });
  } catch (error) { return jarvisChatErrorResponse(error); }
}

export async function DELETE(request: Request) {
  try {
    assertJarvisChatRequest(request, true);
    if (new URL(request.url).search) invalid();
    const body = await readJarvisChatJsonBody(request);
    if (!body || typeof body !== "object" || Object.keys(body).length !== 2 || !("reportId" in body) ||
        !("copyId" in body) || typeof body.copyId !== "string" || !/^[\da-f-]{36}$/u.test(body.copyId)) invalid();
    removeReportCopy(id(body.reportId), body.copyId);
    return jarvisChatJsonResponse({ ok: true });
  } catch (error) { return jarvisChatErrorResponse(error); }
}
