/* eslint-disable @typescript-eslint/no-require-imports */
// Run with Playwright Core, Chrome and a local Next dev server. Only page assets
// come from Next. API handlers, RSS responses, chat records and SQLite live in a fixture.
const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const scheduledDay = "2026-02-02";
const isoDay = "2026-02-03";
const nextDay = "2026-02-04";
const bankLink = "https://www.bankofengland.co.uk/news/2026/february/inflation-report";
const fedLink = "https://www.federalreserve.gov/newsevents/pressreleases/monetary20260203a.htm";
const scheduledLink = "https://www.bankofengland.co.uk/news/2026/february/money-market-update";
const newLink = "https://www.bankofengland.co.uk/news/2026/february/new-publication";
const bankTitle = "Inflation expectations in the February survey";
const fedTitle = "Federal Reserve Board publishes February minutes";
const scheduledTitle = "Money market update for 2 February";
const longTitle = "Regional research " + "on lending conditions ".repeat(36);
const answerHref = /^\/jarvis-trading\?brief=([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})#news-brief$/;
const api = "/api/codexforge/";

function item(title, url, day, hour) {
  const date = new Date(day + "T" + hour + ":00:00Z").toUTCString();
  return `<item><title>${title}</title><link>${url}</link><pubDate>${date}</pubDate></item>`;
}

function fixtureFeeds(day, requests) {
  return async (endpoint) => {
    const url = new URL(endpoint);
    requests.push(url.hostname);
    switch (url.hostname) {
      case "www.bankofengland.co.uk": {
        const articles = day === scheduledDay ? item(scheduledTitle, scheduledLink, day, "08") :
          item(bankTitle, bankLink, isoDay, "10") + item("Superseded title", bankLink, isoDay, "09") +
          (day === nextDay ? item(longTitle, newLink, day, "11") : "");
        return new Response("<rss><channel>" + articles + "</channel></rss>");
      }
      case "www.federalreserve.gov":
        if (day === scheduledDay) return new Response("<rss><channel></channel></rss>");
        return day === nextDay ? new Response(null, { status: 503 }) :
          new Response("<rss><channel>" + item(fedTitle, fedLink, day, "10") + "</channel></rss>");
      case "eodhd.com":
        return Response.json([{ date: day, close: day === nextDay ? 210 : 200 }]);
      case "www.ecb.europa.eu":
        return new Response(`<Cube time='${day}'><Cube currency='GBP' rate='0.8'/><Cube currency='USD' rate='1.1'/></Cube>`);
      case "api.exchange.coinbase.com":
        return Response.json({ time: day + "T11:59:00Z", price: "50100" });
      default:
        throw new Error("Unexpected network request " + url.origin);
    }
  };
}

