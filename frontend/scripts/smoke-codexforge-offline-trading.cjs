/* eslint-disable @typescript-eslint/no-require-imports */
// Run with the local Jarvis dev server, Chrome and playwright-core available.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { chromium } = require("playwright-core");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const { createServer } = require("node:http");
const path = require("node:path");

const origin = require("./trading-test-origin.cjs").tradingTestOrigin();
const trading = origin + "/jarvis-trading";
const simulator = trading + "/simulator";
const buy = ["1", "Buy", "4", "£12.50", "£0.25", "-£50.25", "£49.75"];
const sell = ["2", "Sell", "4", "£13.20", "£0.25", "£52.55", "£102.30"];

function checkFigure(page, label, amount) {
  return page.getByText(label, { exact: true }).locator("..").getByText(amount, { exact: true }).waitFor();
}

async function checkFills(page, expected) {
  const rows = page.getByRole("table", { name: "Trade history" }).locator("tbody tr");
  await rows.nth(expected.length - 1).waitFor();
  assert.equal(await rows.count(), expected.length);
  for (const [index, fill] of expected.entries()) {
    const cells = await rows.nth(index).locator("td").allTextContents();
    assert.deepEqual(cells, [...fill, fill[1] === "Sell" ? "Draft question" : ""]);
  }
}

async function withOfflineAccount(run, browserOptions = {}) {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const context = await browser.newContext({ ...browserOptions, serviceWorkers: "block" });
    const simulatorRequests = [];
    const writes = [];
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === origin && !url.pathname.startsWith("/api/") && request.method() === "GET") {
        return route.continue();
      }
      if (request.method() !== "GET" && url.pathname.startsWith("/api/")) writes.push(url.pathname);
      if (request.frame().url() === simulator && (url.pathname.startsWith("/api/") || url.origin !== origin)) {
        simulatorRequests.push(url.pathname);
      }
      if (url.origin === origin && url.pathname === "/api/codexforge/trading-research/practice" && request.method() === "GET") {
        return route.fulfill({ json: { configured: false, currency: "GBP", allocationPence: 10000,
          reservedPence: 0, availableCashPence: null, orders: [], instruments: [] } });
      }
      return route.abort();
    });

    await run(context);
    assert.deepEqual(simulatorRequests, []);
    assert.deepEqual(writes, []);
  } finally {
    await browser.close();
  }
}

test("offline trade reconciles on the Trading screen after reopening", { timeout: 180_000 }, async () => {
  await withOfflineAccount(async (context) => {
    let page = await context.newPage();
    await page.goto(trading, { waitUntil: "domcontentloaded" });
    await page.getByRole("link", { name: "Open offline simulator" }).click();
    await page.waitForURL(simulator);
    await checkFigure(page, "Virtual cash", "£100.00");
    await checkFigure(page, "Open position", "0 shares");
    await checkFigure(page, "Open P&L", "£0.00");
    await checkFigure(page, "Realised P&L", "£0.00");
    const size = page.getByLabel("Number of shares");
    const open = page.getByRole("button", { name: "Open virtual position" });
    await size.fill("8");
    await page.getByText("The purchase including its fee exceeds your virtual cash.").waitFor();
    assert.ok(await open.isDisabled());
    await size.fill("4");
    await page.getByText("Total cost £50.25", { exact: true }).waitFor();
    await open.click();
    await checkFigure(page, "Virtual cash", "£49.75");
    await checkFills(page, [buy]);

    await page.reload({ waitUntil: "domcontentloaded" });
    await checkFigure(page, "Open position", "4 shares");
    await page.getByText("The position cost £50.25 including the entry fee.").waitFor();
    await context.setOffline(true);
    await page.getByRole("button", { name: "Next sample price" }).click();
    await page.getByText("Net proceeds £52.55", { exact: true }).waitFor();
    await page.getByText(/profit of £2\.30 after both fees/).waitFor();
    await checkFigure(page, "Account value", "£102.55");
    await checkFigure(page, "Open P&L", "£2.55");
    await checkFigure(page, "Realised P&L", "£0.00");
    await page.getByRole("button", { name: "Close virtual position" }).click();
    await checkFigure(page, "Virtual cash", "£102.30");
    await checkFigure(page, "Open position", "0 shares");
    await checkFills(page, [buy, sell]);

    await page.close();
    await context.setOffline(false);
    page = await context.newPage();
    await page.goto(trading, { waitUntil: "domcontentloaded" });
    await page.getByRole("link", { name: "Open offline simulator" }).click();
    await page.waitForURL(simulator);
    await checkFigure(page, "Virtual cash", "£102.30");
    await checkFigure(page, "Account value", "£102.30");
    await checkFigure(page, "Open position", "0 shares");
    await page.getByRole("heading", { name: "SAMPLE · £13.20 per share" }).waitFor();
    await checkFills(page, [buy, sell]);
    await checkFigure(page, "Realised P&L", "£2.30");
    await checkFigure(page, "Open P&L", "£0.00");
  });
});

