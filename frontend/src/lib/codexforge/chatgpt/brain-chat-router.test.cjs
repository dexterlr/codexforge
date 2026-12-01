/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
require("../../../../scripts/codexforge-brain-runtime.cjs");
const { prepareBrainChatTurn } = require("./brain-chat-router.server.ts");

const empty = { answer: null, guidance: "", evidenceKey: "" };
const review = { id: "synthetic-receipt", model: "simulated-teacher", text: "Method: count capacity. Check: no overlap.", inputTokens: 42, outputTokens: 9 };
const turn = (question, extra) => ({ question, hasConversationContext: false, turnKey: "fixture-turn", ...extra });

function fixture(memory = empty) {
  const sent = [], learned = [];
  return { sent, learned, deps: {
    lookup: async () => memory,
    prior: async () => null,
    consult: async (key, generate) => ({ result: await generate("test-profile"), reason: "completed", profileId: "test-profile" }),
    generate: async (profile, key, brief) => { sent.push({ profile, key, brief }); return review; },
    remember: async input => { learned.push(input); }
  } };
}

test("cited recall, already-checked methods and everyday drafts bypass the teacher", async () => {
  for (const [memory, route, expected] of [
    [{ ...empty, answer: "Use CSV. Source: fixture:1" }, "memory", "Use CSV. Source: fixture:1"],
    [{ ...empty, guidance: "Use the verified conservation check." }, "local", "Use the verified conservation check."],
    [empty, "local", ""]
  ]) {
    const { deps, sent } = fixture(memory);
    const result = await prepareBrainChatTurn(turn("Draft a summary."), deps);
    assert.equal(result.route, route);
    assert.equal(result.answer ?? result.guidance, expected);
    assert.equal(result.inputTokens, 0);
    assert.equal(sent.length, 0);
  }
});

test("a reported validation failure sends only the generic method brief and records the actual teacher receipt", async () => {
  const { deps, sent, learned } = fixture({ ...empty, evidenceKey: "schedule-v1" });
  const question = "Our schedule check failed on private Project Hummingbird at 3pm. How do we check task overlap?";
  const result = await prepareBrainChatTurn(turn(question), deps);
  assert.equal(result.route, "teacher");
  assert.equal(result.guidance, review.text);
  assert.equal(result.inputTokens, 42);
  assert.equal(result.outputTokens, 9);
  assert.equal(sent.length, 1);
  assert.match(sent[0].brief, /schedule/i);
  assert.doesNotMatch(sent[0].brief, /Hummingbird|3pm|private/i);
  assert.deepEqual(learned, [{ question, method: review.text, receiptId: "test-profile/synthetic-receipt", evidenceKey: "schedule-v1" }]);
});

test("known weakness can select a consultation but restricted or unresolved contextual requests stay local", async () => {
  const { deps, sent } = fixture({ ...empty, weakness: { subject: "schedule", description: "overlap" } });
  const question = "Check the ordering of these tasks.";
  assert.equal((await prepareBrainChatTurn(turn(question), deps)).route, "teacher");
  for (const item of [
    turn(question, { localOnly: true }), turn("Keep this private. " + question),
    turn("Don't ask ChatGPT. Our schedule check failed."),
    turn("My schedule check failed. What was my deadline?"),
    turn("Our schedule check failed. Use the previous reply.", { hasConversationContext: true }),
    turn("Our schedule check failed. TOKEN=someprivatefixture123")
  ]) assert.equal((await prepareBrainChatTurn(item, deps)).route, "local");
  assert.equal(sent.length, 1);
});

test("local-only wording bypasses teacher access on both the first attempt and recovery", async () => {
  const { deps, sent, learned } = fixture();
  let priorReads = 0, consultations = 0;
  const counted = {
    ...deps,
    prior: async () => { priorReads++; return { result: review, reason: "already_completed" }; },
    consult: async (...args) => { consultations++; return deps.consult(...args); },
  };
  const task = "Our schedule check failed. How do we check overlap?";
  for (const instruction of [
    "Without ChatGPT,", "Use only the local model.", "No external providers.",
    "Don’t go online.", "Keep this on my PC.", "Offline only.", "Do not call ChatGPT.",
    "Use my local AI only.", "Only use\nour local assistant.", "Keep this question on my device.",
    "Without calling ChatGPT,", "Please do this offline.", "Answer this question entirely offline.",
    "Do not use a cloud model.", "Without an external service,",
  ]) {
    for (const recovering of [false, true]) {
      const result = await prepareBrainChatTurn(turn(instruction + " " + task, { recovering }), counted);
      assert.equal(result.route, "local", instruction);
      assert.equal(result.inputTokens, 0);
      assert.equal(result.outputTokens, 0);
    }
  }
  assert.equal(priorReads, 0);
  assert.equal(consultations, 0);
  assert.equal(sent.length, 0);
  assert.equal(learned.length, 0);
  // Mentioning a local model still permits an opted-in consultation.
  assert.equal((await prepareBrainChatTurn(turn("The local model was wrong. " + task), counted)).route, "teacher");
  assert.equal(consultations, 1);
});

