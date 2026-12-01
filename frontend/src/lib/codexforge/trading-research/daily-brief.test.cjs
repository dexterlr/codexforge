/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const loader = require.resolve("../../../../scripts/codexforge-brain-runtime.cjs");
require(loader);
const store = require.resolve("./daily-brief.server.ts");
const { saveDailyBrief, saveScheduledDailyBrief, readDailyBriefById } = require(store);
const { readMarketScan } = require("./market-scan.server.ts");

const banks = ["Bank of England", "Federal Reserve Board"];
function directoryFor(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "jarvis-daily-brief-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function quote(value, observedAt, overrides = {}) {
  return {
    group: "stocks", symbol: "VTI", label: "US stocks", source: "EODHD public demo", sourceUrl: "https://eodhd.com",
    unit: "USD per share", value, observedAt, precision: "day", stale: false, ...overrides,
  };
}

function headline(title, slug, source, publishedAt) {
  const origin = source === banks[0] ? "https://www.bankofengland.co.uk/news/2026/june/" :
    "https://www.federalreserve.gov/newsevents/pressreleases/";
  return { title, source, url: origin + slug, publishedAt };
}

function save(directory, when, overrides = {}, options = {}) {
  const scan = {
    scannedAt: new Date(when).toISOString(), quotes: [], headlines: [], issues: [],
    newsCoverage: banks.map((source) => ({ source, status: "available" })), ...overrides,
  };
  return saveDailyBrief({ directory, now: Date.parse(when), scan: async () => scan, ...options });
}

test("latest previous London date, exact immutable revisions and independently known news coverage", async (t) => {
  const directory = directoryFor(t);
  const early = await save(directory, "2026-06-30T06:00:00Z", { quotes: [quote(95, "2026-06-29")] });
  assert.equal(early.baselineStatus, "first");
  const sameUrl = headline("Original title", "policy", banks[0], "2026-06-30T09:00:00Z");
  const evening = await save(directory, "2026-06-30T10:00:00Z", {
    quotes: [quote(100, "2026-06-30")], headlines: [sameUrl],
    newsCoverage: [{ source: banks[0], status: "available" }, { source: banks[1], status: "missing" }],
  });
  assert.equal(evening.baselineStatus, "missing-yesterday");
  assert.notEqual(early.id, evening.id);
  const today = await save(directory, "2026-06-30T23:30:00Z", {
    quotes: [quote(110, "2026-07-01")],
    headlines: [
      { ...sameUrl, title: "Revised title", publishedAt: "2026-06-30T13:00:00Z" }, sameUrl,
      headline("First appearance", "new-announcement", banks[0], "2026-06-30T20:30:00Z"),
      headline("Recovered publisher", "markets.htm", banks[1], "2026-06-30T14:00:00Z"),
    ],
  }, { requestId: "deadbeefdeadbeefdeadbeef" });
  assert.equal(today.date, "2026-07-01");
  assert.equal(today.previousDate, "2026-06-30");
  assert.equal(today.previousBriefId, evening.id);
  assert.equal(today.baselineStatus, "compared");
  assert.deepEqual(today.quotes.map((q) => [q.previous.value, q.change, q.changePercent, q.changeStatus]), [[100, 10, 10, "changed"]]);
  assert.deepEqual(today.headlines.map((h) => [h.title, h.comparison]), [
    ["First appearance", "new"], ["Recovered publisher", "unknown"], ["Revised title", "seen"],
  ]);
  assert.deepEqual(today.coverage, [
    { source: banks[0], current: "available", previous: "available" },
    { source: banks[1], current: "available", previous: "missing" },
  ]);
  // A retry of a saved turn must never consult today's feeds.
  const replay = await saveDailyBrief({
    directory, requestId: "deadbeefdeadbeefdeadbeef", now: Date.parse("2026-07-09"),
    scan: async () => { throw new Error("unexpected fetch"); },
  });
  assert.deepEqual(replay, today);
  const gap = await save(directory, "2026-07-03T12:00:00Z");
  assert.equal(gap.baselineStatus, "missing-yesterday");
  assert.equal(gap.previousBriefId, null);
  assert.deepEqual(readDailyBriefById(early.id, directory), early);
  assert.deepEqual(readDailyBriefById(today.id, directory), today);
  assert.equal(readDailyBriefById("missing", directory), null);
});

