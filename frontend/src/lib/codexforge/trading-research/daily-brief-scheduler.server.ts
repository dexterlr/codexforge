import "server-only";
import { londonBriefDate, saveScheduledDailyBrief } from "./daily-brief.server";

const quarterHour = 15 * 60_000;
const londonHour = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London", hour: "2-digit", hourCycle: "h23",
});

// Keep one timer in this Node process, including across Next dev reloads.
// SQLite independently deduplicates the capture across processes and restarts.
const timerKey = Symbol.for("codexforge.market-brief.daily-timer");
const host = globalThis as typeof globalThis & { [timerKey]?: NodeJS.Timeout };

export function startDailyBriefScheduler() {
  if (host[timerKey] || process.env.NODE_ENV === "test" ||
      process.env.CODEXFORGE_JARVIS_CHAT_DETERMINISTIC_TEST_MODE === "1" ||
      process.env.NEXT_PHASE === "phase-production-build") return;
  let savedDate: string | undefined;

  function schedule(delay: number) {
    host[timerKey] = setTimeout(tick, delay);
    host[timerKey].unref();
  }

  async function tick() {
    const now = Date.now();
    try {
      if (Number(londonHour.format(now)) >= 8 && savedDate !== londonBriefDate(now)) {
        const brief = await saveScheduledDailyBrief({ now });
        savedDate = brief.date;
      }
    } catch {
      console.warn("Jarvis could not save the daily market brief. It will retry on the next quarter hour.");
    } finally {
      schedule(quarterHour - Date.now() % quarterHour);
    }
  }
  schedule(0);
}
