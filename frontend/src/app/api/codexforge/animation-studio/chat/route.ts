import { createStudioChatHandler } from "@/lib/codexforge/animation-studio/studio-chat-http.server";
import { studioChat } from "@/lib/codexforge/animation-studio/studio-chat-runtime.server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const handle = (request: Request) => createStudioChatHandler({ enabled: process.env.CODEXFORGE_STUDIO_OPERATOR_ENABLED === "1", read: studioChat.read, prepareSceneDraft: studioChat.prepareSceneDraft, execute: studioChat.execute })(request);
export const GET = handle;
export const POST = handle;
