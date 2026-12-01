const assert = require("node:assert/strict");
const { test } = require("node:test");
const { chromium } = require("playwright-core");
const { fixtures, routingTurn, routingReply, updateRoutingConversation, until, evaluatePage, pressKey } = require("./smoke-codexforge-shared-readability.cjs");
const { tradingTestOrigin } = require("./trading-test-origin.cjs");
const tradingRoute = "/jarvis-trading";
const tradingSimulatorRoute = `${tradingRoute}/simulator`;
const tradingLandingBrief = {
  id: "00000000-0000-4000-8000-000000000003", date: "2026-11-30", capturedAt: "2026-11-30T08:00:00.000Z",
  previousDate: "2026-11-29", previousBriefId: null, baselineStatus: "first",
  quotes: [], headlines: [], coverage: [], issues: [],
};

async function probeTradingLanding(page, origin, conversationId) {
  const evaluate = (expression) => evaluatePage(page, expression);
  const actions = 'document.querySelector("[data-codexforge-normal-product-actions]")';
  const paths = [
    ["Open Trader Builder chat", "#trader-builder"],
    ["Markets and news", "#market-scan-title"],
    ["Open offline simulator", "/simulator"],
    ["Trading 212 practice", "#practice-title"],
    ["Live account setup", "#live-account"],
  ];
  const expectedLinks = paths.map(([label, suffix]) => [label, tradingRoute + suffix]);
  const tradingReady = `Boolean(document.getElementById("market-scan-title")) &&
    document.body.innerText.includes("Live credentials needed")`;
  const linkFor = (name) => `[...${actions}.querySelectorAll("a")].find(link => link.textContent.trim() === ${JSON.stringify(name)})`;
  const awaitPage = (label, expression) => until(label, () => evaluate(expression).catch(() => false), 90000);
  const activate = async (name, mobile) => {
    const link = linkFor(name);
    if (!mobile) {
      assert.equal(await evaluate(`(() => {
        const link = ${link};
        link.focus();
        return document.activeElement === link;
      })()`), true, `${name} takes keyboard focus`);
      await pressKey(page, "Enter", 13);
      return;
    }
    const point = await evaluate(`(async () => {
      const link = ${link};
      link.scrollIntoView({ block: "center", behavior: "instant" });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const box = link.getBoundingClientRect();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      return { x, y, reachable: link.contains(document.elementFromPoint(x, y)) };
    })()`);
    assert.ok(point.reachable, `${name} has a reachable touch target`);
    await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: point.x, y: point.y }] });
    await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  for (const [width, height] of [[1280, 800], [390, 844], [320, 844]]) {
    const mobile = width < 600;
    await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: mobile });
    await page.send("Page.navigate", { url: `${origin}${tradingRoute}?landing-width=${width}` });
    await awaitPage(`${width}px Trader Builder navigation`, `
      location.search === "?landing-width=${width}" && Boolean(${actions}) && ${tradingReady}`);
    await evaluate("document.fonts.ready.then(() => true)");
    const metrics = await evaluate(`(() => {
      const links = [...${actions}.querySelectorAll("a")].map((link) => {
        const rect = link.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(link);
        const fitsWidth = rect.left >= 0 && rect.right <= innerWidth;
        return { label: link.textContent.trim(), href: link.getAttribute("href"), width: rect.width,
          top: Math.round(rect.top), fontSize: getComputedStyle(link).fontSize, textLines: text.getClientRects().length,
          height: rect.height, fitsWidth, inViewport: fitsWidth && rect.top >= 0 && rect.bottom <= innerHeight };
      });
      return { viewport: innerWidth, clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth, visibleActions: links.filter(link => link.inViewport).length, links };
    })()`);
    console.log(JSON.stringify({ phase: "trading checked", width, ...metrics }));

    assert.equal(metrics.viewport, width);
    assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, `${width}px landing fits horizontally`);
    assert.deepEqual(metrics.links.map(({ label, href }) => [label, href]), expectedLinks, `${width}px hero destinations`);
    if (width === 1280) {
      assert.equal(new Set(metrics.links.map(({ top }) => top)).size, 1, "All five desktop shortcuts share one row");
      assert.equal(metrics.visibleActions, expectedLinks.length, "The complete shortcut row is visible on desktop");
      for (const { label, fontSize, textLines } of metrics.links) {
        assert.equal(fontSize, "16px", `${label} keeps the original desktop text size`);
        assert.equal(textLines, 1, `${label} fits on one line`);
      }
    }
    for (const { label, width: targetWidth, height: targetHeight, fitsWidth } of metrics.links) {
      assert.ok(fitsWidth && targetWidth >= 44 && targetHeight >= 44, `${width}px ${label} has a 44px target that fits`);
    }
    if (width === 320) { console.log("Trading landing passed at 320 x 844 (layout and touch targets)."); continue; }

    for (const [name, hash] of paths.filter(([, suffix]) => suffix.startsWith("#"))) {
      await activate(name, mobile);
      await awaitPage(`${width}px ${name} reaches and focuses the destination`, `(() => {
        const target = document.getElementById(${JSON.stringify(hash.slice(1))});
        const active = document.activeElement;
        if (!target || location.hash !== ${JSON.stringify(hash)} ||
          (active !== target && !target.contains(active) && active.getAttribute("aria-labelledby") !== target.id)) return false;
        const heading = target.matches("h1,h2,h3") ? target : target.querySelector("h2,h3");
        const bounds = heading?.getBoundingClientRect();
        return bounds && bounds.top >= -1 && bounds.bottom <= innerHeight + 1;
      })()`);
    }
    await activate("Open offline simulator", mobile);
    await awaitPage(`${width}px offline simulator with an empty virtual ledger`, `
      location.pathname === ${JSON.stringify(tradingSimulatorRoute)} &&
      document.querySelector("h1")?.textContent === "Offline trading simulator" &&
      document.querySelector('[aria-label="Virtual account"]')?.innerText.includes("£100.00")`);

    const briefUrl = `${tradingRoute}?brief=${tradingLandingBrief.id}#news-brief`;
    await page.send("Page.navigate", { url: origin + briefUrl });
    await awaitPage(`${width}px synthetic saved brief`, `
      location.search.includes(${JSON.stringify(tradingLandingBrief.id)}) &&
      document.getElementById("news-brief")?.innerText.includes("First saved brief.")`);
    const absentTargets = paths.slice(1).filter(([, suffix]) => suffix.startsWith("#")).map(([, suffix]) => suffix);
    assert.deepEqual(await evaluate(`[...${actions}.querySelectorAll("a")]
      .map(link => link.hash).filter(hash => ${JSON.stringify(absentTargets)}.includes(hash))`), [],
    "the brief does not link to hidden market, practice, or live sections");
    assert.equal(await evaluate(`(${linkFor("Back to trading workspace")})?.getAttribute("href")`), tradingRoute);
    await activate("Back to trading workspace", mobile);
    await awaitPage(`${width}px back to the full workspace`, `
      location.pathname === ${JSON.stringify(tradingRoute)} && !location.search && !location.hash && ${tradingReady}`);
    if (!mobile) {
      const query = `?conversation=${conversationId}`;
      const editor = 'document.querySelector("#trader-builder textarea:not(:disabled)")';
      const draft = "A disposable research follow-up";
      await page.send("Page.navigate", { url: origin + tradingRoute + query });
      await awaitPage("a saved trading conversation with a draft box", `location.search === ${JSON.stringify(query)} &&
        Boolean(${editor}) && ${tradingReady}`);
      await evaluate(`${editor}.focus()`);
      await page.send("Input.insertText", { text: draft });
      assert.equal(await evaluate(`${editor}.value`), draft);
      for (const [name, hash] of paths.slice(-2)) {
        await activate(name, false);
        await awaitPage(`${name} keeps the saved conversation and unsent draft`, `
          location.search === ${JSON.stringify(query)} && location.hash === ${JSON.stringify(hash)} &&
          (${editor})?.value === ${JSON.stringify(draft)}`);
      }
    }
    console.log(`Trading landing passed at ${width} × ${height} using ${mobile ? "touch" : "keyboard"}.`);
  }
}


