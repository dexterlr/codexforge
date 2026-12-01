/* eslint-disable @typescript-eslint/no-require-imports */
// Requires a local Next server, Playwright Core and Chrome. The browser receives
// offline API fixtures and can only load the trading page and assets from Next.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { chromium } = require("playwright-core");

const api = "/api/codexforge";
const live = api + "/trading-research/live-account";
const practice = api + "/trading-research/practice";
const liveTitle = "Trading 212 live connection";
const practiceTitle = "Trading 212 practice orders";

test("the Trading page checks its live account only on request and keeps practice separate", { timeout: 90_000 }, async t => {
  const origin = require("./trading-test-origin.cjs").tradingTestOrigin();
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: "block" });
  const writes = [], unexpected = [], reads = [];
  let configured = false;
  let verification = "verified-gbp";
  let verifyHttpStatus = 200;
  await context.route("**/*", async route => {
    const request = route.request();
    const { origin: host, pathname } = new URL(request.url());
    if (host === origin && request.method() === "GET") {
      if (["/jarvis-trading", "/favicon.ico"].includes(pathname) || pathname.startsWith("/_next/") ||
        pathname.startsWith("/__nextjs_font/")) return route.continue();
      reads.push(pathname);
      if (pathname === live) return route.fulfill({ json: { status: configured ? "unverified" : "unconfigured" } });
      if (pathname === practice) return route.fulfill({ json: {
        configured: true, currency: "GBP", allocationPence: 10000, reservedPence: 0, availableCashPence: 34567,
        orders: [], instruments: [{ name: "Practice fixture ETF", ticker: "DEMO" }],
      } });
      if (pathname === api + "/jarvis-chat/status") return route.fulfill({ status: 503, json: {} });
    }
    if (host === origin && pathname === live && request.method() === "POST") {
      writes.push({ body: request.postDataJSON(), contentType: request.headers()["content-type"] });
      return route.fulfill({ status: verifyHttpStatus, json: { status: verification } });
    }
    unexpected.push(request.method() + " " + host + pathname);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const panel = page.getByRole("region", { name: liveTitle, exact: true });
  const tradingPractice = page.getByRole("region", { name: practiceTitle, exact: true });
  const verify = panel.getByRole("button", { name: "Verify live account", exact: true });
  await page.goto(origin + "/jarvis-trading", { waitUntil: "domcontentloaded" });
  await panel.getByText("Live credentials needed", { exact: true }).waitFor();
  const setup = page.getByRole("link", { name: "Live account setup", exact: true });
  assert.equal(await setup.getAttribute("href"), "/jarvis-trading#live-account");
  await setup.click();
  await page.waitForURL(origin + "/jarvis-trading#live-account");
  assert.equal(await panel.getAttribute("id"), "live-account");
  await panel.getByText(".\\scripts\\setup-trading212-live.ps1", { exact: true }).waitFor();
  const guide = panel.getByRole("link", { name: "Trading 212 key guide", exact: true });
  assert.equal(new URL(await guide.getAttribute("href")).host, "helpcentre.trading212.com");
  await tradingPractice.getByText(/Available Trading 212 practice cash.*345\.67/).waitFor();
  assert.doesNotMatch(await panel.innerText(), /345\.67/);
  assert.equal(await panel.locator("input, textarea, select").count(), 0);
  assert.equal(await panel.getByRole("button", { name: /order|buy|sell|deposit|withdraw|transfer/i }).count(), 0);
  assert.ok(await tradingPractice.getByRole("button", { name: "Place practice limit order" }).isDisabled());
  assert.deepEqual(writes, []);

  configured = true;
  await page.reload({ waitUntil: "domcontentloaded" });
  await panel.getByText("Ready to verify", { exact: true }).waitFor();
  assert.ok(await verify.isEnabled());
  assert.deepEqual(writes, [], "page load must not check with Trading 212");
  await verify.click();
  await panel.getByText("GBP account verified", { exact: true }).waitFor();
  assert.equal(writes.length, 1);
  await tradingPractice.getByText(/Available Trading 212 practice cash.*345\.67/).waitFor();
  assert.doesNotMatch(await panel.innerText(), /345\.67/);
  assert.equal(await panel.locator("input, textarea, select").count(), 0);
  assert.equal(await panel.getByRole("button", { name: /order|buy|sell|deposit|withdraw|transfer/i }).count(), 0);

  await page.reload({ waitUntil: "domcontentloaded" });
  await panel.getByText("Ready to verify", { exact: true }).waitFor();
  assert.equal(writes.length, 1, "a reload must not repeat verification");
  const otherOutcomes = [
    ["verified-non-gbp", 200, /primary currency is not GBP/],
    ["authentication-failed", 200, /Check the key and secret/],
    ["permission-denied", 200, /Account access needed/],
    ["rate-limited", 200, /requested a pause/],
    ["unavailable", 503, /could not be checked/],
  ];
  for (const [outcome, httpStatus, message] of otherOutcomes) {
    verification = outcome;
    verifyHttpStatus = httpStatus;
    const before = writes.length;
    await verify.click();
    await panel.getByRole("status").filter({ hasText: message }).waitFor();
    assert.ok(await verify.isEnabled(), "the operator should be able to retry the check");
    assert.equal(await panel.getByText("GBP account verified", { exact: true }).count(), 0);
    assert.equal(writes.length, before + 1, "one verification per click");
  }
  for (const { body, contentType } of writes) {
    assert.deepEqual(body, { action: "verify" });
    assert.match(contentType, /^application\/json\b/);
  }
  assert.ok(reads.includes(live) && reads.includes(practice));
  assert.deepEqual(unexpected, [], "unexpected requests, including any orders, funds transfers, or broker URLs");
});