test("a blocked or uncertain consultation falls back locally without inventing token measurements", async () => {
  const { deps, sent } = fixture();
  const question = turn("Our CSV parser failed the test. How should we check escaped commas?");
  for (const reason of ["disabled", "disconnected", "daily_limit", "uncertain"]) {
    const result = await prepareBrainChatTurn(question, { ...deps, consult: async () => ({ result: null, reason }) });
    assert.equal(result.route, "local");
    assert.equal(result.inputTokens, reason === "uncertain" ? null : 0);
    assert.match(result.reason, /local model/i);
  }
  assert.equal(sent.length, 0);
  const unavailable = await prepareBrainChatTurn(question, { ...deps, lookup: async () => { throw Error("offline"); } });
  assert.equal(unavailable.route, "local");
  assert.match(unavailable.reason, /memory is unavailable/i);
});

test("an interrupted turn recovers the original receipt before consulting newly learned memory", async () => {
  const { deps, sent, learned } = fixture({ ...empty, guidance: "Learned since the original call." });
  const original = turn("Our schedule check failed.", { recovering: true });
  const result = await prepareBrainChatTurn(original, { ...deps, prior: async () => ({
    result: review, reason: "already_completed", profileId: "test-profile"
  }) });
  assert.equal(result.route, "teacher");
  assert.equal(result.outputTokens, review.outputTokens);
  assert.equal(result.guidance, review.text);
  assert.equal(sent.length, 0);
  assert.equal(learned.length, 0);
  await assert.rejects(prepareBrainChatTurn(original, { ...deps, prior: async () => ({ result: null, reason: "pending" }) }),
    { code: "brain_consultation_pending" });
});

