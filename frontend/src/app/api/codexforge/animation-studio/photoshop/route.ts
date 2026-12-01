import { createStudioPhotoshopHandler } from "@/lib/codexforge/animation-studio/photoshop-http.server";
import { executeStudioPhotoshop, inspectStudioPhotoshop } from "@/lib/codexforge/animation-studio/photoshop-runtime.server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const handle = (request: Request) => createStudioPhotoshopHandler({
  enabled: process.env.CODEXFORGE_STUDIO_OPERATOR_ENABLED === "1",
  inspect: inspectStudioPhotoshop,
  execute: executeStudioPhotoshop,
})(request);
export const GET = handle;
export const POST = handle;