async function worker() {
  const { mock } = require("node:test");
  require("./codexforge-brain-runtime.cjs");
  const listener = require("node:net").createServer(socket => socket.end()).listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { NextRequest } = require("next/server");
  const market = require("@/lib/codexforge/trading-research/market-scan.server");
  const store = require("@/lib/codexforge/trading-research/daily-brief.server");
  const originalSave = store.saveDailyBrief;
  const feeds = [];
  let day = isoDay;
  let captures = 0, interruptAfterSave = false, lastBriefId;
  const blocked = [];
  const routedQuestions = [];
  mock.method(require("@/lib/codexforge/brain/learning/startup-context.server"), "publishJarvisTurnMemory", async () => {});
  mock.method(require("@/lib/codexforge/chatgpt/brain-chat-router.server"), "prepareBrainChatTurn", async ({ question }) => {
    routedQuestions.push(question);
    return { route: "memory", reason: "Deterministic unrelated question", answer: "Clouds form when air cools and water condenses.",
      guidance: "", teacherModel: null, inputTokens: null, outputTokens: null };
  });
  global.fetch = async (url) => {
    blocked.push(String(url));
    throw new Error("Unexpected external service call in saved brief test");
  };
  function fixtureScan() {
    return { now: Date.parse(day + "T12:00:00Z"), scan: (now) => market.readMarketScan(fixtureFeeds(day, feeds), now) };
  }
  mock.method(store, "saveDailyBrief", async (options) => {
    captures++;
    const brief = await originalSave({ ...options, ...fixtureScan() });
    lastBriefId = brief.id;
    if (interruptAfterSave) throw new Error("Fixture stopped after saving the brief");
    return brief;
  });
  const routes = [
    ["jarvis-chat/conversations", require("@/app/api/codexforge/jarvis-chat/conversations/route")],
    ["jarvis-chat/status", require("@/app/api/codexforge/jarvis-chat/status/route")],
    ["jarvis-chat/conversations/:id", require("@/app/api/codexforge/jarvis-chat/conversations/[conversationId]/route")],
    ["jarvis-chat/conversations/:id/actions", require("@/app/api/codexforge/jarvis-chat/conversations/[conversationId]/actions/route")],
    ["trading-research/briefs/:id", require("@/app/api/codexforge/trading-research/briefs/[briefId]/route")],
    ["trading-research/briefs/:id/hypotheses", require("@/app/api/codexforge/trading-research/briefs/[briefId]/hypotheses/route")],
  ];
  process.on("message", async ({ id, input }) => {
    try {
      let value;
      if (input.day) day = input.day;
      if (input.interruptAfterSave) interruptAfterSave = true;
      if (input.scheduled) {
        value = await store.saveScheduledDailyBrief(fixtureScan());
      } else if (input.url) {
        const url = new URL(input.url);
        const endpoint = url.pathname.slice(api.length);
        const storedId = endpoint.match(/(?:conversations|briefs)\/([a-f0-9-]+)(?:\/|$)/)?.[1];
        const pattern = storedId ? endpoint.replace(storedId, ":id") : endpoint;
        const handler = routes.find(([name]) => name === pattern)?.[1][input.method];
        assert.ok(handler, "Unexpected test endpoint " + endpoint);
        const request = new NextRequest(url, { method: input.method, headers: { ...input.headers, host: url.host }, body: input.body ?? undefined });
        const response = await handler(request, { params: Promise.resolve({ conversationId: storedId, briefId: storedId }) });
        value = { status: response.status, json: await response.json() };
      } else {
        value = { pid: process.pid, captures, feeds, blocked, routedQuestions, lastBriefId };
      }
      process.send({ id, value });
    } catch (error) { process.send({ id, error: error.stack }); }
  });
  process.send({ ready: true });
}

async function startWorker(directory) {
  const env = Object.fromEntries(["SystemRoot", "WINDIR", "PATH", "ComSpec", "SYSTEMDRIVE"].flatMap(name =>
    process.env[name] ? [[name, process.env[name]]] : []));
  const child = fork(__filename, ["--fixture"], {
    cwd: directory, env: { ...env, HOME: directory, USERPROFILE: directory, TEMP: directory, TMP: directory,
      APPDATA: directory, LOCALAPPDATA: directory, CODEXFORGE_NEWS_BRIEF_DIR: path.join(directory, "briefs") },
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const [ready] = await Promise.race([
    once(child, "message"),
    once(child, "exit").then(([code]) => { throw new Error("News brief fixture exited before startup: " + code); }),
  ]);
  assert.ok(ready.ready);
  const callbacks = new Map();
  let sequence = 0;
  child.on("message", ({ id, error, value }) => {
    const callback = callbacks.get(id);
    if (callback) {
      callbacks.delete(id);
      if (error) callback.reject(new Error(error));
      else callback.resolve(value);
    }
  });
  return {
    request(input = {}) {
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        callbacks.set(id, { resolve, reject });
        child.send({ id, input });
      });
    },
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const ended = once(child, "exit");
      child.disconnect();
      child.kill();
      await ended;
    },
  };
}

