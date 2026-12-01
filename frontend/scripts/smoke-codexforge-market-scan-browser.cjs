/* eslint-disable @typescript-eslint/no-require-imports */
"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { chromium } = require("playwright-core");

test("Trader Builder keeps dated citations, stale and failed-refresh labels, and discloses omitted scan items", { timeout: 90_000 }, async () => {
  const origin = require("./trading-test-origin.cjs").tradingTestOrigin();
  const at = "2026-03-02T10:00:00.000Z";
  const releaseUrl = "https://www.federalreserve.gov/newsevents/pressreleases/";
  const scan = { scannedAt: at, headlines: [
    { source: "Federal Reserve Board", title: "Release with an unusually long link", publishedAt: at, url: releaseUrl + "long".repeat(310) + ".htm" },
    { source: "Federal Reserve Board", title: "Board announcement", publishedAt: "2026-03-01T19:15:00.000Z", url: releaseUrl + "board-fixture.htm" },
  ],
    newsCoverage: [{ source: "Bank of England", status: "missing" }, { source: "Federal Reserve Board", status: "available" }],
    issues: [{ feed: "news", message: "Bank of England. Source unavailable." }], quotes: [{
    group: "crypto", symbol: "BTC/USD", label: "Fixture last trade", value: 100, unit: "USD per BTC",
    observedAt: at, precision: "time", source: "Fixture", sourceUrl: "https://api.exchange.coinbase.com/products/BTC-USD/ticker", stale: false,
  }] };
  let scans = 0;
  const writes = [];
  const scriptRequested = Promise.withResolvers();
  const hydrate = Promise.withResolvers();
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (request.method() !== "GET") writes.push(url.pathname);
      if (request.method() !== "GET" || url.origin !== origin) return route.abort();
      if (url.pathname.startsWith("/_next/") && request.resourceType() === "script") {
        scriptRequested.resolve();
        await hydrate.promise;
        return route.continue();
      }
      if (url.pathname === "/api/codexforge/trading-research/scan") {
        scans++;
        return scans === 1 ? route.fulfill({ json: scan }) : route.fulfill({ status: 503, json: {} });
      }
      if (url.pathname === "/jarvis-trading" || url.pathname.startsWith("/_next/") ||
          url.pathname.startsWith("/__nextjs_font/") || url.pathname === "/favicon.ico") return route.continue();
      return route.abort();
    });
    const page = await context.newPage();
    await page.clock.install({ time: new Date(at) });
    await page.goto(origin + "/jarvis-trading", { waitUntil: "commit" });
    const scanButton = page.getByRole("button", { name: "Scan markets and news" });
    await Promise.all([scriptRequested.promise, scanButton.waitFor()]);
    // A user can see the server-rendered button while Next's scripts are still in flight.
    const early = await scanButton.isEnabled();
    if (early) await scanButton.click();
    hydrate.resolve();
    if (!early) await scanButton.click();
    await page.getByRole("heading", { name: "Fixture last trade" }).waitFor({ timeout: 8_000 });
    assert.equal(scans, 1, "the earliest permitted click starts exactly one scan");
    const stale = page.getByText(/Stale observation/);
    assert.equal(await stale.count(), 0);
    await page.clock.fastForward(16 * 60_000);
    await stale.waitFor();
    assert.equal(scans, 1, "the quote aged without another scan");
    await scanButton.click();
    await page.getByRole("alert").filter({ hasText: "previous scan" }).waitFor();
    await page.getByRole("button", { name: "Use scan in Trader Builder" }).click();
    const draft = await page.getByPlaceholder("Describe your idea, market or research question…").inputValue();
    assert.match(draft, /previous scan/i);
    assert.match(draft, /Incomplete coverage: Bank of England\./);
    assert.match(draft, /100 USD per BTC[^\n]*\[stale\]/);
    assert.ok(draft.includes(at));
    assert.ok(draft.includes(scan.headlines[1].publishedAt));
    assert.ok(draft.includes('"Board announcement"'));
    assert.deepEqual(draft.match(/https:\/\/\S+/g), [scan.quotes[0].sourceUrl, scan.headlines[1].url]);
    assert.match(draft, /1 item omitted from this draft/i);
    assert.equal(scans, 2);
    assert.deepEqual(writes, []);
  } finally { hydrate.resolve(); await browser.close(); }
});
