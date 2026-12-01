import { createStudioPhotoshopOutputHandler } from "@/lib/codexforge/animation-studio/photoshop-output-http.server";
import { openStudioOperatorRepository } from "@/lib/codexforge/animation-studio/operator-repository.server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const handle = (request: Request) => createStudioPhotoshopOutputHandler({ enabled: process.env.CODEXFORGE_STUDIO_OPERATOR_ENABLED === "1", openRepository: openStudioOperatorRepository })(request);
export const GET = handle;
export const HEAD = handle;