test("unchanged, repeated, stale, regressed and incomparable quotes never invent a return", async (t) => {
  const directory = directoryFor(t);
  const baseline = quote(100, "2026-10-23");
  // During London's autumn clock change the next midnight is 25 hours later.
  await save(directory, "2026-10-24T23:15:00Z", { quotes: [baseline] });
  for (const [observation, status, change] of [
    [baseline, "same-observation", null], [quote(100, "2026-10-26"), "unchanged", 0],
    [quote(101, "2026-10-23"), "unavailable", null], [quote(102, "2026-10-22"), "unavailable", null],
    [quote(102, "2026-10-26", { stale: true }), "unavailable", null],
    [quote(102, "2026-10-26", { unit: "GBP per share" }), "unavailable", null],
  ]) {
    const current = await save(directory, "2026-10-26T00:05:00Z", { quotes: [observation] });
    assert.equal(current.previousDate, "2026-10-25");
    assert.equal(current.quotes[0].changeStatus, status);
    assert.equal(current.quotes[0].change, change);
  }
});

test("long RSS headlines keep their links and the most recent title for a duplicate publication", async () => {
  const url = "https://www.federalreserve.gov/newsevents/pressreleases/update.htm";
  const rssItem = (title, day) => "<item><title>" + title + "</title><link>" + url +
    "</link><pubDate>Tue, " + day + " Nov 2026 18:00:00 GMT</pubDate></item>";
  const feed = "<rss><channel>" + rssItem("Older title", 23) + rssItem("😀".repeat(700), 24) + "</channel></rss>";
  const fetcher = async (url) => {
    if (new URL(url).hostname === "www.federalreserve.gov") return new Response(feed);
    if (new URL(url).hostname === "www.bankofengland.co.uk") return new Response("<rss><channel><title>News</title></channel></rss>");
    return new Response("", { status: 503 });
  };
  const result = await readMarketScan(fetcher, Date.parse("2026-11-25T08:00:00Z"));
  assert.equal(result.headlines.length, 1);
  const item = result.headlines[0];
  assert.equal(item.url, url);
  assert.equal(item.titleTruncated, true);
  assert.equal(item.title, "😀".repeat(511) + "…");
  assert.deepEqual(result.newsCoverage, banks.map((source) => ({ source, status: "available" })));
});

test("independent processes racing on a turn converge on one durable snapshot", async (t) => {
  const directory = directoryFor(t);
  const worker = [
    "const {saveDailyBrief}=require(process.argv[1]);",
    "saveDailyBrief({directory:process.argv[2],requestId:'same-turn',scan:async()=>({",
    "scannedAt:'2026-12-01T12:00:00.000Z',quotes:[],headlines:[],issues:[]})",
    "}).then(brief=>console.log(brief.id)).catch(e=>{console.error(e);process.exitCode=1})",
  ].join("");
  const run = () => promisify(execFile)(process.execPath, ["-r", loader, "-e", worker, store, directory], { timeout: 25_000 });
  const replies = await Promise.all([run(), run(), run()]);
  const ids = replies.map(({ stdout }) => stdout.trim());
  assert.equal(new Set(ids).size, 1);
  assert.equal(readDailyBriefById(ids[0], directory).date, "2026-12-01");
});