test("a rapid buy, back, forward and reload preserve one fill, and a later identical buy succeeds", { timeout: 90_000 }, async () => {
  await withOfflineAccount(async (context) => {
    const buyer = await context.newPage();
    const observer = await context.newPage();
    await observer.goto(simulator);
    await checkFigure(observer, "Virtual cash", "£100.00");
    await buyer.goto(trading);
    await buyer.getByRole("link", { name: "Open offline simulator" }).click();
    await buyer.getByLabel("Number of shares").fill("4");
    await buyer.getByRole("button", { name: "Open virtual position" }).dblclick({ delay: 40 });
    await buyer.evaluate(() => navigator.locks.request("jarvis.offline-trading.ledger.v1", () => {}));
    for (const tab of [buyer, observer]) {
      await checkFills(tab, [buy]);
      await checkFigure(tab, "Virtual cash", "£49.75");
    }

    await buyer.goBack();
    await buyer.waitForURL(trading);
    await buyer.goForward();
    await buyer.waitForURL(simulator);
    await checkFills(buyer, [buy]);
    await buyer.reload();
    await checkFigure(buyer, "Open position", "4 shares");
    await checkFills(buyer, [buy]);

    const samePriceSale = ["1", "Sell", "4", "£12.50", "£0.25", "£49.75", "£99.50"];
    const secondBuy = ["1", "Buy", "4", "£12.50", "£0.25", "-£50.25", "£49.25"];
    await buyer.getByRole("button", { name: "Close virtual position" }).click();
    await checkFills(observer, [buy, samePriceSale]);
    await buyer.getByLabel("Number of shares").fill("4");
    await buyer.getByRole("button", { name: "Open virtual position" }).focus();
    await buyer.keyboard.down("Enter");
    await checkFills(observer, [buy, samePriceSale, secondBuy]);
    // Repeat keydown during the original key hold, after the first buy finished.
    await buyer.keyboard.down("Enter");
    await buyer.keyboard.down("Enter");
    await buyer.keyboard.up("Enter");
    await buyer.evaluate(() => navigator.locks.request("jarvis.offline-trading.ledger.v1", () => {}));
    await buyer.close();
    const reopened = await context.newPage();
    await reopened.goto(simulator);
    for (const tab of [reopened, observer]) {
      await checkFills(tab, [buy, samePriceSale, secondBuy]);
      await checkFigure(tab, "Virtual cash", "£49.25");
      await checkFigure(tab, "Open position", "4 shares");
    }
  });
});

test("slow hydration and a page reload preserve the entered size before a rapid buy", { timeout: 90_000 }, async () => {
  await withOfflineAccount(async (context) => {
    const buyer = await context.newPage();
    let releaseScripts;
    let gate = new Promise(resolve => { releaseScripts = resolve; });
    await buyer.route("**/_next/**/*.js*", async route => {
      await gate;
      await route.fallback();
    });
    try {
      await buyer.goto(simulator, { waitUntil: "commit" });
      await buyer.getByText("Opening your ledger…", { exact: true }).waitFor();
      const size = buyer.getByLabel("Number of shares");
      const open = buyer.getByRole("button", { name: "Open virtual position" });
      assert.equal(await open.count(), 0);
      releaseScripts();
      await size.fill("4");
      await buyer.getByText("Total cost £50.25", { exact: true }).waitFor();

      gate = new Promise(resolve => { releaseScripts = resolve; });
      await buyer.reload({ waitUntil: "commit" });
      await buyer.getByText("Opening your ledger…", { exact: true }).waitFor();
      assert.equal(await open.count(), 0);
      releaseScripts();
      assert.equal(await size.inputValue(), "4", "the remounted quote must keep the size the trader entered");
      await checkFigure(buyer, "Virtual cash", "£100.00");
      await buyer.getByText("Total cost £50.25", { exact: true }).waitFor();
      await open.dblclick({ delay: 40 });
      await checkFills(buyer, [buy]);
    } finally { releaseScripts(); }
  });
});

test("a browser-restored size must match the displayed quote before a buy can be recorded", { timeout: 60_000 }, async () => {
  await withOfflineAccount(async (context) => {
    const page = await context.newPage();
    await page.goto(simulator);
    const size = page.getByLabel("Number of shares");
    // Browser form restoration can set the native value without dispatching an input event.
    await size.evaluate(input => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "4"));
    assert.equal(await size.inputValue(), "4");
    await page.getByText("Total cost £12.75", { exact: true }).waitFor();
    const open = page.getByRole("button", { name: "Open virtual position" });
    await open.dblclick({ delay: 40 });
    const afterClick = await page.evaluate(() =>
      navigator.locks.request("jarvis.offline-trading.ledger.v1", () => localStorage.getItem("jarvis.offline-trading.ledger.v1")));
    assert.equal(afterClick, null, "an unreviewed quantity must never buy the default one share");
    await page.getByRole("alert").filter({ hasText: "Review the updated total" }).waitFor();
    await page.getByText("Total cost £50.25", { exact: true }).waitFor();
    await checkFigure(page, "Virtual cash", "£100.00");
    await open.click();
    await checkFills(page, [buy]);
  });
});

test("releasing a held buy key after another tab buys cannot close its position", { timeout: 60_000 }, async () => {
  await withOfflineAccount(async (context) => {
    const buyer = await context.newPage();
    const other = await context.newPage();
    for (const tab of [buyer, other]) {
      await tab.goto(simulator);
      await tab.getByLabel("Number of shares").fill("4");
    }
    await other.getByRole("button", { name: "Open virtual position" }).focus();
    await other.keyboard.down("Space");
    await buyer.getByRole("button", { name: "Open virtual position" }).click();
    await other.getByRole("button", { name: "Close virtual position" }).waitFor();
    await other.keyboard.up("Space");
    await other.evaluate(() => navigator.locks.request("jarvis.offline-trading.ledger.v1", () => {}));
    for (const tab of [other, buyer]) {
      assert.deepEqual(await tab.getByRole("table", { name: "Trade history" }).locator("tbody tr td:nth-child(2)").allTextContents(), ["Buy"]);
      await checkFills(tab, [buy]);
      await checkFigure(tab, "Virtual cash", "£49.75");
    }
  });
});

