/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
require("../../../../scripts/codexforge-brain-runtime.cjs");
const policyModule = require("./brain-teacher-policy.server.ts");
const { ExpertReviewError } = require("./expert-review.ts");

const start = Date.parse("2026-12-01T23:59:00Z");
const response = { id: "fixture-receipt", model: "fixture-model", text: "A disposable method.", inputTokens: 17, outputTokens: 0 };
const passthrough = { protect: async bytes => bytes, unprotect: async bytes => bytes };
const failIfCalled = () => { throw new Error("Unexpected invocation"); };

function fixture(root, protector = passthrough) {
  const state = { profile: "a", host: "installation", connected: true, eligible: true, expired: false, now: start };
  const snapshot = read => Promise.resolve(read({
    hostId: state.host, activeProfileId: state.profile, profiles: state.profile ? [{
      profileId: state.profile, active: true, connected: state.connected,
      planUsageEnabled: state.eligible, reauthorizationRequired: state.expired,
    }] : [],
  }, root));
  const service = policyModule.createBrainTeacherPolicy(snapshot, protector, () => state.now);
  const enable = (dailyLimit = 3) => service.updatePolicy({ profileId: state.profile, enabled: true, dailyLimit });
  return { ...service, state, enable, root };
}

function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-teacher-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function forkAttempt(t, root, key, crash = false) {
  const child = fork(__filename, ["attempt-worker", root, key, crash ? "crash" : "run"], {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  return { child, ready: once(child, "message"), exit: once(child, "exit") };
}

if (process.argv[2] === "attempt-worker") {
  const [, , , root, key, mode] = process.argv;
  const service = fixture(root);
  process.once("message", async () => {
    const result = await service.runBrainTeacherConsultation(key, async profileId => {
      fs.appendFileSync(path.join(root, "fixture-dispatches"), JSON.stringify([profileId, key]) + "\n");
      if (mode === "crash") process.exit(27);
      return response;
    });
    process.send(result, () => process.disconnect());
  });
  process.send("ready");
} else {
  test("default off, explicit edits are bounded and scoped to the active registration", async t => {
    const f = fixture(temp(t));
    const calls = [];
    const generate = async id => { calls.push(id); return response; };
    const settings = await f.getPolicy();
    assert.equal(settings.enabled, false);
    assert.equal(settings.dailyLimit, 3);
    assert.equal(settings.available, true);
    assert.equal((await f.runBrainTeacherConsultation("t", generate)).reason, "disabled");
    for (const dailyLimit of [0, 11, 1.5, "3", null]) {
      await assert.rejects(f.enable(dailyLimit), { code: "invalid_policy" });
    }
    await assert.rejects(f.updatePolicy({ profileId: "b", enabled: true }), { code: "account_changed" });
    await f.enable(10);
    f.state.profile = "b";
    assert.equal((await f.getPolicy()).enabled, false);
    await assert.rejects(f.updatePolicy({ profileId: "a", enabled: false }), { code: "account_changed" });
    f.state.profile = "a";
    f.state.host = "new-installation";
    assert.equal((await f.getPolicy()).enabled, false);
    f.state.host = "installation";
    assert.equal((await f.updatePolicy({ profileId: "a", enabled: false })).dailyLimit, 10);
    for (const flag of ["eligible", "connected", "expired"]) {
      const previous = f.state[flag];
      f.state[flag] = !previous;
      assert.equal((await f.getPolicy()).available, false);
      await assert.rejects(f.enable(), { code: "disconnected" });
      assert.equal((await f.runBrainTeacherConsultation("t", generate)).reason, "disconnected");
      f.state[flag] = previous;
    }
    f.state.profile = null;
    assert.equal((await f.getPolicy()).profileId, null);
    assert.deepEqual(calls, []);
  });

  test("original result, profile and measured zero replay after restart, while other accounts get no receipt", async t => {
    const root = temp(t);
    const f = fixture(root);
    await f.enable(1);
    let calls = 0;
    const generate = async id => { calls++; assert.equal(id, "a"); return response; };
    assert.deepEqual(await f.runBrainTeacherConsultation("sensitive-turn-key", generate), { result: response, profileId: "a", reason: "completed" });
    const restored = fixture(root);
    assert.deepEqual(await restored.runBrainTeacherConsultation("sensitive-turn-key", generate), { result: response, profileId: "a", reason: "already_completed" });
    const settings = await restored.getPolicy();
    assert.equal(settings.remainingToday, 0);
    assert.equal(settings.usedToday, 1);
    assert.deepEqual(settings.latestAttempt, { startedAt: new Date(start).toISOString(), status: "completed", inputTokens: 17, outputTokens: 0 });
    assert.doesNotMatch(JSON.stringify(settings), /disposable|sensitive-turn-key|fixture-receipt/);
    assert.equal((await restored.runBrainTeacherConsultation("other", generate)).reason, "daily_limit");
    await restored.updatePolicy({ profileId: "a", enabled: false });
    assert.equal((await restored.runBrainTeacherConsultation("sensitive-turn-key", generate)).reason, "disabled");
    restored.state.profile = null;
    assert.equal((await restored.runBrainTeacherConsultation("sensitive-turn-key", generate)).reason, "disconnected");
    restored.state.profile = "b";
    await restored.enable(1);
    assert.deepEqual(await restored.runBrainTeacherConsultation("sensitive-turn-key", generate), { result: null, reason: "account_changed" });
    assert.equal((await restored.getPolicy()).latestAttempt, null);
    restored.state.profile = "a";
    await restored.enable(1);
    restored.state.now += 60_000;
    assert.equal((await restored.getPolicy()).usedToday, 0);
    assert.equal((await restored.runBrainTeacherConsultation("sensitive-turn-key", generate)).reason, "already_completed");
    assert.equal((await restored.runBrainTeacherConsultation("new-day", generate)).reason, "completed");
    assert.equal(calls, 2);
  });

  test("failed, rate-limited, incomplete and timed-out attempts stay consumed with unknown usage", async t => {
    const f = fixture(temp(t));
    await f.enable(5);
    let calls = 0;
    const cases = [
      ["denied", "failed", () => { throw new ExpertReviewError(403, "review_permission", "private"); }],
      ["limited", "provider_limit", () => { throw new ExpertReviewError(429, "review_limit", "private"); }],
      ["lost", "uncertain", () => { throw new Error("private"); }],
      ["incomplete", "uncertain", () => ({ ...response, text: "" })],
    ];
    for (const [key, expected, outcome] of cases) {
      const generate = async () => { calls++; return outcome(); };
      assert.deepEqual(await f.runBrainTeacherConsultation(key, generate), { result: null, reason: expected });
      assert.equal((await f.runBrainTeacherConsultation(key, generate)).reason, expected);
      assert.equal((await f.getPolicy()).latestAttempt.inputTokens, null);
    }
    assert.equal(calls, 4);
    const unknown = await f.runBrainTeacherConsultation("missing counts", async () => ({ ...response, inputTokens: undefined, outputTokens: -1 }));
    assert.equal(unknown.result.inputTokens, null);
    assert.equal(unknown.result.outputTokens, null);
    assert.equal((await f.getPolicy()).usedToday, 5);
    await f.enable(1);
    assert.equal((await f.getPolicy()).remainingToday, 0);
    assert.equal((await f.runBrainTeacherConsultation("over lower limit", failIfCalled)).reason, "daily_limit");
  });

  test("in-flight switch, disconnect and opt-out withhold the answer and distinguish possible spend", async t => {
    for (const change of ["switch", "disconnect", "disable"]) {
      const f = fixture(temp(t));
      await f.enable();
      let release;
      const held = new Promise(resolve => { release = resolve; });
      const original = f.runBrainTeacherConsultation("turn", async () => { await held; return response; });
      assert.equal((await f.runBrainTeacherConsultation("turn", failIfCalled)).reason, "pending");
      if (change === "switch") f.state.profile = "b";
      if (change === "disconnect") f.state.profile = null;
      if (change === "disable") await f.updatePolicy({ profileId: "a", enabled: false });
      release();
      assert.deepEqual(await original, { result: null, reason: change === "switch" ? "account_changed" : "uncertain" });
      f.state.profile = "a";
      await f.enable();
      assert.equal((await f.runBrainTeacherConsultation("turn", failIfCalled)).reason, "already_completed");
      assert.equal((await f.getPolicy()).usedToday, 1);
    }
  });

  test("independent processes race the same turn and last slot, then replay after restart", { timeout: 60_000 }, async t => {
    const root = temp(t);
    const f = fixture(root);
    await f.enable(2);
    async function race(keys) {
      const workers = keys.map(key => forkAttempt(t, root, key));
      await Promise.all(workers.map(worker => worker.ready));
      const replies = workers.map(({ child }) => once(child, "message"));
      for (const { child } of workers) child.send("go");
      const results = (await Promise.all(replies)).map(([value]) => value);
      assert.ok((await Promise.all(workers.map(worker => worker.exit))).every(([code]) => code === 0));
      return results;
    }
    const same = await race(["same", "same"]);
    assert.equal(same.filter(value => value.reason === "completed").length, 1);
    assert.ok(same.every(value => ["pending", "already_completed", "completed"].includes(value.reason)));
    const last = await race(["distinct-1", "distinct-2"]);
    assert.deepEqual(last.map(value => value.reason).sort(), ["completed", "daily_limit"]);
    assert.deepEqual(await race(["same"]), [{ result: response, profileId: "a", reason: "already_completed" }]);
    assert.equal(fs.readFileSync(path.join(root, "fixture-dispatches"), "utf8").trim().split("\n").length, 2);
    assert.equal((await f.getPolicy()).usedToday, 2);
  });

  test("killing the dispatching process preserves its pending claim and blocks another attempt", { timeout: 30_000 }, async t => {
    const root = temp(t);
    const f = fixture(root);
    await f.enable(1);
    const worker = forkAttempt(t, root, "abandoned", true);
    await worker.ready;
    worker.child.send("go");
    assert.equal((await worker.exit)[0], 27);
    const restarted = fixture(root);
    assert.equal((await restarted.runBrainTeacherConsultation("abandoned", failIfCalled)).reason, "pending");
    assert.equal((await restarted.runBrainTeacherConsultation("another", failIfCalled)).reason, "daily_limit");
    assert.equal((await restarted.getPolicy()).latestAttempt.inputTokens, null);
    restarted.state.now += 299_999;
    assert.deepEqual(await restarted.readBrainTeacherConsultation("abandoned"), { result: null, reason: "pending" });
    restarted.state.now += 1;
    assert.deepEqual(await restarted.readBrainTeacherConsultation("abandoned"), { result: null, reason: "uncertain" });
    assert.equal((await restarted.getPolicy()).latestAttempt.status, "uncertain");
    assert.equal((await restarted.runBrainTeacherConsultation("abandoned", failIfCalled)).reason, "uncertain");
    const nextDay = await restarted.getPolicy();
    assert.equal(nextDay.dayUtc, "2026-12-02");
    assert.equal(nextDay.usedToday, 0);
    assert.equal(fs.readFileSync(path.join(root, "fixture-dispatches"), "utf8").trim().split("\n").length, 1);
  });

  test("recovery-only lookup creates no ledger or claim and releases an existing completion only to its consenting owner", async t => {
    const root = temp(t);
    const f = fixture(root);
    assert.equal(await f.readBrainTeacherConsultation("missing"), null);
    assert.deepEqual(fs.readdirSync(root), []);
    await f.enable(1);
    assert.equal(await f.readBrainTeacherConsultation("missing"), null);
    assert.equal((await f.getPolicy()).usedToday, 0);
    await f.runBrainTeacherConsultation("recorded", async () => response);
    const recovered = fixture(root);
    assert.deepEqual(await recovered.readBrainTeacherConsultation("recorded"), { result: response, profileId: "a", reason: "already_completed" });
    await recovered.updatePolicy({ profileId: "a", enabled: false });
    assert.deepEqual(await recovered.readBrainTeacherConsultation("recorded"), { result: null, reason: "uncertain" });
    recovered.state.profile = null;
    assert.deepEqual(await recovered.readBrainTeacherConsultation("recorded"), { result: null, reason: "uncertain" });
    assert.equal(await recovered.readBrainTeacherConsultation("missing"), null);
    recovered.state.profile = "b";
    assert.deepEqual(await recovered.readBrainTeacherConsultation("recorded"), { result: null, reason: "account_changed" });
    recovered.state.profile = "a";
    await recovered.enable(1);
    let gated;
    const readStarted = new Promise(resolve => { gated = resolve; });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const slow = fixture(root, { ...passthrough, unprotect: async bytes => { gated(); await gate; return bytes; } });
    const inFlight = slow.readBrainTeacherConsultation("recorded");
    await readStarted;
    slow.state.profile = "b";
    release();
    assert.deepEqual(await inFlight, { result: null, reason: "account_changed" });
    assert.equal((await recovered.getPolicy()).usedToday, 1);
  });

  test("unavailable storage prevents dispatch and an unreadable completed receipt is never regenerated", async t => {
    const root = temp(t);
    const f = fixture(root);
    await f.enable();
    await f.runBrainTeacherConsultation("once", async () => response);
    const unreadable = fixture(root, { ...passthrough, unprotect: async () => { throw new Error("damaged"); } });
    assert.equal((await unreadable.runBrainTeacherConsultation("once", failIfCalled)).reason, "uncertain");
    assert.equal((await f.getPolicy()).usedToday, 1);
    const bad = fixture(path.join(root, "missing"));
    let calls = 0;
    const generate = async () => { calls++; return response; };
    assert.equal((await bad.runBrainTeacherConsultation("x", generate)).reason, "unavailable");
    assert.equal((await f.runBrainTeacherConsultation(" ", generate)).reason, "invalid_turn");
    assert.equal(calls, 0);
  });

  test("a recovering chat turn uses its stored result and usage ahead of a newly learned answer", async t => {
    const { prepareBrainChatTurn } = require("./brain-chat-router.server.ts");
    const root = temp(t);
    const f = fixture(root);
    await f.enable();
    let dispatches = 0;
    const generate = async () => { dispatches++; return response; };
    await f.runBrainTeacherConsultation("interrupted-turn", generate);
    const restarted = fixture(root);
    let lookups = 0;
    const decision = await prepareBrainChatTurn({
      question: "Check this fixture calculation.", turnKey: "interrupted-turn", hasConversationContext: false, recovering: true,
    }, {
      prior: restarted.readBrainTeacherConsultation, consult: restarted.runBrainTeacherConsultation, generate,
      lookup: async () => { lookups++; return { answer: "A newer local answer.", guidance: "", evidenceKey: "" }; },
      remember: async () => {},
    });
    assert.equal(decision.route, "teacher");
    assert.ok(decision.guidance.includes(response.text));
    assert.equal(decision.teacherModel, response.model);
    assert.equal(decision.inputTokens, 17);
    assert.equal(decision.outputTokens, 0);
    assert.equal(lookups, 0);
    assert.equal(dispatches, 1);
    assert.equal((await restarted.getPolicy()).usedToday, 1);
  });

  test("settings route reads and updates only from its loopback origin and rejects stale or malformed writes", async t => {
    const f = fixture(temp(t));
    t.mock.method(policyModule, "getBrainTeacherPolicy", f.getPolicy);
    t.mock.method(policyModule, "updateBrainTeacherPolicy", f.updatePolicy);
    const route = require("../../../app/api/codexforge/chatgpt/brain-policy/route.ts");
    const server = net.createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise(resolve => server.close(resolve)));
    const host = "127.0.0.1:" + server.address().port;
    const origin = "http://" + host;
    const url = origin + "/api/codexforge/chatgpt/brain-policy";
    const post = (body, extra) => route.POST(new Request(url, { method: "POST", headers: {
      host, origin, "Content-Type": "application/json", ...extra,
    }, body }));
    const first = await route.GET(new Request(url, { headers: { host } }));
    assert.equal(first.status, 200);
    assert.match(first.headers.get("Cache-Control"), /no-store/);
    assert.equal((await first.json()).policy.enabled, false);
    const enable = JSON.stringify({ profileId: "a", enabled: true, dailyLimit: 2 });
    assert.equal((await post(enable, { origin: "http://outside.test" })).status, 403);
    assert.equal((await route.GET(new Request(url, { headers: { host, "Sec-Fetch-Site": "cross-site" } }))).status, 403);
    assert.equal((await post(enable, { host: "outside.test" })).status, 404);
    assert.equal((await post("{}", { "Content-Type": "text/plain" })).status, 415);
    assert.equal((await post('{"enabled":true,"enabled":false}')).status, 400);
    assert.equal((await post(JSON.stringify({ profileId: "a", enabled: true, confirm: true }))).status, 400);
    assert.equal((await (await post(enable)).json()).policy.dailyLimit, 2);
    f.state.profile = "b";
    assert.equal((await post(enable)).status, 409);
    assert.equal((await f.getPolicy()).enabled, false);
  });
}
