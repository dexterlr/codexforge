/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../../../../scripts/codexforge-brain-runtime.cjs");
const { replayHypothesis } = require("./hypothesis-replay.ts");

const date = "2024-02-29";

test("a versioned fictional calendar trains strictly before the brief and starts evaluation afterwards", () => {
  const result = replayHypothesis(date, "momentum");
  assert.equal(result.fixtureVersion, "fictional-gbp-closes-v1");
  assert.equal(result.methodVersion, "adjacent-close-v1");
  assert.equal(result.instrument, "Fictional GBP share");
  assert.deepEqual(result.training, { start: "2024-02-23", end: "2024-02-28" });
  assert.deepEqual(result.evaluation, { start: "2024-03-01", end: "2024-03-12" });
  const training = result.observations.filter(quote => quote.period === "training");
  const evaluation = result.observations.filter(quote => quote.period === "evaluation");
  assert.equal(training.length, 6);
  assert.equal(evaluation.length, 12);
  assert.ok(training.every(quote => quote.date < date));
  assert.ok(evaluation.every(quote => quote.date > date));
  assert.deepEqual(training.map(quote => [quote.status, quote.pricePence]), [
    ["fresh", 1160], ["fresh", 1180], ["stale", 1180], ["fresh", 1220], ["fresh", 1210], ["fresh", 1240],
  ]);
  // Absolute moves between adjacent fresh training observations are 20p, 10p and 30p.
  assert.equal(result.thresholdPence, 20);
  assert.deepEqual(evaluation.filter(quote => quote.status !== "fresh"), [
    { date: "2024-03-03", period: "evaluation", status: "missing", pricePence: null },
    { date: "2024-03-06", period: "evaluation", status: "stale", pricePence: 1280 },
  ]);
});

test("momentum and pullback expire signals on untradeable dates, then buy one session after a valid signal", () => {
  for (const [rule, signal, fill, pricePence, remainingPence] of [
    ["momentum", "2024-03-08", "2024-03-09", 1230, 135],
    ["pullback", "2024-03-10", "2024-03-11", 1190, 455],
  ]) {
    const { strategy, observations } = replayHypothesis(date, rule);
    assert.equal(strategy.fills.length, 2);
    const [buy, sell] = strategy.fills;
    assert.deepEqual(buy, {
      date: fill, side: "buy", quantity: 8, pricePence, feePence: 25, cashAfterPence: remainingPence, signalDate: signal,
    });
    assert.equal(sell.side, "sell");
    assert.equal(sell.date, "2024-03-12");
    assert.equal(sell.pricePence, 1220);
    assert.equal(sell.signalDate, null);
    for (const transaction of strategy.fills) {
      const quote = observations.find(observation => observation.date === transaction.date);
      assert.equal(quote.status, "fresh");
      assert.equal(quote.pricePence, transaction.pricePence);
    }
  }
});

test("identical whole-share sizing and fees reconcile both legs to cash for winning and losing fixtures", () => {
  for (const [rule, closingCash, excess] of [["momentum", 9870, -240], ["pullback", 10190, 80]]) {
    const result = replayHypothesis(date, rule);
    assert.equal(result.startingPence, 10000);
    assert.equal(result.feePence, 25);
    assert.equal(result.excessPence, excess);
    assert.equal(result.strategy.endingPence, closingCash);
    assert.equal(result.baseline.endingPence, 10110);
    assert.equal(result.baseline.fills[0].date, result.evaluation.start);
    assert.equal(result.baseline.fills[1].date, result.evaluation.end);
    for (const account of [result.baseline, result.strategy]) {
      const [buy, sell] = account.fills;
      assert.equal(buy.quantity, Math.floor((result.startingPence - buy.feePence) / buy.pricePence));
      assert.equal(buy.quantity, sell.quantity);
      assert.equal(buy.cashAfterPence, result.startingPence - buy.quantity * buy.pricePence - buy.feePence);
      assert.equal(sell.cashAfterPence, buy.cashAfterPence + sell.quantity * sell.pricePence - sell.feePence);
      assert.equal(account.feesPence, 50);
      assert.equal(account.netPence, buy.quantity * (sell.pricePence - buy.pricePence) - account.feesPence);
      assert.equal(account.endingPence, result.startingPence + account.netPence);
    }
  }
});

test("replaying an unchanged rule and date reproduces a JSON-safe result and preserves the fixed fixture across briefs", () => {
  const result = replayHypothesis(date, "momentum");
  assert.deepEqual(JSON.parse(JSON.stringify(result)), replayHypothesis(date, "momentum"));
  const later = replayHypothesis("2026-12-29", "momentum");
  assert.deepEqual(later.evaluation, { start: "2026-12-30", end: "2027-01-10" });
  assert.equal(later.strategy.netPence, result.strategy.netPence);
  assert.deepEqual(later.observations.map(quote => quote.pricePence), result.observations.map(quote => quote.pricePence));
  result.observations[0].pricePence = -1;
  assert.equal(replayHypothesis(date, "momentum").observations[0].pricePence, 1160);
});

test("invalid rules and dates cannot silently select a different replay", () => {
  for (const day of ["", "2023-02-29", "2024-06-31", "2024-1-1", "2024-02-29T23:00:00Z", "9999-12-30"]) {
    assert.throws(() => replayHypothesis(day, "pullback"), RangeError);
  }
  assert.throws(() => replayHypothesis(date, "something else"), RangeError);
});