test("Trader Builder keyboard and touch navigation at three viewport sizes", { timeout: 180_000 }, async () => {
  const origin = tradingTestOrigin();
  const id = "0000000000000000000003cb";
  const input = { message: "Summarize the disposable trading evidence.", route: "local", reply: "This is synthetic research evidence." };
  const turn = routingTurn(input, 74, 1);
  delete turn.brainRouting;
  const conversation = updateRoutingConversation(null, id, "Trading navigation fixture", { ...turn, state: "succeeded", assistantMessage: routingReply(input) }, "turn.output_received");
  const api = "/api/codexforge";
  const responses = new Map([...fixtures,
    [api + "/jarvis-chat/conversations/" + id, { ok: true, result: conversation }],
    [api + "/jarvis-chat/conversations/" + id + "/creator-handoffs", { ok: true, handoffs: [] }],
    [api + "/trading-research/live-account", { status: "unconfigured" }],
    [api + "/trading-research/briefs/" + tradingLandingBrief.id, { brief: tradingLandingBrief }],
    [api + "/trading-research/briefs/" + tradingLandingBrief.id + "/hypotheses", { items: [] }],
  ]);
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const context = await browser.newContext({ serviceWorkers: "block", reducedMotion: "reduce" });
    const unexpected = [];
    await context.route("**/*", route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin || req.method() !== "GET") { unexpected.push(req.method() + " " + url.pathname); return route.abort(); }
      if (url.pathname.startsWith("/api/")) return responses.has(url.pathname) ? route.fulfill({ json: responses.get(url.pathname) }) : route.fulfill({ status: 404, json: {} });
      return route.continue();
    });
    const page = await context.newPage();
    const session = await context.newCDPSession(page);
    await probeTradingLanding(session, origin, id);
    assert.deepEqual(unexpected, []);
  } finally { await browser.close(); }
});
