/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../../../../scripts/codexforge-brain-runtime.cjs");
const { briefChatEvidence } = require("./brief-chat-evidence");
const { newsBriefHref } = require("./daily-brief-types");

const brief = {
  id: "d0b1354a-b422-4251-b82a-6823346292c9",
  date: "2026-02-04", capturedAt: "2026-02-04T12:00:00.000Z",
  previousDate: "2026-02-03", baselineStatus: "compared",
  coverage: [{ source: "Federal Reserve Board", current: "missing", previous: "available" }],
  issues: [{ feed: "news", message: "One feed unavailable" }],
  quotes: [{ symbol: "VTI", value: 101, unit: "USD per share", observedAt: "2026-02-04", changeStatus: "changed",
    changePercent: 1, stale: false, source: "Fixture", sourceUrl: "https://fixture.example/quote" }],
  headlines: [{ source: "Bank of England", title: "Quoted fixture", url: "https://fixture.example/release",
    publishedAt: "2026-02-03T10:00:00.000Z", comparison: "seen" }],
};

test("a chat excerpt keeps the saved link, comparison, dated observations and complete source links", () => {
  const text = briefChatEvidence(brief);
  for (const expected of [newsBriefHref(brief.id), brief.capturedAt, brief.previousDate, "Federal Reserve Board",
    "1% since the compared observation", brief.quotes[0].sourceUrl, "also in the previous brief",
    brief.headlines[0].publishedAt, JSON.stringify(brief.headlines[0].title), brief.headlines[0].url]) {
    assert.ok(text.includes(expected), expected);
  }
});

test("a bounded excerpt keeps missing and stale labels and never clips an original source URL", () => {
  const tooLong = "https://fixture.example/" + "x".repeat(1400);
  const text = briefChatEvidence({ ...brief, baselineStatus: "missing-yesterday",
    quotes: [{ ...brief.quotes[0], symbol: "XYZ", stale: true, changeStatus: "unavailable" }],
    headlines: [
      { ...brief.headlines[0], url: tooLong },
      { ...brief.headlines[0], title: "a".repeat(190), comparison: "unknown" },
    ] });
  assert.ok(text.length <= 1250);
  assert.match(text, /No brief for 2026-02-03/);
  assert.match(text, /Stale at capture: XYZ/);
  assert.match(text, /no comparable change/);
  assert.match(text, /no comparable earlier coverage/);
  assert.match(text, /More items are available/);
  assert.ok(text.includes(brief.headlines[0].url) && !text.includes("xxxx"));
});
