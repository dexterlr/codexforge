"use strict";

/* eslint-disable @typescript-eslint/no-require-imports -- Standalone CommonJS smoke runner. */
const assert = require("node:assert/strict");
require("./codexforge-brain-runtime.cjs");
const { readMarketScan } = require("../src/lib/codexforge/trading-research/market-scan.server.ts");
const { marketQuoteIsStale } = require("../src/lib/codexforge/trading-research/market-scan-types.ts");
const { scanChatEvidence } = require("../src/lib/codexforge/trading-research/scan-chat-evidence.ts");
/* eslint-enable @typescript-eslint/no-require-imports */

const now = Date.parse("2026-11-26T11:30:00Z");
const responses = {
  "eodhd.com": '[{"date":"2026-11-25","close":350,"adjusted_close":349.8}]',
  "api.exchange.coinbase.com": '{"time":"2026-11-26T11:29:00.100009Z","price":"100.5"}',
  "www.ecb.europa.eu": '<Cube time="2026-11-25"><Cube currency="GBP" rate="0.80"/><Cube currency="USD" rate="1.04"/></Cube>',
  "www.bankofengland.co.uk": "<rss><item><title>UK announcement</title><link>https://www.bankofengland.co.uk/news/2026/november/test</link><pubDate>Thu, 26 Nov 2026 10:30:00 Z</pubDate></item></rss>",
  "www.federalreserve.gov": "<rss><item><title>Wrong origin</title><link>https://evil.example/news</link><pubDate>Wed, 25 Nov 2026 19:00:00 GMT</pubDate></item><item><title>Board&#39;s announcement</title><link><![CDATA[https://www.federalreserve.gov/newsevents/pressreleases/test.htm]]></link><pubDate><![CDATA[Wed, 25 Nov 2026 18:00:00 GMT]]></pubDate></item></rss>",
};

function fromFixtures(overrides = {}) {
  return async (url, init) => {
    const host = new URL(url).hostname;
    assert.ok(Object.hasOwn(responses, host));
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    assert.ok(init.signal instanceof AbortSignal);
    const body = overrides[host] ?? responses[host];
    return typeof body === "number" ? new Response("", { status: body }) : new Response(body);
  };
}