test("scheduled capture spans the short London day and tomorrow's ordinary brief has an exact baseline", async (t) => {
  const directory = directoryFor(t);
  const now = Date.parse("2026-03-29T00:00:00Z");
  const uk = headline("Bank report", "bank-report", banks[0], "2026-03-28T12:00:00Z");
  const baseline = await saveScheduledDailyBrief({
    directory, now,
    scan: async (at) => {
      assert.equal(at, now);
      return {
        scannedAt: new Date(at).toISOString(), headlines: [uk], quotes: [quote(100, "2026-03-27")],
        newsCoverage: [{ source: banks[0], status: "available" }, { source: banks[1], status: "missing" }],
        issues: [{ feed: "news", message: "Federal Reserve Board unavailable" }],
      };
    },
  });
  assert.equal(baseline.date, "2026-03-29");
  const replay = await saveScheduledDailyBrief({
    directory, now: Date.parse("2026-03-29T22:59:59Z"),
    scan: async () => { throw new Error("a retry fetched the feeds"); },
  });
  assert.deepEqual(replay, baseline);
  const tomorrow = await save(directory, "2026-03-29T23:01:00Z", { headlines: [
    uk, headline("New US release", "markets.htm", banks[1], "2026-03-29T15:00:00Z"),
  ] });
  assert.equal(tomorrow.date, "2026-03-30");
  assert.equal(tomorrow.previousBriefId, baseline.id);
  assert.deepEqual(readDailyBriefById(tomorrow.previousBriefId, directory), baseline);
  assert.deepEqual(tomorrow.headlines.map((item) => item.comparison), ["unknown", "seen"]);
  const gap = await save(directory, "2026-04-01T12:00:00Z");
  assert.equal(gap.baselineStatus, "missing-yesterday");
  assert.equal(gap.previousBriefId, null);
});

test("a missed or fully offline scheduled capture can retry; positive coverage of an empty feed is retained", async (t) => {
  const directory = directoryFor(t);
  const now = Date.parse("2026-12-01T08:00:00Z");
  const scan = {
    scannedAt: new Date(now).toISOString(), headlines: [], quotes: [],
    issues: [{ feed: "news", message: "News unavailable" }],
    newsCoverage: banks.map((source) => ({ source, status: "missing" })),
  };
  const run = (overrides) => saveScheduledDailyBrief({ directory, now, scan: async () => ({ ...scan, ...overrides }) });
  await assert.rejects(run(), /unavailable/i);
  await assert.rejects(run({ scannedAt: "2026-11-30T08:00:00Z" }), /different London date/);
  const available = await run({ newsCoverage: [{ source: banks[0], status: "available" }, { source: banks[1], status: "missing" }] });
  assert.equal(available.baselineStatus, "first");
  assert.deepEqual(available.coverage.map((feed) => feed.current), ["available", "missing"]);
  assert.deepEqual(await run(), available);
});

test("independent scheduled workers and restart converge on the same London-day capture", async (t) => {
  const directory = directoryFor(t);
  const worker = [
    "const {saveScheduledDailyBrief}=require(process.argv[1]);",
    "const now=Number(process.argv[3]);",
    "saveScheduledDailyBrief({directory:process.argv[2],now,scan:async(at)=>({",
    "scannedAt:new Date(at).toISOString(),quotes:[],headlines:[],issues:[],",
    "newsCoverage:[{source:'Bank of England',status:'available'}]})",
    "}).then(brief=>console.log(brief.id)).catch(e=>{console.error(e);process.exitCode=1})",
  ].join("");
  const run = (when) => promisify(execFile)(process.execPath, ["-r", loader, "-e", worker, store, directory, String(Date.parse(when))], { timeout: 25_000 });
  // Both UTC instants occur at half past one on the day clocks go back.
  const [a, b] = await Promise.all([run("2026-10-25T00:30:00Z"), run("2026-10-25T01:30:00Z")]);
  assert.equal(a.stdout.trim(), b.stdout.trim());
  assert.equal((await run("2026-10-25T23:59:59Z")).stdout.trim(), a.stdout.trim());
  const next = (await run("2026-10-26T00:00:00Z")).stdout.trim();
  assert.notEqual(next, a.stdout.trim());
  assert.equal(readDailyBriefById(next, directory).previousBriefId, a.stdout.trim());
});
