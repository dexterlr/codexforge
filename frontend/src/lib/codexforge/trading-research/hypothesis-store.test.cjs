/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdtempSync, rmSync } = require("node:fs");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { once } = require("node:events");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const loader = require.resolve("../../../../scripts/codexforge-brain-runtime.cjs");
require(loader);
const { saveDailyBrief } = require("./daily-brief.server.ts");
const storeModule = require.resolve("./hypothesis-store.server.ts");
const { applyHypothesisAction, listHypotheses } = require(storeModule);
const { REPLAY_FIXTURE_VERSION, REPLAY_METHOD_VERSION } = require("./hypothesis-replay.ts");
const { GET, POST } = require("../../../app/api/codexforge/trading-research/briefs/[briefId]/hypotheses/route.ts");

const capturedAt = "2026-07-15T23:30:00.000Z";
const headline = { title: "Fictional July notice", publishedAt: capturedAt, source: "Bank of England",
  url: "https://www.bankofengland.co.uk/news/fixture-only" };
const draft = (extra = {}) => ({ action: "save", id: randomUUID(), thesis: "  Test the fictional rebound.  ",
  rule: "pullback", sourceUrl: headline.url, ...extra });

function directoryFor(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "jarvis-hypotheses-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function briefIn(directory, headlines = [headline]) {
  return saveDailyBrief({ directory, scan: async () => ({ scannedAt: capturedAt, headlines, quotes: [], issues: [] }) });
}

test("sourced hypothesis revisions preserve their original brief, observations and held-out result", async t => {
  const directory = directoryFor(t);
  const brief = await briefIn(directory);
  const replay = id => applyHypothesisAction(brief.id, { action: "replay", id }, directory);
  const save = input => applyHypothesisAction(brief.id, input, directory);
  assert.deepEqual(listHypotheses(brief.id, directory), []);
  const original = draft();
  const item = save(original);
  assert.deepEqual(item, {
    id: original.id, parentId: null, briefId: brief.id, briefDate: "2026-07-16", capturedAt, savedAt: item.savedAt,
    sourceUrl: headline.url, sourceTitle: headline.title, thesis: original.thesis.trim(), rule: original.rule,
    fixtureVersion: REPLAY_FIXTURE_VERSION, methodVersion: REPLAY_METHOD_VERSION, result: null,
  });
  assert.ok(Number.isFinite(Date.parse(item.savedAt)));
  const replayed = replay(original.id);
  assert.ok(replayed.result);
  assert.equal(item.fixtureVersion, replayed.result.fixtureVersion);
  assert.equal(item.methodVersion, replayed.result.methodVersion);
  assert.deepEqual(replay(original.id), replayed);
  assert.deepEqual(save(original), replayed);
  assert.throws(() => save({ ...original, thesis: "silently replace" }), { status: 409 });
  const revision = save(draft({ parentId: item.id, rule: "momentum", thesis: "Testing the opposite rule." }));
  assert.notEqual(revision.id, item.id);
  assert.equal(revision.parentId, item.id);
  assert.equal(revision.result, null);
  assert.deepEqual(listHypotheses(brief.id, directory), [revision, replayed]);
  const other = await briefIn(directory, []);
  assert.deepEqual(listHypotheses(other.id, directory), []);
  for (const action of [{ action: "replay", id: item.id }, original, draft({ parentId: item.id, sourceUrl: null })]) {
    assert.throws(() => applyHypothesisAction(other.id, action, directory), { status: 404 });
  }
  const noSource = applyHypothesisAction(other.id, draft({ sourceUrl: null }), directory);
  assert.equal(noSource.sourceTitle, null);
  assert.equal(noSource.sourceUrl, null);
});

test("missing or unsupported pins block first replay; new revisions select today's versions and historical results reopen unchanged", async t => {
  const directory = directoryFor(t);
  const brief = await briefIn(directory);
  const act = body => applyHypothesisAction(brief.id, body, directory);
  const replay = id => act({ action: "replay", id });
  const { DatabaseSync } = require("node:sqlite");
  for (const versions of [
    {}, { methodVersion: REPLAY_METHOD_VERSION },
    { fixtureVersion: "archived-fixture", methodVersion: REPLAY_METHOD_VERSION },
    { fixtureVersion: REPLAY_FIXTURE_VERSION, methodVersion: "archived-method" },
  ]) {
    const command = draft();
    const current = act(command);
    const historical = replay(current.id).result;
    historical.fixtureVersion = "archived-fixture";
    historical.methodVersion = "archived-method";

    // Set up input written by an older installation, first without a committed run.
    const body = { ...current };
    delete body.fixtureVersion;
    delete body.methodVersion;
    delete body.result;
    const connection = new DatabaseSync(path.join(directory, "hypotheses.sqlite"));
    try {
      connection.prepare("UPDATE hypotheses SET hypothesis=?, result=NULL WHERE id=?")
        .run(JSON.stringify({ ...body, ...versions }), current.id);
    } finally { connection.close(); }
    const reopen = () => listHypotheses(brief.id, directory).find(item => item.id === current.id);
    const archivedDraft = reopen();
    assert.equal(archivedDraft.fixtureVersion, versions.fixtureVersion ?? null);
    assert.equal(archivedDraft.methodVersion, versions.methodVersion ?? null);
    assert.deepEqual(act(command), archivedDraft, "save retries leave the original version pins alone");
    assert.throws(() => replay(current.id), { status: 409, message: /Save a new revision/ });
    assert.deepEqual(reopen(), archivedDraft);
    const revision = act({ ...command, id: randomUUID(), parentId: current.id });
    assert.equal(revision.fixtureVersion, REPLAY_FIXTURE_VERSION);
    assert.equal(revision.methodVersion, REPLAY_METHOD_VERSION);
    assert.ok(replay(revision.id).result);

    // A previous release's completed run remains readable without the old executor.
    const completed = new DatabaseSync(path.join(directory, "hypotheses.sqlite"));
    try { completed.prepare("UPDATE hypotheses SET result=? WHERE id=?").run(JSON.stringify(historical), current.id); }
    finally { completed.close(); }
    assert.deepEqual(reopen().result, historical);
    assert.deepEqual(replay(current.id), { ...archivedDraft, result: historical });
    assert.deepEqual(act(command).result, historical);
  }
});