async function main() {
  const result = await readMarketScan(fromFixtures(), now);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.quotes.map((quote) => [quote.symbol, quote.value, quote.observedAt, quote.stale]), [
    ["VTI", 350, "2026-11-25", false], ["GBP/USD", 1.3, "2026-11-25", false],
    ["BTC/USD", 100.5, "2026-11-26T11:29:00.100Z", false],
  ]);
  assert.deepEqual(result.headlines.map((item) => item.title), ["UK announcement", "Board's announcement"]);
  const draft = scanChatEvidence(result, now, false);
  assert.ok(draft.length <= 900);
  assert.deepEqual(draft.match(/https:\/\/\S+/g), [
    ...result.quotes.map(quote => quote.sourceUrl), ...result.headlines.map(headline => headline.url),
  ]);
  for (const stamp of [result.scannedAt, ...result.quotes.map(q => q.observedAt), ...result.headlines.map(h => h.publishedAt)]) {
    assert.ok(draft.includes(stamp));
  }
  assert.doesNotMatch(draft, /omitted|previous scan/);

  // A long but individually usable quote must yield to a quote and a headline that fit together.
  const large = { ...result.quotes[0], sourceUrl: "https://fixture.example/large/" + "a".repeat(490), stale: true };
  const coverage = [{ source: "Bank of England", status: "missing" }];
  const mixed = { ...result, newsCoverage: coverage, quotes: [large, result.quotes[1]], headlines: [result.headlines[1]] };
  const longAlone = scanChatEvidence({ ...mixed, quotes: [large], headlines: [] }, now, true);
  assert.ok(longAlone.includes(large.sourceUrl));
  const bounded = scanChatEvidence(mixed, now, true);
  assert.ok(bounded.length <= 900);
  assert.match(bounded, /Incomplete coverage: Bank of England\./);
  assert.match(bounded, /previous scan/);
  assert.match(bounded, /Stale observations omitted: VTI\./);
  assert.match(bounded, /1 item omitted from this draft/);
  assert.deepEqual(bounded.match(/https:\/\/\S+/g), [result.quotes[1].sourceUrl, result.headlines[1].url]);
  const onlyOversized = scanChatEvidence({ ...mixed, quotes: [], headlines: [{
    ...result.headlines[1], url: "https://fixture.example/long/" + "b".repeat(1100),
  }] }, now, false);
  assert.doesNotMatch(onlyOversized, /https?:\/\//);
  assert.match(onlyOversized, /1 item omitted from this draft/);
  assert.ok(onlyOversized.length <= 900);
  const fresh = result.quotes.find(quote => quote.group === "crypto");
  const lastFresh = Date.parse(fresh.observedAt) + 15 * 60_000;
  assert.equal(marketQuoteIsStale(fresh, lastFresh), false);
  assert.equal(marketQuoteIsStale(fresh, lastFresh + 1), true);
  assert.equal(marketQuoteIsStale({ ...fresh, stale: true }, now), true);

  const rollover = await readMarketScan(fromFixtures({
    "api.exchange.coinbase.com": '{"time":"2026-02-30T10:00:00Z","price":"300"}',
    "www.bankofengland.co.uk": responses["www.bankofengland.co.uk"].replace("Thu, 26 Nov 2026 10:30:00 Z", "Mon, 30 Feb 2026 09:00:00 GMT"),
  }), Date.parse("2026-03-02T10:02:00Z"));
  assert.equal(rollover.quotes.some(quote => quote.group === "crypto"), false);
  assert.equal(rollover.headlines.some(item => item.source === "Bank of England"), false);
  assert.ok(rollover.issues.some(issue => issue.feed === "crypto"));
  assert.equal(rollover.newsCoverage.find(item => item.source === "Bank of England").status, "missing");

  const previousDay = '<Cube time="2026-11-23"><Cube currency="GBP" rate="0.50"/><Cube currency="USD" rate="1.00"/></Cube>';
  const unordered = await readMarketScan(fromFixtures({
    "eodhd.com": '[{"date":"2026-11-23","close":90},{"date":"2026-11-25","close":110}]',
    "www.ecb.europa.eu": previousDay + responses["www.ecb.europa.eu"],
    "www.bankofengland.co.uk": responses["www.bankofengland.co.uk"].replace("10:30:00 Z", "11:30:00 +0100"),
  }), now);
  assert.deepEqual(unordered.issues, []);
  assert.deepEqual(unordered.quotes.slice(0, 2).map(quote => [quote.value, quote.observedAt]), [[110, "2026-11-25"], [1.3, "2026-11-25"]]);
  assert.equal(unordered.headlines[0].publishedAt, "2026-11-26T10:30:00.000Z");
  const ambiguous = await readMarketScan(fromFixtures({
    "eodhd.com": '[{"date":"2026-11-25","close":99},{"date":"2026-11-25","close":110}]',
    // The earlier complete cross rate cannot fill a missing leg of the latest date.
    "www.ecb.europa.eu": previousDay + '<Cube time="2026-11-25"><Cube currency="GBP" rate="0.8"/></Cube>',
  }), now);
  assert.deepEqual(ambiguous.issues.map(issue => issue.feed), ["stocks", "fx"]);
  assert.deepEqual(ambiguous.quotes.map(quote => quote.group), ["crypto"]);

  const degraded = await readMarketScan(fromFixtures({
    "api.exchange.coinbase.com": '{"price":"0","time":"2026-11-26T11:29:01Z"}',
    "www.ecb.europa.eu": '<Cube time="2026-11-12"><Cube currency="GBP" rate="0.5"/><Cube currency="USD" rate="0.8"/></Cube>',
    "www.bankofengland.co.uk": 503,
    "eodhd.com": '[{"date":"2026-11-27","close":800}]',
  }), now);
  assert.deepEqual(degraded.issues.map((issue) => issue.feed), ["stocks", "crypto", "news"]);
  assert.ok(degraded.issues.at(-1).message.includes("Bank of England"));
  assert.equal(degraded.quotes.length, 1);
  assert.equal(degraded.quotes[0].stale, true);
  assert.equal(degraded.headlines[0].source, "Federal Reserve Board");
  const oversized = await readMarketScan(fromFixtures({ "www.federalreserve.gov": " ".repeat(300 * 1024) }), now);
  assert.match(oversized.issues[0].message, /exceeded the scan limit/);
  const offline = await readMarketScan(async () => { throw new TypeError("offline"); }, now);
  assert.equal(offline.issues.length, 4);
  assert.deepEqual(offline.quotes, []);
  assert.deepEqual(offline.headlines, []);
  console.log("Market scan tests passed: calendar validity and timezone offsets, newest consistent daily observation, incomplete FX, stale evidence, news links, outages and response limits.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