test("a buy gesture begun at an old quote cannot buy at the next sample price", { timeout: 60_000 }, async () => {
  await withOfflineAccount(async (context) => {
    const reviewer = await context.newPage();
    const driver = await context.newPage();
    await driver.goto(simulator);
    await checkFigure(driver, "Virtual cash", "£100.00");
    await reviewer.goto(simulator);
    await reviewer.getByRole("radio", { name: "Cash budget" }).check();
    await reviewer.getByLabel("Buy budget in pounds").fill("50.25");
    await reviewer.getByText("Total cost £50.25", { exact: true }).waitFor();
    const open = reviewer.getByRole("button", { name: "Open virtual position" });
    await open.scrollIntoViewIfNeeded();
    const button = await open.boundingBox();
    await reviewer.mouse.move(button.x + button.width / 2, button.y + button.height / 2);
    await reviewer.mouse.down();
    await driver.getByRole("button", { name: "Next sample price" }).click();
    await reviewer.getByText("Total cost £39.85", { exact: true }).waitFor();
    await reviewer.mouse.up();
    await reviewer.evaluate(() => navigator.locks.request("jarvis.offline-trading.ledger.v1", () => {}));
    assert.equal(await reviewer.getByRole("table", { name: "Trade history" }).count(), 0, "Releasing the old quote cannot spend cash");
    await checkFigure(reviewer, "Virtual cash", "£100.00");
    await open.click();
    await checkFigure(driver, "Virtual cash", "£60.15");
    await reviewer.reload();
    for (const tab of [reviewer, driver]) {
      await checkFills(tab, [["2", "Buy", "3", "£13.20", "£0.25", "-£39.85", "£60.15"]]);
      await checkFigure(tab, "Virtual cash", "£60.15");
    }
  });
});

async function withMobileTrade(run) {
  await withOfflineAccount(async (context) => {
    const driver = await context.newPage();
    const phone = await context.newPage();
    for (const page of [driver, phone]) {
      await page.goto(simulator);
      await checkFigure(page, "Virtual cash", "£100.00");
    }
    const input = await context.newCDPSession(phone);
    async function hold(button) {
      await button.scrollIntoViewIfNeeded();
      const box = await button.boundingBox();
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 };
      await input.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    }
    async function release() {
      await input.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      // Include Chrome's delayed compatibility click before checking for an unwanted fill.
      await phone.waitForTimeout(500);
      await phone.evaluate(() => navigator.locks.request("jarvis.offline-trading.ledger.v1", () => {}));
    }
    await run({ phone, driver, hold, release });
  }, { isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });
}

test("mobile held touch across a price change requires a fresh tap at the new quote", { timeout: 60_000 }, async () => {
  await withMobileTrade(async ({ phone, driver, hold, release }) => {
    const buyButton = phone.getByRole("button", { name: "Open virtual position" });
    await hold(buyButton);
    await driver.getByRole("button", { name: "Next sample price" }).click();
    await phone.getByText("Total cost £13.45", { exact: true }).waitFor();
    await release();
    assert.equal(await phone.getByRole("table", { name: "Trade history" }).count(), 0, "Releasing the old tap must leave the ledger empty");
    await checkFigure(phone, "Virtual cash", "£100.00");
    await buyButton.tap();
    const bought = ["2", "Buy", "1", "£13.20", "£0.25", "-£13.45", "£86.55"];
    await checkFills(driver, [bought]);

    // Screen-reader-style default action on the accessible button, without pointer events.
    await phone.getByRole("button", { name: "Close virtual position" }).evaluate(button => button.click());
    const sold = ["2", "Sell", "1", "£13.20", "£0.25", "£12.95", "£99.50"];
    await checkFills(driver, [bought, sold]);
    await buyButton.press("Space");
    const repurchase = ["2", "Buy", "1", "£13.20", "£0.25", "-£13.45", "£86.05"];
    await checkFills(driver, [bought, sold, repurchase]);

    const errors = [];
    phone.on("pageerror", error => errors.push(error.message));
    await phone.getByRole("button", { name: "Close virtual position" }).evaluate(button => {
      const original = Object.getOwnPropertyDescriptor(window, "PointerEvent");
      try {
        delete window.PointerEvent;
        button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
      } finally {
        Object.defineProperty(window, "PointerEvent", original);
      }
    });
    await checkFills(driver, [bought, sold, repurchase, ["2", "Sell", "1", "£13.20", "£0.25", "£12.95", "£99.00"]]);
    assert.deepEqual(errors, [], "A compatibility click can activate the control without a PointerEvent global");
  });
});

test("mobile held touch cannot act on a position opened or replaced by another tab", { timeout: 60_000 }, async () => {
  await withMobileTrade(async ({ phone, driver, hold, release }) => {
    const open = "Open virtual position";
    const close = "Close virtual position";
    const action = (page, name) => page.getByRole("button", { name });
    const first = ["1", "Buy", "1", "£12.50", "£0.25", "-£12.75", "£87.25"];
    await hold(action(phone, open));
    await action(driver, open).click();
    await action(phone, close).waitFor();
    await release();
    await checkFills(phone, [first]);

    await hold(action(phone, close));
    await action(driver, close).click();
    await action(driver, open).click();
    const history = [first, ["1", "Sell", "1", "£12.50", "£0.25", "£12.25", "£99.50"],
      ["1", "Buy", "1", "£12.50", "£0.25", "-£12.75", "£86.75"]];
    await checkFills(phone, history);
    await release();
    for (const tab of [phone, driver]) {
      await checkFills(tab, history);
      await checkFigure(tab, "Open position", "1 share");
      await checkFigure(tab, "Virtual cash", "£86.75");
    }
  });
});