if (process.argv.includes("--fixture")) {
  worker().catch(error => { console.error(error); process.exit(1); });
} else test("ordinary Jarvis Send persists and reopens the same sourced market brief", { timeout: 180_000 }, async t => {
  const { chromium } = require("playwright-core");
  const origin = require("./trading-test-origin.cjs").tradingTestOrigin();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "jarvis-news-brief-test-"));
  let server, browser;
  t.after(async () => {
    try {
      await browser?.close();
      await server?.stop();
    } finally {
      assert.equal(path.dirname(directory), os.tmpdir());
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
  const binary = path.join("build", "Release", "codexforge_creator_filesystem.node");
  await fs.mkdir(path.join(directory, path.dirname(binary)), { recursive: true });
  await fs.copyFile(path.join(__dirname, "..", binary), path.join(directory, binary));
  server = await startWorker(directory);
  const scheduled = await server.request({ day: scheduledDay, scheduled: true });
  assert.equal(scheduled.date, scheduledDay);
  const scheduledHref = `/jarvis-trading?brief=${scheduled.id}#news-brief`;
  assert.match(scheduledHref, answerHref);
  const unattended = await server.request();
  assert.equal(unattended.captures, 0, "the scheduled brief did not use chat");
  assert.equal(unattended.feeds.length, 5);
  assert.deepEqual(unattended.blocked, []);
  await server.stop();
  server = await startWorker(directory);
  assert.notEqual((await server.request()).pid, unattended.pid);
  browser = await chromium.launch({ channel: "chrome" });

  const unexpected = [], writes = [], reads = [];
  let routingEnabled = true;
  async function openBrowser(width) {
    const mobileDevice = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 850 }, isMobile: mobileDevice,
      hasTouch: mobileDevice, serviceWorkers: "block" });
    await context.route("**/*", async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === origin && req.method() === "GET" &&
        (["/jarvis", "/jarvis-trading", "/favicon.ico"].includes(url.pathname) || url.pathname.startsWith("/_next/") ||
          url.pathname.startsWith("/__nextjs_font/"))) return route.continue();
      if (url.origin === origin && url.pathname.startsWith(api)) {
        const endpoint = url.pathname.slice(api.length);
        if (req.method() === "GET") {
          if (endpoint === "brain/learning") return route.fulfill({ json: { ok: true, result: [], developmentChatStatus: "unconfigured" } });
          if (endpoint === "chatgpt/brain-policy") return route.fulfill({ json: { ok: true, policy: {
            profileId: null, available: false, enabled: false, dailyLimit: 5, dayUtc: isoDay,
            usedToday: 0, remainingToday: 0, latestAttempt: null,
          } }, status: routingEnabled ? 200 : 503 });
          if (endpoint.includes("creator-handoffs")) return route.fulfill({ json: { ok: true, result: [] } });
        }
        if (endpoint.startsWith("jarvis-chat/") || /^trading-research\/briefs\/[a-f0-9-]+(?:\/hypotheses)?$/.test(endpoint)) {
          const response = await server.request({ method: req.method(), url: req.url(), headers: await req.allHeaders(), body: req.postData() });
          if (req.method() === "POST") writes.push({ input: req.postDataJSON(), ...response });
          else reads.push(endpoint);
          return route.fulfill(response);
        }
      }
      unexpected.push(req.method() + " " + url.pathname);
      return route.abort();
    });
    return context;
  }

  async function send(page, message) {
    await page.getByLabel("Message Jarvis", { exact: true }).fill(message);
    const count = writes.length;
    const button = page.getByRole("button", { name: routingEnabled ? "Send" : "Send for review", exact: true });
    await Promise.all([
      page.waitForResponse(r => r.request().method() === "POST" && r.url().includes("/jarvis-chat/conversations")),
      button.click(),
    ]);
    const write = writes[count];
    assert.ok(write && write.status < 300, JSON.stringify(write));
    assert.equal(write.input.message, message);
    assert.equal(write.input.brainMode, routingEnabled ? "on" : undefined);
    return write.json.result.conversation;
  }

  async function openFromChat(page, conversation, unavailable = false) {
    const turn = conversation.turns.at(-1);
    const href = `/jarvis-trading?brief=${turn.newsBriefId}#news-brief`;
    assert.match(href, answerHref);
    const link = page.locator(`a[href="${href}"]`).first();
    await link.waitFor();
    if (unavailable) {
      const message = page.getByText(/Federal Reserve Board[^\n]*(?:missing|unavailable)|(?:missing|unavailable)[^\n]*Federal Reserve Board/i);
      await message.first().waitFor();
      assert.match(turn.assistantMessage.text, /Federal Reserve Board[^\n]*(?:missing|unavailable)|(?:missing|unavailable)[^\n]*Federal Reserve Board/i);
    }
    await link.click();
    await page.waitForURL(origin + href);
    return href;
  }
  async function checkOriginals(page, partial) {
    const brief = page.getByRole("region", { name: "Market news brief" });
    const links = brief.getByRole("list").getByRole("link");
    await brief.getByRole("link", { name: bankTitle, exact: true }).waitFor();
    const bank = brief.locator(`a[href="${bankLink}"]`);
    assert.equal(await bank.count(), 1);
    assert.equal(await bank.textContent(), bankTitle);
    assert.ok(await bank.isVisible() && await bank.isEnabled());
    await bank.click({ trial: true });
    assert.equal(await bank.locator("..").locator("time").getAttribute("datetime"), isoDay + "T10:00:00.000Z");
    if (partial) {
      await brief.getByText(/Title shortened/).waitFor();
      const long = brief.locator(`a[href="${newLink}"]`);
      assert.equal(await long.textContent(), longTitle.slice(0, 511) + "…");
      await long.click({ trial: true });
      assert.equal(await brief.locator(`a[href="${fedLink}"]`).count(), 0);
      assert.match(await brief.innerText(), /Federal Reserve Board.+unavailable/);
    } else {
      assert.equal(await brief.getByRole("link", { name: fedTitle, exact: true }).getAttribute("href"), fedLink);
    }
    const node = await brief.boundingBox();
    assert.ok(node && node.width <= page.viewportSize().width && node.x >= 0);
    const layout = await brief.evaluate(element => ({ brief: element.scrollWidth, briefBox: element.clientWidth,
      document: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth }));
    assert.ok(layout.brief <= layout.briefBox + 1 && layout.document <= layout.viewport + 1, JSON.stringify(layout));
    assert.ok(await links.count() >= 2);
  }

  async function checkBriefDraft(page, editorLabel, briefHref, originalUrl, partial) {
    const writesBefore = writes.length;
    const draft = page.getByRole("textbox", { name: editorLabel, exact: true });
    const add = page.getByRole("button", { name: "Add brief to chat draft", exact: true });
    const question = "Which observations support my research question?";
    await draft.fill(question);
    await add.click();
    const text = await draft.inputValue();
    assert.ok(text.startsWith(question + "\n\nSaved brief for "));
    assert.ok(text.includes(briefHref) && text.includes(originalUrl));
    assert.match(text, /VTI: [\d.]+ USD per share at \d{4}-\d{2}-\d{2}/);
    if (partial) assert.match(text, /Missing or incomplete at capture:.*Federal Reserve Board/);
    await add.click();
    assert.equal(await draft.inputValue(), text, "adding the same evidence twice is idempotent");
    const annotated = text + "\nPlease explain that last observation.";
    await draft.fill(annotated);
    await add.click();
    assert.equal(await draft.inputValue(), annotated, "notes added after the evidence also survive a second click");
    const full = "x".repeat(1700);
    await draft.fill(full);
    await add.click();
    await page.getByText(/too much text to add this evidence/i).waitFor();
    assert.equal(await draft.inputValue(), full, "a draft over budget is preserved");
    await draft.fill("");
    await add.click();
    assert.match(await draft.inputValue(), /^What changed in this saved brief/);
    assert.equal(writes.length, writesBefore, "adding evidence prepares an editable draft without sending");
    await draft.fill("");
  }

  const desktop = await openBrowser(1280);
  const page = await desktop.newPage();
  await page.goto(origin + "/jarvis", { waitUntil: "domcontentloaded" });
  const first = await send(page, "whats changed since yesterday");
  const firstHref = await openFromChat(page, first);
  await checkOriginals(page, false);
  const thesis = "After this fixture release a positive training-sized move will beat buying and holding.";
  const [loadedResearch] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith("/hypotheses") && r.request().method() === "GET"),
    page.getByRole("button", { name: "Research this brief" }).click(),
  ]);
  assert.deepEqual(await loadedResearch.json(), { items: [] });
  const lab = page.getByRole("region", { name: "Brief research" });
  await lab.getByRole("heading", { name: "Draft hypothesis" }).waitFor();
  await lab.getByLabel("Hypothesis", { exact: true }).fill(thesis);
  await lab.getByLabel("Brief source", { exact: true }).selectOption(fedLink);
  await lab.getByLabel("Replay rule", { exact: true }).selectOption("momentum");
  assert.equal(await lab.getByRole("heading", { name: "Held-out replay" }).count(), 0);
  await lab.getByRole("button", { name: "Save hypothesis", exact: true }).click();
  const runButton = lab.getByRole("button", { name: "Run held-out replay", exact: true });
  await runButton.waitFor();
  const frozen = writes.at(-1).json.item;
  assert.equal(frozen.result, null);
  assert.equal(frozen.thesis, thesis);
  assert.equal(frozen.sourceUrl, fedLink);
  assert.equal(frozen.methodVersion, "adjacent-close-v1");
  assert.equal(frozen.fixtureVersion, "fictional-gbp-closes-v1");
  await runButton.click();
  await lab.getByRole("heading", { name: "Held-out replay", exact: true }).waitFor();
  const run = writes.at(-1).json.item;
  assert.equal(run.id, frozen.id);
  assert.equal(run.result.methodVersion, frozen.methodVersion);
  assert.equal(run.result.fixtureVersion, frozen.fixtureVersion);
  assert.equal(run.briefId, first.turns[0].newsBriefId);
  assert.ok(run.result.training.end <= isoDay && run.result.evaluation.start > isoDay);
  const money = pence => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(pence / 100);
  const checkResult = async region => {
    const content = await region.innerText();
    for (const leg of [run.result.strategy, run.result.baseline]) {
      assert.ok(content.includes(money(leg.endingPence)), "Shows the reconciled ending value");
      assert.ok(content.includes(money(leg.feesPence)), "Shows the fees charged");
    }
    for (const label of [/buy.and.hold/i, /missing/i, /stale/i, /fictional|synthetic/i]) assert.match(content, label);
  };
  await checkResult(lab);
  const reportHref = await lab.getByRole("link", { name: "Link to this version" }).getAttribute("href");
  assert.equal(reportHref, `/jarvis-trading?brief=${run.briefId}#research-${run.id}`);
  await page.reload({ waitUntil: "domcontentloaded" });
  await checkOriginals(page, false);
  await checkBriefDraft(page, "What trading idea would you like to test?", firstHref, bankLink, false);
  const existingChat = new URL(firstHref, origin);
  existingChat.searchParams.set("conversation", first.conversationId);
  await page.goto(existingChat.href, { waitUntil: "domcontentloaded" });
  await checkBriefDraft(page, "Ask a follow-up", firstHref, bankLink, false);
  await page.getByRole("button", { name: "Research this brief" }).click();
  await lab.getByRole("button", { name: thesis, exact: true }).click();
  const contextLink = lab.getByRole("link", { name: "Link to this version" });
  const contextual = new URL(await contextLink.getAttribute("href"), origin);
  assert.equal(contextual.searchParams.get("conversation"), first.conversationId);
  assert.equal(contextual.searchParams.get("brief"), run.briefId);
  assert.equal(contextual.hash, "#research-" + run.id);
  await contextLink.click();
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByLabel("Ask a follow-up", { exact: true }).waitFor();
  await lab.getByRole("heading", { name: "Held-out replay" }).waitFor();
  await checkResult(lab);
  await page.goto(origin + firstHref, { waitUntil: "domcontentloaded" });
  const previousLink = page.getByRole("region", { name: "Market news brief" }).getByRole("link", { name: "2 February 2026", exact: true });
  assert.equal(await previousLink.getAttribute("href"), scheduledHref);
  await previousLink.click();
  await page.waitForURL(origin + scheduledHref);
  const archived = page.getByRole("region", { name: "Market news brief" });
  await archived.getByRole("heading", { name: /2 February 2026/ }).waitFor();
  const original = archived.getByRole("link", { name: scheduledTitle, exact: true });
  assert.equal(await original.getAttribute("href"), scheduledLink);
  await original.click({ trial: true });
  assert.equal(await original.locator("..").locator("time").getAttribute("datetime"), scheduledDay + "T08:00:00.000Z");
  assert.ok(reads.includes("trading-research/briefs/" + scheduled.id));
  await desktop.close();

  const old = await server.request();
  assert.equal(old.captures, 1);
  assert.equal(old.feeds.length, 5);
  assert.deepEqual(old.blocked, []);
  await server.stop();
  server = await startWorker(directory);
  const fresh = await server.request({ day: nextDay });
  assert.notEqual(old.pid, fresh.pid);
  const mobile = await openBrowser(390);
  const phone = await mobile.newPage();
  await phone.goto(origin + firstHref, { waitUntil: "domcontentloaded" });
  await checkOriginals(phone, false);
  const beforeReopen = writes.length;
  await phone.getByRole("button", { name: "Research this brief" }).click();
  const mobileLab = phone.getByRole("region", { name: "Brief research" });
  await mobileLab.getByRole("button", { name: thesis, exact: false }).click();
  await mobileLab.getByRole("heading", { name: "Held-out replay" }).waitFor();
  assert.equal(writes.length, beforeReopen, "Reopening the result does not execute the rule again");
  await checkResult(mobileLab);
  await mobileLab.getByText("Fixture prices and method", { exact: true }).click();
  assert.equal(await mobileLab.getByRole("table").getByRole("row").count(), run.result.observations.length + 1);
  assert.ok(await mobileLab.locator(`a[href="${fedLink}"]`).first().isVisible());
  assert.ok(await mobileLab.evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
    document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), "Mobile research fits the viewport");
  await mobileLab.getByRole("button", { name: "Edit as new version" }).click();
  await mobileLab.getByLabel("Hypothesis", { exact: true }).fill("Revised fixture thesis after seeing the first replay.");
  await mobileLab.getByLabel("Replay rule", { exact: true }).selectOption("pullback");
  await mobileLab.getByRole("button", { name: "Save hypothesis", exact: true }).click();
  await mobileLab.getByRole("button", { name: "Run held-out replay", exact: true }).waitFor();
  const edited = writes.at(-1).json.item;
  assert.notEqual(edited.id, frozen.id);
  assert.equal(edited.parentId, frozen.id);
  assert.equal(edited.result, null);
  await mobileLab.getByRole("button", { name: thesis, exact: false }).click();
  await mobileLab.getByRole("heading", { name: "Held-out replay" }).waitFor();
  await checkResult(mobileLab);
  await phone.goto(origin + reportHref);
  await phone.reload({ waitUntil: "domcontentloaded" });
  await mobileLab.getByRole("heading", { name: "Held-out replay" }).waitFor();
  await checkResult(mobileLab);
  assert.equal((await server.request()).captures, 0, "reopening reads saved evidence");
  await phone.goto(origin + "/jarvis?conversation=" + first.conversationId, { waitUntil: "domcontentloaded" });
  await phone.locator(`a[href="${firstHref}"]`).first().waitFor();
  const followup = await send(phone, "what’s changed since yesterday?");
  assert.equal(followup.conversationId, first.conversationId);
  assert.equal(followup.turns.at(-2).newsBriefId, first.turns[0].newsBriefId);
  const nextHref = await openFromChat(phone, followup, true);
  assert.notEqual(nextHref, firstHref);
  await checkOriginals(phone, true);
  await checkBriefDraft(phone, "What trading idea would you like to test?", nextHref, newLink, true);
  await phone.setViewportSize({ width: 320, height: 850 });
  await phone.getByRole("button", { name: "Research this brief" }).click();
  await mobileLab.getByLabel("Brief source", { exact: true }).selectOption(newLink);
  await mobileLab.locator(`a[href="${newLink}"]`).waitFor();
  assert.ok(await mobileLab.evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
    document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), "A long source title fits a 320px research editor");
  await phone.setViewportSize({ width: 390, height: 850 });
  await phone.reload({ waitUntil: "domcontentloaded" });
  await checkOriginals(phone, true);
  await phone.goto(origin + "/jarvis", { waitUntil: "domcontentloaded" });
  await phone.getByRole("button", { name: "New chat", exact: true }).first().click();
  const unrelated = await send(phone, "Explain how clouds form.");
  assert.equal(unrelated.turns[0].newsBriefId ?? null, null);
  assert.match(unrelated.turns[0].assistantMessage.text, /Clouds form/);
  const counters = await server.request();
  assert.equal(counters.captures, 1);
  assert.equal(counters.feeds.length, 5);
  assert.deepEqual(counters.blocked, []);
  assert.deepEqual(counters.routedQuestions, ["Explain how clouds form."]);
  assert.deepEqual(unexpected, []);
  assert.ok(reads.includes("trading-research/briefs/" + first.turns[0].newsBriefId));
  routingEnabled = false;
  await phone.reload({ waitUntil: "domcontentloaded" });
  await phone.getByRole("button", { name: "New chat", exact: true }).first().click();
  const reviewMode = await send(phone, "What's changed since yesterday?");
  await openFromChat(phone, reviewMode, true);
  await checkOriginals(phone, true);
  const afterReview = await server.request();
  assert.equal(afterReview.captures, 2);
  assert.deepEqual(afterReview.routedQuestions, counters.routedQuestions);
  assert.deepEqual(afterReview.blocked, []);
  assert.deepEqual(unexpected, []);
  await mobile.close();
});

