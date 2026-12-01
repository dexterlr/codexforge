/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createServer } = require("node:net");
const { once } = require("node:events");
require("../../../../scripts/codexforge-brain-runtime.cjs");
const { readDailyBriefHistory, saveDailyBrief, saveScheduledDailyBrief } = require("./daily-brief.server.ts");
const { GET } = require("../../../app/api/codexforge/trading-research/briefs/route.ts");

function tempDirectory(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-brief-history-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function save(directory, time, scheduled = false) {
  const now = Date.parse(time);
  const scan = async () => ({
    scannedAt: new Date(now).toISOString(), headlines: [], quotes: [],
    issues: [{ feed: "news", message: "Some news unavailable" }, { feed: "stocks", message: "Stocks unavailable" }],
    newsCoverage: [{ source: "Bank of England", status: "available" }, { source: "Federal Reserve Board", status: "missing" }],
  });
  return (scheduled ? saveScheduledDailyBrief : saveDailyBrief)({ directory, now, scan });
}

test("absent storage remains untouched; the due time follows London's spring and autumn changes", t => {
  const root = tempDirectory(t);
  const directory = path.join(root, "unused");
  for (const [before, due, yesterday] of [
    ["2026-03-29T06:59:59Z", "2026-03-29T07:00:00Z", "2026-03-28"],
    ["2026-10-25T07:59:59Z", "2026-10-25T08:00:00Z", "2026-10-24"],
  ]) {
    const prior = readDailyBriefHistory(directory, Date.parse(before));
    assert.equal(prior.beforeScheduledTime, true);
    assert.equal(prior.yesterday, yesterday);
    const current = readDailyBriefHistory(directory, Date.parse(due));
    assert.equal(current.beforeScheduledTime, false);
    assert.deepEqual(current.recent, []);
    assert.equal(current.latestToday, null);
    assert.equal(current.latestYesterday, null);
  }
  assert.deepEqual(fs.readdirSync(root), []);
});

test("history orders actual captures, preserves same-day revisions and finds yesterday outside its bounded list", async t => {
  const directory = tempDirectory(t);
  const latest = await save(directory, "2026-03-30T12:00:00Z");
  const scheduled = await save(directory, "2026-03-30T09:00:00Z", true);
  const yesterday = await save(directory, "2026-03-29T22:59:59Z");
  await save(directory, "2026-03-29T00:02:00Z");
  const midnight = await save(directory, "2026-03-29T23:00:00Z");
  for (const hour of [10, 11, 5, 6, 3]) await save(directory, `2026-03-30T${String(hour).padStart(2, "0")}:00:00Z`);
  await save(directory, "2026-03-31T13:00:00Z");
  const history = readDailyBriefHistory(directory, Date.parse("2026-03-30T12:30:00Z"));
  assert.equal(history.recent.length, 6);
  assert.equal(history.today, "2026-03-30");
  assert.equal(history.latestToday.id, latest.id);
  assert.equal(history.latestYesterday.id, yesterday.id);
  assert.equal(history.recent[0].id, latest.id);
  assert.equal(history.recent.some(item => item.id === yesterday.id), false);
  assert.equal(history.recent.find(item => item.id === scheduled.id).scheduled, true);
  assert.equal(history.latestToday.scheduled, false);
  assert.deepEqual(history.latestToday.missingSources, ["Federal Reserve Board", "Stocks"]);
  assert.equal(history.latestToday.hasCoverage, true);
  assert.deepEqual(history.recent.map(item => item.capturedAt), history.recent.map(item => item.capturedAt).sort().reverse());
  const first = readDailyBriefHistory(directory, Date.parse("2026-03-29T23:00:00Z"));
  assert.equal(first.latestToday.id, midnight.id);
  assert.equal(first.latestYesterday.id, yesterday.id);
});

test("a saved capture with all sources unavailable is distinct from a missing date", async t => {
  const directory = tempDirectory(t);
  const now = Date.parse("2026-10-25T10:00:00Z");
  await saveDailyBrief({ directory, now, scan: async () => ({
    scannedAt: new Date(now).toISOString(), quotes: [], headlines: [], issues: [],
  }) });
  const history = readDailyBriefHistory(directory, Date.parse("2026-10-26T07:50:00Z"));
  assert.equal(history.latestToday, null);
  assert.equal(history.latestYesterday.hasCoverage, false);
  assert.equal(history.recent[0].date, "2026-10-25");
});

test("read-only loopback list distinguishes empty storage, storage failure and host rejection without external fetches", async t => {
  const root = tempDirectory(t);
  const original = process.env.CODEXFORGE_NEWS_BRIEF_DIR;
  process.env.CODEXFORGE_NEWS_BRIEF_DIR = root;
  t.after(() => {
    if (original === undefined) delete process.env.CODEXFORGE_NEWS_BRIEF_DIR;
    else process.env.CODEXFORGE_NEWS_BRIEF_DIR = original;
  });
  const fetch = t.mock.method(global, "fetch", () => { throw new Error("unexpected network access"); });
  const listener = createServer(socket => socket.end()).listen(0, "127.0.0.1");
  await once(listener, "listening");
  t.after(() => new Promise(resolve => listener.close(resolve)));
  const host = "127.0.0.1:" + listener.address().port;
  const url = "http://" + host + "/api/codexforge/trading-research/briefs";
  const request = () => new Request(url, { headers: { host } });
  const empty = await GET(request());
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get("cache-control"), "no-store");
  assert.deepEqual((await empty.json()).recent, []);
  assert.deepEqual(fs.readdirSync(root), []);
  fs.writeFileSync(path.join(root, "briefs.sqlite"), "damaged storage");
  const unavailable = await GET(request());
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { error: "Saved brief storage is unavailable." });
  assert.equal(fs.readFileSync(path.join(root, "briefs.sqlite"), "utf8"), "damaged storage");
  const forbidden = await GET(new Request("http://example.com/api/codexforge/trading-research/briefs", { headers: { host: "example.com" } }));
  assert.equal(forbidden.status, 404);
  assert.equal(fetch.mock.callCount(), 0);
});
