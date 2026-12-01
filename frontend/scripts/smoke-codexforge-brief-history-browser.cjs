/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { chromium } = require("playwright-core");
require("./codexforge-brain-runtime.cjs");
const { saveDailyBrief, readDailyBriefHistory, readDailyBriefById } = require("../src/lib/codexforge/trading-research/daily-brief.server.ts");
const { newsBriefHref } = require("../src/lib/codexforge/trading-research/daily-brief-types.ts");

function existingConversation(brief) {
  const id = "123456789abcdef012345678", turnId = "c".repeat(24);
  const when = brief.capturedAt;
  const digest = value => createHash("sha256").update(value).digest("hex");
  const message = (role, text, char) => ({ messageId: char.repeat(24), role, text, textDigest: digest(text), createdAt: when });
  const userMessage = message("user", "Open my saved fixture bulletin.", "a");
  const assistantMessage = message("assistant", "Saved your fixture bulletin.\n" + newsBriefHref(brief.id), "b");
  const turn = {
    turnId, ordinal: 1, state: "succeeded", userMessage, assistantMessage, newsBriefId: brief.id, contextMode: "none",
    ownershipBindingId: "e".repeat(32), envelope: { envelopeVersion: "codexforge.jarvis-chat.envelope.v6",
      providerVisibleRequest: userMessage.text, requestDigest: userMessage.textDigest, utf8Bytes: Buffer.byteLength(userMessage.text),
      contextMessages: [], omittedEarlierMessageCount: 0 }, runBinding: null, failureCode: null, safeFailureMessage: null,
    requestedAt: when, updatedAt: when,
  };
  return { recordVersion: 1, conversationId: id, title: "Saved brief fixture", state: "ready", revision: 1,
    createdAt: when, updatedAt: when, currentTurnId: turnId, turns: [turn],
    auditEvents: [{ auditId: "d".repeat(24), eventType: "turn.output_received", actor: "system", turnId,
      previousState: "binding", resultingState: "ready", timestamp: when, summary: "Saved the fixture bulletin.", sourceRunId: null }],
    idempotencyRecords: [], pendingOperation: null, previousRecordDigest: null, recordDigest: digest(id) };
}

