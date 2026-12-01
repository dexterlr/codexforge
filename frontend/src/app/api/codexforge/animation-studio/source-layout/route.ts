import { createSourceLayoutHandler } from "@/lib/codexforge/animation-studio/source-layout-http.server";
import { sourceLayout } from "@/lib/codexforge/animation-studio/source-layout-runtime.server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const handle = (request: Request) => createSourceLayoutHandler({ enabled: process.env.CODEXFORGE_STUDIO_OPERATOR_ENABLED === "1", read: sourceLayout.read, execute: (input, key, signal) => sourceLayout.execute(input, key, signal) })(request);
export const GET = handle;
export const POST = handle;