test("Trading instructions and simulator fills remain readable on desktop and phones", { timeout: 90_000 }, async (t) => {
  await withOfflineAccount(async (context) => {
    const fixture = { configured: true, currency: "GBP", allocationPence: 10000, reservedPence: 500,
      availableCashPence: 9500, instruments: [{ ticker: "SAMPLE", name: "Fictional sample share" }],
      orders: [{ id: "fixture", ticker: "SAMPLE", quantity: 2, limitPrice: 2.5, reservedPence: 500,
        status: "unconfirmed", createdAt: "2026-01-02T12:00:00Z", brokerOrderId: "FICTITIOUS-012345678901234567890123456789" }] };
    const scan = { scannedAt: "2026-01-02T12:00:00Z", headlines: [], issues: [], quotes: [{ group: "stocks",
      symbol: "SAMPLE", label: "Fictional sample share", value: 12.5, unit: "GBP", precision: "day",
      observedAt: "2026-01-02", source: "Fixture", sourceUrl: "#fixture", stale: true }] };
    for (const [endpoint, json] of [["practice", fixture], ["scan", scan]]) {
      await context.route(origin + "/api/codexforge/trading-research/" + endpoint, (route) => {
        assert.equal(route.request().method(), "GET");
        return route.fulfill({ json });
      });
    }
    const page = await context.newPage();
    const sizes = [];
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 850 });
      await page.goto(trading, { waitUntil: "domcontentloaded" });
      const practice = page.getByRole("region", { name: "Trading 212 practice orders" });
      const reference = practice.getByText(/Broker reference FICTITIOUS/);
      await reference.waitFor();
      await page.getByRole("button", { name: "Scan markets and news" }).click();
      const quote = page.getByText(/Stale observation/).locator("..");
      await quote.waitFor();
      const font = (locator) => locator.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
      const leftAndRight = (locator) => locator.evaluate(el => {
        const box = el.getBoundingClientRect();
        return { left: box.left, right: box.right };
      });
      const formLabel = practice.getByLabel("Buy limit per share (£)").locator("..");
      const text = { label: await font(formLabel), budget: await font(practice.getByText(/practice budget before fees/)),
        reference: await font(reference), quote: await font(quote), counter: await font(page.getByText(/^0 \/ \d+ characters$/)) };
      const inputBox = await leftAndRight(practice.getByLabel("Instrument"));
      const referenceFits = await reference.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const bounds = el.getBoundingClientRect();
        return Array.from(range.getClientRects()).every(rect => rect.right <= Math.min(innerWidth, bounds.right) + 1);
      });
      await page.goto(simulator, { waitUntil: "domcontentloaded" });
      const table = page.getByRole("table", { name: "Trade history" });
      if (width === 1280) {
        await page.getByRole("button", { name: "Open virtual position" }).click();
        await page.getByRole("button", { name: "Close virtual position" }).click();
      }
      await table.waitFor();
      const size = await table.evaluate(el => ({ content: el.parentElement.scrollWidth, available: el.parentElement.clientWidth }));
      const draft = table.getByRole("button", { name: "Draft question" });
      const draftBox = await leftAndRight(draft);
      const columns = await table.getByRole("columnheader").count();
      const cashLabel = await table.locator("tbody tr").last().locator("td").nth(6).evaluate(el => getComputedStyle(el, "::before").content);
      await page.getByLabel("Number of shares").focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      const focus = await draft.evaluate(el => el === document.activeElement && el.matches(":focus-visible") && getComputedStyle(el).outlineStyle !== "none");
      const filename = "long-name-".repeat(14) + "ledger.json";
      await page.getByLabel("Choose a ledger file to preview").setInputFiles({ name: filename,
        mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ format: "jarvis-offline-trading", version: 1, actions: [] })) });
      await page.getByRole("heading", { name: "Restore preview" }).waitFor();
      const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      sizes.push({ width, text, inputBox, referenceFits, size, draftBox, columns, cashLabel, focus, pageWidth });
    }
    t.diagnostic(JSON.stringify(sizes));
    for (const row of sizes) {
      assert.ok(Object.values(row.text).every(px => px >= 16), "Trading body, fields and order details at " + row.width);
      assert.ok(row.inputBox.left >= 0 && row.inputBox.right <= row.width + 1);
      assert.ok(row.referenceFits, "Long practice references wrap in the order");
      assert.ok(row.size.content <= row.size.available + 1, "Read a whole simulator fill without sideways scrolling");
      assert.ok(row.draftBox.left >= 0 && row.draftBox.right <= row.width + 1);
      assert.equal(row.columns, 8);
      if (row.width < 700) assert.match(row.cashLabel, /Cash after/);
      assert.ok(row.focus, "Visible keyboard focus on the trade question");
      assert.ok(row.pageWidth <= row.width + 1, "Preview filename wraps within the viewport");
    }
    fixture.configured = false;
    fixture.orders = [];
    await page.goto(trading, { waitUntil: "domcontentloaded" });
    const setup = page.getByText(/Connecting your Trading 212 practice account/);
    await setup.waitFor();
    assert.ok(await setup.evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 16 && el.scrollWidth <= el.clientWidth + 1));
  });
});

test("a cash budget sizes whole shares including the fee at the current sample price", { timeout: 90_000 }, async () => {
  await withOfflineAccount(async (context) => {
    const page = await context.newPage();
    await page.goto(simulator, { waitUntil: "domcontentloaded" });
    await page.getByLabel("Number of shares").fill("4");
    await page.getByText("Total cost £50.25", { exact: true }).waitFor();
    await page.getByRole("radio", { name: "Cash budget" }).check({ timeout: 3000 });
    await context.setOffline(true);
    const budget = page.getByLabel("Buy budget in pounds");
    const open = page.getByRole("button", { name: "Open virtual position" });
    for (const input of ["", "-1", "5.999", "1e2"]) {
      await budget.fill(input);
      assert.ok(await open.isDisabled());
    }
    await budget.fill("100.01");
    await page.getByText(/Enter a budget within your £100.00/).waitFor();
    assert.ok(await open.isDisabled());
    await budget.fill("12.74");
    await page.getByText(/One share costs £12.75 including the fee/).waitFor();
    assert.ok(await open.isDisabled());
    await budget.fill("12.75");
    await page.getByText("Total cost £12.75", { exact: true }).waitFor();
    await budget.fill("£50");
    await page.getByText("Total cost £37.75", { exact: true }).waitFor();
    await page.getByText(/£12.25 of your budget would stay unspent/).waitFor();
    await budget.fill("50.24");
    await page.getByText("Total cost £37.75", { exact: true }).waitFor();
    await budget.fill("50.25");
    await page.getByText("Total cost £50.25", { exact: true }).waitFor();
    await page.getByText(/£0.00 of your budget would stay unspent/).waitFor();
    await page.getByRole("button", { name: "Next sample price" }).click();
    await page.getByText("Total cost £39.85", { exact: true }).waitFor();
    await page.getByText(/£10.40 of your budget would stay unspent/).waitFor();
    await checkFigure(page, "Virtual cash", "£100.00");
    await open.click();
    const purchase = ["2", "Buy", "3", "£13.20", "£0.25", "-£39.85", "£60.15"];
    await checkFills(page, [purchase]);
    await checkFigure(page, "Open position", "3 shares");
    await page.getByRole("button", { name: "Next sample price" }).click();
    await page.getByRole("button", { name: "Close virtual position" }).click();
    await context.setOffline(false);
    await page.reload({ waitUntil: "domcontentloaded" });
    await checkFigure(page, "Virtual cash", "£95.60");
    await checkFigure(page, "Realised P&L", "-£4.40");
    await checkFills(page, [purchase, ["3", "Sell", "3", "£11.90", "£0.25", "£35.45", "£95.60"]]);
    await page.getByRole("radio", { name: "Cash budget" }).check();
    await budget.fill("96");
    await page.getByText(/Enter a budget within your £95.60/).waitFor();
    assert.ok(await open.isDisabled());
  });
});

