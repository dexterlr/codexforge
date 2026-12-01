import { createProductionPlanHandler } from "@/lib/codexforge/animation-studio/production-plan-http.server";
import { productionPlan } from "@/lib/codexforge/animation-studio/production-plan-runtime.server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const handle = (request: Request) => createProductionPlanHandler({ enabled: process.env.CODEXFORGE_STUDIO_OPERATOR_ENABLED === "1", read: productionPlan.read, execute: productionPlan.execute })(request);
export const GET = handle;
export const POST = handle;