test("desktop and mobile can reopen an exact capture from read-only saved brief history", { timeout: 120_000 }, async t => {
  const origin = require("./trading-test-origin.cjs").tradingTestOrigin();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-brief-history-browser-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const date = "2026-03-30";
  const at = Date.parse(date + "T12:00:00Z");
  async function capture(when, title) {
    const now = Date.parse(when);
    return saveDailyBrief({ directory, now, scan: async () => ({
      scannedAt: new Date(now).toISOString(), quotes: [],
      headlines: [{ source: "Bank of England", url: "https://www.bankofengland.co.uk/news/fixture",
        title, publishedAt: new Date(now).toISOString() }],
      newsCoverage: [{ source: "Bank of England", status: "available" }, { source: "Federal Reserve Board", status: "missing" }],
      issues: [{ feed: "news", message: "Federal Reserve Board unavailable" }],
    }) });
  }
  const yesterday = await capture("2026-03-29T12:00:00Z", "Yesterday’s fixture bulletin");
  const early = await capture(date + "T07:01:00Z", "Morning fixture bulletin");
  const today = await capture(date + "T11:00:00Z", "Later fixture bulletin");
  const chat = existingConversation(today);
  const empty = path.join(directory, "empty");
  const endpoint = "/api/codexforge/trading-research/briefs";
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  for (const width of [1280, 390]) {
    const conversation = width === 390 ? chat.conversationId : null;
    const context = await browser.newContext({ viewport: { width, height: 850 }, serviceWorkers: "block",
      isMobile: width === 390, hasTouch: width === 390 });
    const forbidden = [];
    const opened = [];
    let loads = 0, response = "error";
    await context.route("**/*", route => {
      const req = route.request();
      const url = new URL(req.url());
      // Next dev can request a source map for a blocked request. Keep that diagnostic local to the test.
      if (url.origin === origin && url.pathname === "/__nextjs_original-stack-frames") return route.abort();
      if (url.origin !== origin || req.method() !== "GET" || /\/(?:scan|practice)\b/.test(url.pathname)) {
        if (req.method() !== "GET" || url.origin !== origin || url.pathname.endsWith("/scan")) forbidden.push(req.method() + " " + url.pathname);
        return route.abort();
      }
      if (url.pathname === endpoint) {
        loads++;
        if (response === "error") return route.fulfill({ status: 503, json: { error: "Saved brief storage is unavailable." } });
        return route.fulfill({ json: readDailyBriefHistory(response === "empty" ? empty : directory, at) });
      }
      if (url.pathname === "/api/codexforge/jarvis-chat/conversations/" + chat.conversationId) {
        return route.fulfill({ json: { ok: true, result: chat } });
      }
      if (url.pathname.startsWith(endpoint + "/")) {
        if (url.pathname.endsWith("/hypotheses")) return route.fulfill({ json: { items: [] } });
        const id = url.pathname.slice(endpoint.length + 1);
        opened.push(id);
        const brief = readDailyBriefById(id, directory);
        return route.fulfill({ status: brief ? 200 : 404, json: { brief } });
      }
      if (url.pathname === "/jarvis-trading" || url.pathname === "/favicon.ico" ||
          url.pathname.startsWith("/_next/") || url.pathname.startsWith("/__nextjs_font/")) return route.continue();
      return route.abort();
    });
    try {
      const page = await context.newPage();
      await page.goto(origin + "/jarvis-trading" + (conversation ? "?conversation=" + conversation : ""), { waitUntil: "domcontentloaded" });
      const drawer = page.locator("details").filter({ has: page.locator("summary", { hasText: /^Saved briefs$/ }) });
      const toggle = drawer.locator("summary");
      await toggle.waitFor();
      assert.equal(loads, 0);
      await toggle.click();
      await drawer.getByText(/Coverage for today and yesterday is unknown/).waitFor();
      response = "empty";
      await drawer.getByRole("button", { name: "Retry history" }).click();
      await drawer.getByText(/No saved captures/).waitFor();
      await drawer.getByText(/since the 08:00 scheduled time/).waitFor();
      response = "ok";
      await drawer.getByRole("button", { name: "Refresh history" }).click();
      const list = drawer.getByRole("list", { name: "Recent captures" });
      await list.waitFor();
      assert.equal(await list.getByRole("listitem").count(), 3);
      assert.match(await list.innerText(), /Coverage gaps · Federal Reserve Board/);
      const expected = width === 390 ? today : yesterday;
      const link = drawer.getByRole("link", { name: width === 390 ? "Open today’s latest brief" : "Open yesterday’s latest brief" });
      const expectedQuery = new URLSearchParams({ brief: expected.id });
      if (conversation) expectedQuery.set("conversation", conversation);
      assert.equal(await link.getAttribute("href"), "/jarvis-trading?" + expectedQuery + "#news-brief");
      assert.equal(await list.locator('a[href*="' + early.id + '"]').count(), 1);
      assert.equal(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
      await link.click();
      const detail = page.getByRole("region", { name: "Market news brief" });
      await detail.getByRole("link", { name: expected.headlines[0].title }).waitFor();
      assert.equal(new URL(page.url()).searchParams.get("brief"), expected.id);
      assert.equal(new URL(page.url()).searchParams.get("conversation"), conversation);
      if (conversation) await page.getByText(chat.turns[0].userMessage.text, { exact: true }).first().waitFor();
      if (conversation) {
        await detail.getByRole("link", { name: "29 March 2026" }).click();
        await detail.getByRole("link", { name: yesterday.headlines[0].title }).waitFor();
        assert.equal(new URL(page.url()).searchParams.get("brief"), yesterday.id);
        assert.equal(new URL(page.url()).searchParams.get("conversation"), conversation);
      }
      const back = page.getByRole("link", { name: "Back to trading workspace", exact: true });
      const openWorkspace = detail.getByRole("link", { name: "Open the trading workspace", exact: true });
      const workspace = "/jarvis-trading" + (conversation ? "?conversation=" + conversation : "");
      assert.equal(await back.getAttribute("href"), workspace);
      assert.equal(await openWorkspace.getAttribute("href"), workspace);
      await (conversation ? openWorkspace : back).click();
      await page.waitForURL(origin + workspace);
      await page.locator("summary", { hasText: /^Saved briefs$/ }).waitFor();
      assert.deepEqual([...new Set(opened)], conversation ? [today.id, yesterday.id] : [yesterday.id]);
      assert.deepEqual(forbidden, []);
      assert.equal(loads, 3);
    } finally {
      await context.close();
    }
  }
});