test("two simulator tabs reconcile a losing position and reject a stale buy", { timeout: 180_000 }, async () => {
  await withOfflineAccount(async (context) => {
    const first = await context.newPage();
    const second = await context.newPage();
    const tabs = [first, second];
    for (const tab of tabs) {
      await tab.goto(simulator, { waitUntil: "domcontentloaded" });
      await checkFigure(tab, "Virtual cash", "£100.00");
    }
    await first.getByRole("button", { name: "Next sample price" }).click();
    const quote = "SAMPLE · £13.20 per share";
    for (const tab of tabs) {
      await tab.getByRole("heading", { name: quote }).waitFor();
      const size = tab.getByLabel("Number of shares");
      await size.fill("8");
      await tab.getByText("The purchase including its fee exceeds your virtual cash.").waitFor();
      assert.ok(await tab.getByRole("button", { name: "Open virtual position" }).isDisabled());
      await size.fill("4");
      await tab.getByText("Total cost £53.05", { exact: true }).waitFor();
    }

    // Hold the browser's ledger lock until both clicks have queued against the same balance.
    const ledgerLock = "jarvis.offline-trading.ledger.v1";
    await first.evaluate((name) => {
      void navigator.locks.request(name, () => new Promise((resolve) => { window.releaseTestLock = resolve; }));
    }, ledgerLock);
    await first.waitForFunction(() => typeof window.releaseTestLock === "function");
    await Promise.all(tabs.map((tab) => tab.getByRole("button", { name: "Open virtual position" }).click()));
    await first.waitForFunction(async (name) => {
      const state = await navigator.locks.query();
      return state.pending.filter((lock) => lock.name === name).length === 2;
    }, ledgerLock);
    await first.evaluate(() => window.releaseTestLock());

    const lossBuy = ["2", "Buy", "4", "£13.20", "£0.25", "-£53.05", "£46.95"];
    const lossSell = ["3", "Sell", "4", "£11.90", "£0.25", "£47.35", "£94.30"];
    for (const tab of tabs) {
      await checkFigure(tab, "Virtual cash", "£46.95");
      await checkFigure(tab, "Open position", "4 shares");
      await checkFills(tab, [lossBuy]);
    }
    const staleTab = await Promise.any(tabs.map(async (tab) => {
      await tab.getByRole("alert").filter({ hasText: /another tab/i }).waitFor({ timeout: 5000 });
      return tab;
    }));
    await context.setOffline(true);
    await staleTab.getByRole("button", { name: "Refresh saved ledger" }).click();
    await checkFigure(staleTab, "Virtual cash", "£46.95");
    await checkFills(staleTab, [lossBuy]);
    assert.ok(await staleTab.getByRole("region", { name: "Virtual account" }).evaluate((el) => el === document.activeElement));
    assert.equal(await staleTab.getByRole("alert").filter({ hasText: /another tab/i }).count(), 0);
    await staleTab.getByRole("button", { name: "Next sample price" }).click();
    for (const tab of tabs) {
      await tab.getByText("Net proceeds £47.35", { exact: true }).waitFor();
      await tab.getByText(/loss of £5\.70 after both fees/).waitFor();
      await checkFigure(tab, "Account value", "£94.55");
      await checkFigure(tab, "Open P&L", "-£5.45");
      await checkFigure(tab, "Realised P&L", "£0.00");
    }
    await second.getByRole("button", { name: "Close virtual position" }).click();
    for (const tab of tabs) {
      await checkFigure(tab, "Virtual cash", "£94.30");
      await checkFigure(tab, "Open position", "0 shares");
      await checkFigure(tab, "Open P&L", "£0.00");
      await checkFigure(tab, "Realised P&L", "-£5.70");
      await checkFills(tab, [lossBuy, lossSell]);
      await tab.close();
    }
    await context.setOffline(false);
    const reopened = await context.newPage();
    await reopened.goto(simulator, { waitUntil: "domcontentloaded" });
    await checkFigure(reopened, "Account value", "£94.30");
    await checkFigure(reopened, "Realised P&L", "-£5.70");
    await checkFills(reopened, [lossBuy, lossSell]);

    // A subsequent position keeps the earlier realised loss while its open P&L changes.
    await reopened.getByRole("button", { name: "Open virtual position" }).click();
    await checkFigure(reopened, "Open P&L", "-£0.25");
    await reopened.getByRole("button", { name: "Next sample price" }).click();
    await checkFigure(reopened, "Open P&L", "£0.60");
    await checkFigure(reopened, "Realised P&L", "-£5.70");
    await reopened.getByRole("button", { name: "Close virtual position" }).click();
    await checkFigure(reopened, "Realised P&L", "-£5.35");
    await checkFigure(reopened, "Virtual cash", "£94.65");
  });
});

