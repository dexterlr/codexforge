export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    const [{ startChatCapture }, { startDailyBriefScheduler }] = await Promise.all([
      import("@/lib/codexforge/brain/learning/chat-capture.server"),
      import("@/lib/codexforge/trading-research/daily-brief-scheduler.server"),
    ]);
    startDailyBriefScheduler();
    startChatCapture();
  }
}
