/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
require("../../../../scripts/codexforge-brain-runtime.cjs");

test("live account status is local and only an explicit loopback verification can fetch the live summary", async (t) => {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-live-test-"));
  process.env.LOCALAPPDATA = store;
  t.after(() => fs.rmSync(store, { recursive: true, force: true }));
  delete process.env.TRADING212_LIVE_API_KEY;
  delete process.env.TRADING212_LIVE_API_SECRET;
  process.env.TRADING212_DEMO_API_KEY = "practice-key";
  process.env.TRADING212_DEMO_API_SECRET = "practice-secret";
  const calls = [];
  let brokerResponse;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init });
    if (brokerResponse instanceof Error) throw brokerResponse;
    return brokerResponse;
  });
  const { GET, POST } = require("../../../app/api/codexforge/trading-research/live-account/route.ts");
  const listener = net.createServer((socket) => socket.end());
  await new Promise((resolve, reject) => listener.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => listener.close(resolve)));
  const host = "127.0.0.1:" + listener.address().port;
  const origin = "http://" + host;
  const endpoint = origin + "/api/codexforge/trading-research/live-account";
  const get = (headers = {}) => GET(new Request(endpoint, { headers: { Host: host, ...headers } }));
  const post = (body = { action: "verify" }, headers = {}) => POST(new Request(endpoint, {
    method: "POST", headers: { Host: host, Origin: origin, "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  }));
  async function expectStatus(pending, expected) {
    const response = await pending;
    assert.equal(response.status, 200);
    assert.match(response.headers.get("Cache-Control"), /no-store/);
    assert.deepEqual(await response.json(), { status: expected });
  }

  await expectStatus(get(), "unconfigured");
  await expectStatus(post(), "unconfigured");
  if (process.platform === "win32") {
    const folder = path.join(store, "CodexForge", "Trading212");
    fs.mkdirSync(folder, { recursive: true });
    const brokenPair = path.join(folder, "live-account.dpapi");
    fs.writeFileSync(brokenPair, "damaged-fixture-store");
    await expectStatus(get(), "unverified");
    await expectStatus(post(), "unavailable");
    assert.equal(calls.length, 0);
    fs.unlinkSync(brokenPair);
  }
  process.env.TRADING212_LIVE_API_KEY = "fixture-key";
  await expectStatus(get(), "unconfigured");
  await expectStatus(post(), "unconfigured");
  process.env.TRADING212_LIVE_API_SECRET = "fixture-secret";
  await expectStatus(get(), "unverified");
  assert.equal((await get({ Host: "outside.example" })).status, 404);
  assert.equal((await post({ action: "verify" }, { Origin: "https://outside.example" })).status, 403);
  assert.equal((await post({ action: "verify" }, { "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal((await post({ action: "verify" }, { "Content-Type": "text/plain" })).status, 415);
  for (const invalid of [null, [], {}, { action: "trade" }, { action: "verify", secret: "user-input" }, { action: "verify", url: "https://outside.example" }]) {
    assert.equal((await post(invalid)).status, 400);
  }
  assert.equal(calls.length, 0);

  const summary = { id: 778811, currency: "GBP", cash: { availableToTrade: 1111.53 }, totalValue: 13453.54 };
  const scenarios = [
    [Response.json(summary), "verified-gbp"],
    [Response.json({ ...summary, currency: "USD" }), "verified-non-gbp"],
    [new Response("fixture-secret rejected", { status: 401 }), "authentication-failed"],
    [new Response("private response", { status: 403 }), "permission-denied"],
    [new Response(new ReadableStream({ cancel() { throw new Error("interrupted fixture body"); } }), { status: 403 }), "permission-denied"],
    [new Response("", { status: 429 }), "rate-limited"],
    [new Response("", { status: 408 }), "unavailable"],
    [new Response("internal account info", { status: 503 }), "unavailable"],
    [Response.json({ currency: "GBP" }), "unavailable"],
    [Response.json({ ...summary, currency: "not-a-currency" }), "unavailable"],
    [new Response("invalid JSON"), "unavailable"],
    [new Error("fixture-secret in transport error"), "unavailable"],
  ];
  for (const [upstream, status] of scenarios) {
    brokerResponse = upstream;
    await expectStatus(post(), status);
  }
  await expectStatus(get(), "unverified");
  assert.equal(calls.length, scenarios.length);
  for (const { url, init } of calls) {
    assert.equal(url, "https://live.trading212.com/api/v0/equity/account/summary");
    assert.equal(init.method, "GET");
    assert.equal(init.body, undefined);
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    assert.ok(init.signal instanceof AbortSignal);
    const headers = new Headers(init.headers);
    assert.equal(headers.get("authorization"), "Basic " + Buffer.from("fixture-key:fixture-secret").toString("base64"));
  }
});

test("overlapping live verifications share one account read per credential pair and a later check reads afresh", async (t) => {
  const { verifyLiveAccount } = require("./trading212-live-account.server.ts");
  process.env.TRADING212_LIVE_API_KEY = "fixture-key";
  process.env.TRADING212_LIVE_API_SECRET = "first-secret";
  const requests = [];
  t.mock.method(globalThis, "fetch", (_url, init) => new Promise((resolve, reject) => {
    requests.push({ authorization: new Headers(init.headers).get("authorization"), resolve, reject });
  }));
  const first = verifyLiveAccount();
  const concurrent = verifyLiveAccount();
  await new Promise(setImmediate);
  const firstPairCount = requests.length;
  const firstHeader = requests[0]?.authorization;

  process.env.TRADING212_LIVE_API_SECRET = "second-secret";
  const rotated = verifyLiveAccount();
  await new Promise(setImmediate);
  const rotatedPairCount = requests.length;
  for (const request of requests) {
    const currency = request.authorization === firstHeader ? "GBP" : "USD";
    request.resolve(Response.json({ id: 123, currency }));
  }
  assert.deepEqual(await Promise.all([first, concurrent, rotated]), ["verified-gbp", "verified-gbp", "verified-non-gbp"]);
  assert.equal(firstPairCount, 1);
  assert.equal(rotatedPairCount, 2);

  const fresh = verifyLiveAccount();
  await new Promise(setImmediate);
  assert.equal(requests.length, 3);
  requests[2].reject(new Error("temporary fixture transport failure"));
  assert.equal(await fresh, "unavailable");
  const retry = verifyLiveAccount();
  await new Promise(setImmediate);
  assert.equal(requests.length, 4);
  requests[3].resolve(new Response(null, { status: 401 }));
  assert.equal(await retry, "authentication-failed");
});