test("a restored tab rereads cash and history when it missed a storage notification", { timeout: 90_000 }, async () => {
  await withOfflineAccount(async (context) => {
    const buyer = await context.newPage();
    const observer = await context.newPage();
    for (const tab of [buyer, observer]) {
      await tab.goto(simulator, { waitUntil: "domcontentloaded" });
      await checkFigure(tab, "Virtual cash", "£100.00");
    }
    // Model a suspended page missing one notification, then resuming from the page cache.
    await observer.evaluate(() => {
      function missLedgerUpdate(event) {
        if (event.key !== "jarvis.offline-trading.ledger.v1") return;
        event.stopImmediatePropagation();
        window.missedTestNotification = true;
        window.removeEventListener("storage", missLedgerUpdate, true);
      }
      window.addEventListener("storage", missLedgerUpdate, true);
    });
    await buyer.getByRole("button", { name: "Open virtual position" }).click();
    await checkFigure(buyer, "Virtual cash", "£87.25");
    await observer.waitForFunction(() => window.missedTestNotification);
    await observer.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await observer.getByText("Virtual cash", { exact: true }).locator("..").getByText("£87.25").waitFor({ timeout: 3000 });
    await checkFills(observer, [["1", "Buy", "1", "£12.50", "£0.25", "-£12.75", "£87.25"]]);
  });
});

test("local ledger transfer previews a file, restores across profiles and protects divergent history", { timeout: 180_000 }, async () => {
  await withOfflineAccount(async (source) => {
    const from = await source.newPage();
    await from.goto(simulator, { waitUntil: "domcontentloaded" });
    await from.evaluate(() => localStorage.setItem("fixture-unrelated-note", "unshared test note"));
    const act = (page, name) => page.getByRole("button", { name, exact: true }).click();
    const advance = (page) => act(page, "Next sample price");
    await from.getByLabel("Number of shares").fill("4");
    await act(from, "Open virtual position");
    await advance(from);
    await act(from, "Close virtual position");
    await from.getByLabel("Number of shares").fill("1");
    await act(from, "Open virtual position");
    await checkFigure(from, "Virtual cash", "£88.85");

    async function download() {
      const [file] = await Promise.all([from.waitForEvent("download"), act(from, "Export ledger")]);
      assert.equal(file.suggestedFilename(), "jarvis-offline-ledger.json");
      return { name: file.suggestedFilename(), mimeType: "application/json", buffer: await fs.readFile(await file.path()) };
    }
    const first = await download();
    const content = JSON.parse(first.buffer);
    assert.deepEqual(content, { format: "jarvis-offline-trading", version: 1, actions: [
      { kind: "buy", shares: 4 }, { kind: "advance" }, { kind: "sell" }, { kind: "buy", shares: 1 },
    ] });

    await withOfflineAccount(async (destination) => {
      const to = await destination.newPage();
      await to.goto(simulator, { waitUntil: "domcontentloaded" });
      const choose = (file) => to.getByLabel("Choose a ledger file to preview").setInputFiles(file);
      const restore = to.getByRole("button", { name: "Restore ledger", exact: true });
      const preview = to.getByRole("region", { name: "Restore preview" });
      await choose(first);
      await preview.getByText(/3 trade entries/).waitFor();
      await checkFigure(to, "Cash in file", "£88.85");
      await checkFigure(to, "Shares in file", "1");
      await checkFigure(to, "Realised P&L in file", "£2.30");
      await preview.getByText("Review trade entries").click();
      await preview.getByText(/Sell 4 at £13.20 each · fee £0.25 · cash after £102.30/).waitFor();
      await checkFigure(to, "Virtual cash", "£100.00");
      await act(to, "Cancel preview");
      assert.equal(await preview.count(), 0);

      for (const invalid of ["{", JSON.stringify({ ...content, version: 9 }),
        JSON.stringify({ ...content, actions: [{ kind: "sell" }] }),
        JSON.stringify({ ...content, actions: [{ kind: "advance", note: "unshared test note" }] })]) {
        await choose(first);
        await preview.waitFor();
        await choose({ name: "invalid.json", mimeType: "application/json", buffer: Buffer.from(invalid) });
        await to.getByRole("alert").filter({ hasText: /file|ledger|action/i }).waitFor();
        assert.equal(await restore.count(), 0);
        assert.equal(await preview.count(), 0);
        await checkFigure(to, "Virtual cash", "£100.00");
      }
      await choose(first);
      await restore.click();
      await to.getByText("Ledger restored in this browser profile.").waitFor();
      await to.reload({ waitUntil: "domcontentloaded" });
      await checkFigure(to, "Virtual cash", "£88.85");
      await checkFigure(to, "Open position", "1 share");
      await checkFigure(to, "Realised P&L", "£2.30");
      await checkFills(to, [buy, sell, ["2", "Buy", "1", "£13.20", "£0.25", "-£13.45", "£88.85"]]);

      await advance(from);
      const extension = await download();
      await choose(extension);
      await preview.getByText(/continues this profile/).waitFor();
      await restore.click();
      await to.getByRole("heading", { name: "SAMPLE · £11.90 per share" }).waitFor();
      await choose(first);
      await preview.getByText(/already contains every action/).waitFor();
      assert.equal(await restore.count(), 0);

      await advance(from);
      await choose(await download());
      await preview.getByText(/continues this profile/).waitFor();
      const otherTab = await destination.newPage();
      await otherTab.goto(simulator, { waitUntil: "domcontentloaded" });
      await act(otherTab, "Close virtual position");
      await preview.getByText(/destination changed/).waitFor();
      assert.equal(await restore.count(), 0);
      await act(to, "Review updated destination");
      await preview.getByText(/histories differ/).waitFor();
      assert.equal(await restore.count(), 0);
      await to.reload({ waitUntil: "domcontentloaded" });
      await checkFigure(to, "Virtual cash", "£100.50");
      await checkFigure(to, "Realised P&L", "£0.50");
      await checkFills(to, [buy, sell, ["2", "Buy", "1", "£13.20", "£0.25", "-£13.45", "£88.85"],
        ["3", "Sell", "1", "£11.90", "£0.25", "£11.65", "£100.50"]]);
    });
    await checkFigure(from, "Open position", "1 share");
  });
});

