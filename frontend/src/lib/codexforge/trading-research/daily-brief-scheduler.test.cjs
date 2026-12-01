/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../../../../scripts/codexforge-brain-runtime.cjs");
const store = require("./daily-brief.server.ts");
const { startDailyBriefScheduler } = require("./daily-brief-scheduler.server.ts");

test("Jarvis startup, London summer time, an outage retry, and waking after a missed day", async t => {
  let now = Date.parse("2026-06-30T06:59:00Z");
  const timers = [];
  const calls = [];
  t.mock.method(Date, "now", () => now);
  t.mock.method(global, "setTimeout", (callback, delay) => {
    timers.push({ callback, delay });
    return { unref() {} };
  });
  t.mock.method(console, "warn", () => {});
  t.mock.method(store, "saveScheduledDailyBrief", async ({ now }) => {
    calls.push(now);
    if (calls.length === 1) throw new Error("fixture outage");
    return { date: store.londonBriefDate(now) };
  });
  const timerKey = Symbol.for("codexforge.market-brief.daily-timer");
  t.after(() => { delete global[timerKey]; });
  t.mock.property(process, "env", { ...process.env, NEXT_RUNTIME: "nodejs", NODE_ENV: "development",
    CODEXFORGE_JARVIS_CHAT_DETERMINISTIC_TEST_MODE: "1" });
  // Exercise the actual startup entry point. Stub the unrelated chat-capture hook.
  const capture = require("../brain/learning/chat-capture.server.ts");
  t.mock.method(capture, "startChatCapture", () => {});
  const { register } = require("../../../instrumentation.ts");
  await register();
  assert.equal(timers.length, 0);
  process.env.CODEXFORGE_JARVIS_CHAT_DETERMINISTIC_TEST_MODE = "0";
  await register();
  startDailyBriefScheduler();
  assert.equal(timers.length, 1, "a duplicate registration must share the timer");
  async function tick(instant) {
    now = Date.parse(instant);
    assert.equal(timers.length, 1);
    await timers.shift().callback();
  }
  await tick("2026-06-30T06:59:00Z");
  assert.equal(calls.length, 0);
  assert.equal(timers[0].delay, 60_000);
  await tick("2026-06-30T07:00:00Z");
  await tick("2026-06-30T07:15:00Z");
  await tick("2026-06-30T20:00:00Z");
  await tick("2026-07-02T11:24:00Z");
  assert.deepEqual(calls.map(stamp => new Date(stamp).toISOString()), [
    "2026-06-30T07:00:00.000Z", "2026-06-30T07:15:00.000Z", "2026-07-02T11:24:00.000Z",
  ]);
});