if (!process.argv.includes("--fixture")) test("restart after capture recovers the pending turn without a second brief or model call", async t => {
  const origin = require("./trading-test-origin.cjs").tradingTestOrigin();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "jarvis-brief-recovery-"));
  const binary = path.join("build", "Release", "codexforge_creator_filesystem.node");
  let server;
  t.after(async () => { try { await server?.stop(); } finally { await fs.rm(directory, { recursive: true, force: true }); } });
  await fs.mkdir(path.join(directory, path.dirname(binary)), { recursive: true });
  await fs.copyFile(path.join(__dirname, "..", binary), path.join(directory, binary));
  server = await startWorker(directory);
  const url = origin + api + "jarvis-chat/conversations";
  const headers = { origin, "content-type": "application/json", "idempotency-key": "jarvis-chat-ui-" + require("node:crypto").randomUUID() };
  const request = { url, headers, method: "POST", body: JSON.stringify({ message: "What changed since yesterday?", brainMode: "on" }) };
  await server.request({ interruptAfterSave: true });
  assert.equal((await server.request(request)).status, 503);
  const { lastBriefId } = await server.request();
  assert.ok(lastBriefId);
  await server.stop();
  server = await startWorker(directory);
  const retry = await server.request(request);
  assert.ok(retry.status < 300, JSON.stringify(retry));
  const conversation = retry.json.result.conversation;
  const turn = conversation.turns.at(-1);
  assert.equal(turn.newsBriefId, lastBriefId);
  assert.equal(turn.state, "succeeded");
  assert.equal(turn.runBinding, null);
  assert.deepEqual((await server.request()).feeds, []);
  await server.stop();
  server = await startWorker(directory);
  const reopened = await server.request({ url: url + "/" + conversation.conversationId, method: "GET", headers });
  assert.equal(reopened.json.result.turns.at(-1).newsBriefId, lastBriefId);
  const localOnly = await server.request({ ...request, headers: { ...headers, "idempotency-key": "jarvis-chat-ui-" + require("node:crypto").randomUUID() }, body: JSON.stringify({ message: "What changed since yesterday?", brainMode: "local-only" }) });
  assert.ok(localOnly.status < 300, JSON.stringify(localOnly));
  assert.equal(localOnly.json.result.conversation.turns.at(-1).newsBriefId, undefined);
  assert.equal((await server.request()).captures, 0);
});