test("a long restored history opens at recent fills and pages back to the exact closed trade", { timeout: 120_000 }, async () => {
  await withOfflineAccount(async (context) => {
    const page = await context.newPage();
    await page.goto(simulator, { waitUntil: "domcontentloaded" });
    await checkFigure(page, "Virtual cash", "£100.00");
    const step = { kind: "advance" }, actions = [step, step];
    for (let round = 0; round < 500; round++) {
      actions.push({ kind: "buy", shares: 1 }, step, { kind: "sell" }, step, step, step);
    }
    const buffer = Buffer.from(JSON.stringify({ format: "jarvis-offline-trading", version: 1, actions }));
    await page.getByLabel("Choose a ledger file to preview").setInputFiles({ name: "practice.json", mimeType: "application/json", buffer });
    await page.getByRole("button", { name: "Restore ledger", exact: true }).click();
    await checkFigure(page, "Virtual cash", "£275.00");
    const rows = page.getByRole("table", { name: "Trade history" }).locator("tbody tr");
    assert.equal(await rows.count(), 25, "a long ledger mounts one page of trade rows");
    const nav = page.getByRole("navigation", { name: "Trade history pages" });
    await nav.getByText("Trades 976–1000 of 1000", { exact: true }).waitFor();
    // The buy paired with the first sale on the page is on the previous page.
    const cells = await rows.first().locator("td").allTextContents();
    assert.deepEqual(cells.slice(0, 4), ["1952", "Sell", "1", "£12.75"]);
    await rows.first().getByRole("button", { name: "Draft question" }).click();
    const draft = page.getByRole("textbox", { name: "Review your offline trade question" });
    assert.match(await draft.inputValue(), /in sample 1951 and sold at £12\.75 each in sample 1952/);
    await nav.getByRole("button", { name: "First trades" }).click();
    await nav.getByText("Trades 1–25 of 1000", { exact: true }).waitFor();
    assert.equal((await rows.first().locator("td").allTextContents())[0], "3");
    await nav.getByRole("button", { name: "Newer trades" }).click();
    await nav.getByText("Trades 26–50 of 1000", { exact: true }).waitFor();
    await nav.getByRole("button", { name: "Older trades" }).click();
    await page.getByRole("button", { name: "Discard draft" }).click();
    await nav.getByText("Trades 976–1000 of 1000", { exact: true }).waitFor();
    assert.equal(await rows.first().getByRole("button").evaluate(button => button === document.activeElement), true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await checkFigure(page, "Realised P&L", "£175.00");
    assert.equal(await rows.count(), 25);
    await nav.getByRole("button", { name: "First trades" }).click();
    await nav.getByRole("button", { name: "Latest trades" }).click();
    await nav.getByText("Trades 976–1000 of 1000", { exact: true }).waitFor();
  }, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
});

test("a large valid practice ledger displays its exact final penny", { timeout: 60_000 }, async () => {
  await withOfflineAccount(async (context) => {
    const advance = { kind: "advance" };
    const actions = [advance, advance];
    let cash = 10000n;
    for (let round = 0; round < 401; round++) {
      const shares = (cash - 25n) / 1190n;
      actions.push({ kind: "buy", shares: Number(shares) }, advance, { kind: "sell" }, advance, advance, advance);
      cash += 85n * shares - 50n;
    }
    assert.equal(cash, 8956831603429585n);
    const ledger = JSON.stringify({ format: "jarvis-offline-trading", version: 1, actions });
    const page = await context.newPage();
    await page.goto(simulator, { waitUntil: "domcontentloaded" });
    await checkFigure(page, "Virtual cash", "£100.00");
    await page.getByLabel("Choose a ledger file to preview").setInputFiles({
      name: "pence.json", mimeType: "application/json", buffer: Buffer.from(ledger),
    });
    await page.getByRole("button", { name: "Restore ledger", exact: true }).click();
    const expected = "£89,568,316,034,295.85";
    const lastTrade = page.getByRole("table", { name: "Trade history" }).locator("tbody tr").last();
    assert.equal(await lastTrade.getByRole("cell").nth(6).innerText(), expected);
    await checkFigure(page, "Virtual cash", expected);
    await checkFigure(page, "Realised P&L", "£89,568,316,034,195.85");
  });
});

test("only the edited closed-trade question reaches Trader Builder after Send", { timeout: 240_000 }, async (t) => {
  require("./codexforge-brain-runtime.cjs");
  const { createJarvisChatService } = require("@/lib/codexforge/jarvis-chat/jarvis-chat-service.server");
  const { createJarvisChatPersistenceForTesting } = require("@/lib/codexforge/jarvis-chat/jarvis-chat-persistence.server");
  const { createJarvisChatLifecycleAdapterForTesting } = require("@/lib/codexforge/jarvis-chat/jarvis-chat-private-alpha-adapter.server");
  const { createPrivateAlphaOllamaProviderAdapter } = require("@/lib/codexforge/private-alpha/private-alpha-ollama-adapter.server");
  const runtime = require("@/lib/codexforge/jarvis-chat/jarvis-chat-runtime.server");
  const suffix = "trade-" + randomUUID();
  const parent = path.resolve(".codexforge/private-alpha-tests");
  const dir = path.resolve(parent, suffix);
  assert.equal(path.dirname(dir), parent);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  process.env.CODEXFORGE_JARVIS_CHAT_DETERMINISTIC_TEST_MODE = "1";
  process.env.CODEXFORGE_JARVIS_CHAT_DETERMINISTIC_TEST_SUFFIX = suffix;
  process.env.CODEXFORGE_CREATOR_DETERMINISTIC_TEST_MODE = "1";
  process.env.CODEXFORGE_CREATOR_DETERMINISTIC_TEST_SUFFIX = suffix;
  const local = createPrivateAlphaOllamaProviderAdapter();
  const useOllama = process.env.JARVIS_TRADE_TEST_OLLAMA === "1";
  const prompts = [];
  const provider = {
    identity: local.identity,
    getAvailability: useOllama ? local.getAvailability : async () => ({
      providerAvailable: true, modelAvailable: true, quotaState: "not-applicable", errorCode: null, safeErrorMessage: null,
    }),
    async generateApprovedText(input) {
      prompts.push(input.approvedRequestText);
      if (useOllama) return local.generateApprovedText(input);
      return { outputText: "The £2.80 price gain less £0.50 in fees gives a £2.30 gain.", doneReason: "stop",
        totalDurationNanoseconds: null, loadDurationNanoseconds: null, promptEvalCount: null, evalCount: null };
    },
  };
  const service = createJarvisChatService({ persistence: createJarvisChatPersistenceForTesting(suffix),
    lifecycle: createJarvisChatLifecycleAdapterForTesting(suffix, provider) });
  t.mock.method(runtime, "getJarvisChatRuntimeService", () => service);
  const handlers = {
    "status": require("@/app/api/codexforge/jarvis-chat/status/route"),
    "conversations": require("@/app/api/codexforge/jarvis-chat/conversations/route"),
    "conversations/:id": require("@/app/api/codexforge/jarvis-chat/conversations/[conversationId]/route"),
    "conversations/:id/actions": require("@/app/api/codexforge/jarvis-chat/conversations/[conversationId]/actions/route"),
  };
  // Serve the real chat routes against the disposable store, on a loopback-only listener.
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1:" + server.address().port);
      const endpoint = url.pathname.split("/jarvis-chat/")[1];
      const id = endpoint.match(/^conversations\/([a-f0-9]{24})/)?.[1];
      const handler = handlers[id ? endpoint.replace(id, ":id") : endpoint][req.method];
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const request = new Request(url, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : null });
      const response = await handler(request, { params: Promise.resolve({ conversationId: id }) });
      res.writeHead(response.status, { "Content-Type": "application/json" }).end(await response.text());
    } catch (error) {
      res.writeHead(500).end(String(error));
    }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const fixtureOrigin = "http://127.0.0.1:" + server.address().port;
  await withOfflineAccount(async (context) => {
    let allowSend = false;
    const requests = [];
    const saved = [];
    await context.route(origin + "/api/codexforge/brain/learning**", (route) => {
      assert.ok(allowSend && route.request().method() === "GET");
      return route.fulfill({ json: { ok: true, result: [], developmentChatStatus: "unconfigured" } });
    });
    await context.route(origin + "/api/codexforge/jarvis-chat/**", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const endpoint = url.pathname.split("/jarvis-chat/")[1];
      requests.push(endpoint);
      assert.ok(allowSend, "Chat accessed before Send");
      if (endpoint === "conversations" && req.method() === "POST") saved.push(req.postDataJSON());
      const response = await route.fetch({ url: fixtureOrigin + url.pathname, headers: {
        ...await req.allHeaders(), host: new URL(fixtureOrigin).host, origin: fixtureOrigin,
      }, timeout: 180_000 });
      return route.fulfill({ response });
    });
    const page = await context.newPage();
    await page.goto(simulator);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const editor = page.getByRole("textbox", { name: "Review your offline trade question" });
    await page.getByLabel("Number of shares").fill("4");
    await button("Open virtual position").click();
    assert.equal(await button("Draft question").count(), 0);
    await button("Next sample price").click();
    await button("Close virtual position").click();
    // Close an unrelated position on a different sample to detect accidental ledger sharing.
    await page.getByLabel("Number of shares").fill("1");
    await button("Open virtual position").click();
    await button("Next sample price").click();
    await button("Close virtual position").click();
    await checkFigure(page, "Virtual cash", "£100.50");
    const choices = button("Draft question");
    assert.equal(await choices.count(), 2);
    await choices.last().click();
    assert.match(await editor.inputValue(), /£11\.90/);
    await button("Discard draft").click();
    await choices.first().click();
    const initial = await editor.inputValue();
    assert.match(initial, /4 fictional SAMPLE shares at £12\.50 each in sample 1 and sold at £13\.20/);
    assert.match(initial, /buy fee was £0\.25 and the sell fee was £0\.25/);
    assert.match(initial, /net change in virtual cash was £2\.30/);
    assert.doesNotMatch(initial, /£11\.90|£100\.50|£102\.30/);
    const edited = initial.replace(" in sample 1", "").replace(" in sample 2", "") + "\nGive the gross gain, total fees and net gain in one sentence.";
    await editor.fill(edited);
    assert.deepEqual(requests, []);
    assert.deepEqual(prompts, []);
    allowSend = true;
    await button("Send to Trader Builder").click();
    const reply = page.getByRole("article", { name: "Jarvis reply" }).first();
    await reply.waitFor({ timeout: 180_000 });
    const answer = await reply.innerText();
    assert.match(answer, /2\.30?\b|230\s*p/i);
    assert.match(answer, /2\.80?\b|280\s*p/i);
    assert.match(answer, /0\.50?\b|50\s*p/i);
    assert.match(answer, /fee|commission|cost/i);
    assert.deepEqual(saved, [{ message: edited }]);
    assert.equal(prompts.length, 1);
    assert.doesNotMatch(prompts[0], /£11\.90|£100\.50|£102\.30|in sample [12]/);
    assert.ok(page.url() === simulator);
    if (useOllama) t.diagnostic("Local model reply: " + answer.slice(0, 600));
  });
});
