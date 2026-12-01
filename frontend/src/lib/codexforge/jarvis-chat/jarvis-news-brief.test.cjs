/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../../../../scripts/codexforge-brain-runtime.cjs");
const { describeNewsBrief, requestsMarketNewsBrief, validNewsBriefTurn } = require("./jarvis-news-brief.ts");
const { newsBriefHref } = require("../trading-research/daily-brief-types.ts");

test("ordinary Send recognizes yesterday’s market brief and leaves unrelated questions alone", () => {
  for (const question of [
    "whats changed since yesterday", "what’s changed since yesterday?", "What's changed since yesterday?",
    " WHAT HAS CHANGED IN THE MARKETS SINCE YESTERDAY? ", "What changed in market news since yesterday?",
  ]) assert.equal(requestsMarketNewsBrief(question), true, question);
  for (const question of [
    "whats changed in my project since yesterday", "what’s changed since yesterday in my emails?",
    "what’s changed in the markets since last week?", "Explain what’s changed since yesterday.",
    "What changed since yesterday? Send the results to Jon.",
  ]) assert.equal(requestsMarketNewsBrief(question), false, question);
});

const id = "10c17825-038f-42d5-a6d9-cd5d07b2281d";
const snapshot = {
  id, date: "2026-12-01", previousDate: "2026-11-30", baselineStatus: "compared",
  coverage: [
    { source: "Bank of England", current: "available", previous: "missing" },
    { source: "Federal Reserve Board", current: "missing", previous: "available" },
  ],
  headlines: [{ title: "Bank publishes survey", source: "Bank of England", comparison: "unknown" }],
  quotes: [{ symbol: "GBP/USD", changeStatus: "changed", changePercent: 1.25 }],
};

test("answers name missing evidence and distinguish quote movement from an unobserved day", () => {
  const partial = describeNewsBrief(snapshot);
  assert.match(partial, /Federal Reserve Board was unavailable for this capture/);
  assert.match(partial, /Bank of England was unavailable in yesterday’s capture/);
  assert.match(partial, /GBP\/USD \+1\.25%/);
  assert.doesNotMatch(partial, /0 new/);
  const first = describeNewsBrief({ ...snapshot, baselineStatus: "first" });
  assert.match(first, /first saved brief/);
  const missed = describeNewsBrief({ ...snapshot, baselineStatus: "missing-yesterday" });
  assert.match(missed, /no saved brief for 2026-11-30/);
  for (const unavailable of [first, missed]) assert.doesNotMatch(unavailable, /0 new|\+1\.25%/);
});

test("a short answer preserves its exact typed link and treats feed headlines as quoted text", () => {
  const longTitle = "daily report ".repeat(50);
  const headlines = ["sensitive title", longTitle, "Second news item", "Third news item"]
    .map(title => ({ title, source: "Bank of England", comparison: "new" }));
  const answer = describeNewsBrief({ ...snapshot, headlines }, title => title === "sensitive title");
  assert.match(answer, /4 new/);
  assert.match(answer, /Bank of England reported “daily report .+…”/);
  assert.match(answer, /Second news item/);
  assert.doesNotMatch(answer, /sensitive title|Third news item/);
  assert.ok(answer.length < 700);
  assert.ok(answer.endsWith(newsBriefHref(id)));
  assert.ok(validNewsBriefTurn(id, "succeeded", answer, false));
  assert.equal(validNewsBriefTurn(id, "succeeded", answer, true), false);
  assert.equal(validNewsBriefTurn(id, "succeeded", "made up", false), false);
  assert.equal(validNewsBriefTurn("https://outside.example", "succeeded", answer, false), false);
});