const native = path.join("build", "Release", "codexforge_creator_filesystem.node");
test("a simulated consultation teaches a checked method usable on a different question", {
  skip: process.platform !== "win32" || !fs.existsSync(path.resolve(native)) ? "Requires the Windows filesystem addon" : false,
}, async t => {
  if (process.env.JARVIS_ROUTER_REUSE_FIXTURE !== "1") {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-router-reuse-"));
    try {
      fs.mkdirSync(path.join(dir, "build", "Release"), { recursive: true });
      fs.copyFileSync(path.resolve(native), path.join(dir, native));
      const result = spawnSync(process.execPath, ["--test", "--test-name-pattern=a simulated consultation", __filename], {
        cwd: dir, encoding: "utf8", timeout: 60_000, env: { ...process.env, NODE_TEST_CONTEXT: undefined, NODE_ENV: "test",
          JARVIS_ROUTER_REUSE_FIXTURE: "1", CODEXFORGE_JARVIS_CHAT_DETERMINISTIC_TEST_MODE: "1",
          CODEXFORGE_JARVIS_CHAT_DETERMINISTIC_TEST_SUFFIX: "teacher-reuse", CODEXFORGE_CREATOR_DETERMINISTIC_TEST_MODE: "1",
          CODEXFORGE_CREATOR_DETERMINISTIC_TEST_SUFFIX: "teacher-reuse" }
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.ok(fs.existsSync(path.join(dir, "checked-reopened-turn")), "The child must execute the Send and reopen checks.");
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    return;
  }
  assert.equal(path.dirname(process.cwd()), os.tmpdir());
  assert.match(path.basename(process.cwd()), /^jarvis-router-reuse-/);
  const { createBrainTeacherPolicy } = require("./brain-teacher-policy.server.ts");
  const { runExpertReviewOnce } = require("./review-receipts.server.ts");
  const { lookupBrainRouteMemory, rememberBrainTeacherMethod } = require("../brain/learning/brain-route-memory.server.ts");
  const profileId = "fixture-profile";
  const policy = createBrainTeacherPolicy(async read => read({ hostId: "fixture-installation", activeProfileId: profileId,
    profiles: [{ profileId, active: true, connected: true, planUsageEnabled: true, reauthorizationRequired: false }] }, process.cwd()),
  { protect: async bytes => bytes, unprotect: async bytes => bytes });
  await policy.updatePolicy({ profileId, enabled: true, dailyLimit: 1 });
  const reviewId = randomUUID();
  let calls = 0;
  const deps = { lookup: lookupBrainRouteMemory, remember: rememberBrainTeacherMethod, consult: policy.runBrainTeacherConsultation,
    prior: policy.readBrainTeacherConsultation, generate: async (profileId, key, task) => {
      assert.match(task, /nonempty half-open intervals/i);
      const request = { action: "review", profileId, confirmed: true, requestId: reviewId, question: "Teach a method.", evidence: task, model: "simulated-teacher" };
      return runExpertReviewOnce(request, async () => {
        calls++;
        return { ...review, id: request.requestId,
          text: "Method: overlap iff a.start < b.end and b.start < a.end.\nCheck: intervals ending and starting at 4 do not overlap." };
      });
    } };
  const first = turn("Our overlap check failed. How can we test whether two nonempty half-open meeting intervals overlap?");
  const taught = await prepareBrainChatTurn(first, deps);
  assert.equal(taught.route, "teacher", taught.reason);
  assert.equal(taught.inputTokens, 42);
  const reused = await prepareBrainChatTurn({ ...first, turnKey: "different-turn",
    question: "Do half-open booking intervals [7, 12) and [12, 15) overlap?" }, deps);
  assert.equal(reused.route, "memory");
  assert.match(reused.answer, /^No\..*touch/);
  assert.ok(reused.answer.includes("[" + profileId + "/" + reviewId + "]"));
  assert.equal(reused.inputTokens, 0);
  assert.equal(reused.outputTokens, 0);
  const general = await prepareBrainChatTurn(turn("How can we test whether two nonempty half-open booking intervals overlap?",
    { turnKey: "general-method" }), deps);
  assert.equal(general.route, "local");
  assert.equal(general.answer, null);
  assert.match(general.guidance, /a\.start < b\.end/);
  assert.equal((await policy.getPolicy()).usedToday, 1);
  assert.equal(calls, 1);

  // Exercise the same route handlers as ordinary Send, with both native stores
  // isolated in this child and all model transports disabled by the test runtime.
  const api = require("../../../app/api/codexforge/jarvis-chat/conversations/route.ts");
  const detail = require("../../../app/api/codexforge/jarvis-chat/conversations/[conversationId]/route.ts");
  const listener = net.createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  t.after(() => new Promise(resolve => listener.close(resolve)));
  const host = "127.0.0.1:" + listener.address().port;
  const origin = "http://" + host;
  const url = origin + "/api/codexforge/jarvis-chat/conversations";
  const headers = { Host: host, Origin: origin, "Content-Type": "application/json", "Idempotency-Key": randomUUID() };
  const send = async () => {
    const response = await api.POST(new Request(url, { method: "POST", headers,
      body: JSON.stringify({ message: "Do half-open meeting intervals [2, 9) and [9, 11) overlap?", brainMode: "on" }) }));
    const body = await response.json();
    assert.equal(body.ok, true, JSON.stringify(body.error));
    return body.result.conversation;
  };
  const saved = await send();
  const replayed = await send();
  assert.equal(replayed.conversationId, saved.conversationId);
  assert.equal(replayed.turns.at(-1).assistantMessage.messageId, saved.turns.at(-1).assistantMessage.messageId);
  const reread = await detail.GET(new Request(url + "/" + saved.conversationId, { headers }),
    { params: Promise.resolve({ conversationId: saved.conversationId }) });
  const latest = (await reread.json()).result.turns.at(-1);
  assert.equal(latest.brainRouting.decision.route, "memory");
  assert.equal(latest.brainRouting.resultOrigin, "brain-memory");
  assert.equal(latest.runBinding, null);
  assert.equal(latest.assistantMessage.text, latest.brainRouting.decision.answer);
  assert.match(latest.assistantMessage.text, /^No\..*touch/);
  assert.ok(latest.assistantMessage.text.includes("[" + profileId + "/" + reviewId + "]"));
  assert.equal(latest.brainRouting.decision.inputTokens, 0);
  assert.equal(latest.brainRouting.decision.outputTokens, 0);
  assert.equal(calls, 1);
  fs.writeFileSync("checked-reopened-turn", "", { flag: "wx" });
});