test("parallel saves converge; independent replay workers and a fresh reader reopen exactly the committed result", async t => {
  const dir = directoryFor(t);
  const brief = await briefIn(dir);
  const input = draft();
  const script = [
    "const [file, dir, briefId, body] = process.argv.slice(1);",
    "const store = require(file);",
    "const result = body ? store.applyHypothesisAction(briefId, JSON.parse(body), dir) : store.listHypotheses(briefId, dir);",
    "console.log(JSON.stringify(result));",
  ].join("\n");
  async function run(body) {
    const args = ["-r", loader, "-e", script, storeModule, dir, brief.id];
    if (body) args.push(JSON.stringify(body));
    const { stdout } = await promisify(execFile)(process.execPath, args, { timeout: 30_000 });
    return JSON.parse(stdout);
  }
  const competingSaves = await Promise.all([run(input), run(input)]);
  assert.deepEqual(competingSaves[0], competingSaves[1]);
  const replay = { action: "replay", id: input.id };
  const [left, right] = await Promise.all([run(replay), run(replay)]);
  assert.ok(left.result);
  assert.deepEqual(left, right);
  assert.deepEqual(await run(), [left]);
});

test("the loopback route accepts only local brief-bound actions and server-owned data", async t => {
  const directory = directoryFor(t);
  const old = process.env.CODEXFORGE_NEWS_BRIEF_DIR;
  process.env.CODEXFORGE_NEWS_BRIEF_DIR = directory;
  t.after(() => {
    if (old === undefined) delete process.env.CODEXFORGE_NEWS_BRIEF_DIR;
    else process.env.CODEXFORGE_NEWS_BRIEF_DIR = old;
  });
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected external request"); });
  const brief = await briefIn(directory);
  const listener = net.createServer(socket => socket.end()).listen(0, "127.0.0.1");
  await once(listener, "listening");
  t.after(() => new Promise(resolve => listener.close(resolve)));
  const host = "127.0.0.1:" + listener.address().port;
  const origin = "http://" + host;
  function request(briefId, input, headers = {}) {
    const url = origin + "/api/codexforge/trading-research/briefs/" + briefId + "/hypotheses";
    const context = { params: Promise.resolve({ briefId }) };
    if (input === undefined) return GET(new Request(url, { headers: { Host: host, ...headers } }), context);
    return POST(new Request(url, { method: "POST", headers: { Host: host, Origin: origin, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(input) }), context);
  }
  const input = draft();
  assert.equal((await request(randomUUID(), input)).status, 404);
  assert.equal((await request(brief.id, undefined, { Host: "outside.example" })).status, 404);
  assert.equal((await request(brief.id, input, { Origin: "https://outside.example" })).status, 403);
  assert.equal((await request(brief.id, input, { "Content-Type": "text/plain" })).status, 415);
  for (const bad of [
    null, [], {}, draft({ rule: "tomorrows-price" }), draft({ thesis: "   " }), draft({ thesis: "a".repeat(2001) }),
    draft({ sourceUrl: "https://outside.example/fixture" }), draft({ sourceUrl: null }), draft({ id: "invalid" }),
    { ...input, savedAt: "2025-01-01" }, { ...input, sourceTitle: "Changed title" }, { ...input, result: {} },
    { ...input, fixtureVersion: "my-fixture" }, { ...input, methodVersion: "my-method" },
    { action: "replay", id: input.id, fixtureVersion: REPLAY_FIXTURE_VERSION },
    { action: "replay", id: input.id, rule: "momentum" }, { ...input, parentId: input.id },
  ]) {
    const response = await request(brief.id, bad);
    assert.equal(response.status, 400);
    assert.equal(typeof (await response.json()).error, "string");
  }
  assert.deepEqual(await (await request(brief.id)).json(), { items: [] });
  const write = await request(brief.id, input);
  assert.equal(write.status, 200);
  const { item } = await write.json();
  assert.equal(item.result, null);
  const read = await request(brief.id);
  assert.match(read.headers.get("Cache-Control"), /no-store/);
  assert.deepEqual(await read.json(), { items: [item] });
  assert.ok((await (await request(brief.id, { action: "replay", id: input.id })).json()).item.result);
  assert.equal(fetch.mock.callCount(), 0);
});
