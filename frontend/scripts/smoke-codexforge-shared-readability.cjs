/* eslint-disable @typescript-eslint/no-require-imports */
// Node 22+ with installed Chrome or Edge. --brain-evidence isolates the Brain fixture.
// --baseline records metrics without the new style thresholds.
// --chatbot-review isolates the ChatGPT reviewer with in-memory account and response fixtures.
// --review-handoff isolates the draft transfer from Jarvis into review.
// --automatic-brain-routing isolates ordinary Jarvis routing and its account settings.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { once } = require("node:events");
const { existsSync } = require("node:fs");
const { copyFile, mkdir, mkdtemp, readdir, readFile, rm, symlink, unlink, writeFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

const root = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const baseline = args.includes("--baseline");
const brainEvidence = args.includes("--brain-evidence");
const chatbotReview = args.includes("--chatbot-review");
const reviewHandoff = args.includes("--review-handoff");
const automaticBrainRouting = args.includes("--automatic-brain-routing");
const stageReview = chatbotReview || reviewHandoff;
const browserModes = ["--baseline", "--brain-evidence", "--chatbot-review", "--review-handoff", "--automatic-brain-routing"];
const chromePath = args.find((arg) => !browserModes.includes(arg)) || [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].find(existsSync);
const routes = [
  ["/", "#normal-product-home-title"],
  ["/jarvis", "h1"],
  ["/brain", "[data-codexforge-brain-unified-shell] h2"],
  ["/files", "#normal-product-files-title"],
  ["/work-assistant", "main h1"],
  ["/jarvis-trading", "#normal-product-jarvis-trading-title"],
  ["/jarvis-websites", "[data-codexforge-creator-surface] h1"],
];
const widths = [1280, 390, 320];
const primaryRoutes = new Set(["/", "/jarvis", "/files", "/jarvis-trading"]);
const breadcrumbLabels = new Map([
  ["/brain", "Brain Command Center"],
  ["/jarvis-websites", "Jarvis Website Builder"],
]);
const fixtureFile = "readability-fixture.md";
const fixtureContent = "# Readability fixture\n\nA disposable document for the Files workspace.\n";
const api = "/api/codexforge";
const reviewRoute = "/jarvis-chatbot/review";
const reviewAccountsApi = `${api}/chatgpt/accounts`;
const reviewApi = `${api}/chatgpt/review`;
const brainPolicyApi = `${api}/chatgpt/brain-policy`;
const brainConversationsApi = `${api}/jarvis-chat/conversations`;
const lessonApi = `${api}/brain/learning/verified-lesson`;
const reviewQuestion = "  Could this workshop update be clearer?  ";
const reviewEvidence = "Fixture agenda begins Thursday.\n  Keep this line indented.\n";
const reviewCopy = `Question\n${reviewQuestion}\n\nEvidence\n${reviewEvidence}`;
const handoffQuestion = "  Can we make this workshop note clearer?\nI want the start time first.  ";
const reviewModel = { id: "fixture-reviewer-model", label: "Fixture reviewer model" };
const reviewProfileIds = ["fixture-work-profile", "fixture-personal-profile"];
const fixtureAuthorizationUrl = "https://auth.openai.com/api/accounts/authorize?state=disposable-review-fixture";
const reviewResponse = {
  text: 'The time is clear. <strong id="fixture-review-markup">Literal formatting</strong>',
  inputTokens: 31, outputTokens: 13, model: reviewModel.id, id: "fixture-review-response",
};
const missedReview = "The disposable review response was temporarily unavailable.";
const verifiedLesson = {
  decision: "Place the start time first in workshop updates.",
  evidence: "I checked the fixture agenda against the draft.",
  worked: "The Thursday start time was easy to find.",
  failed: "The reminder lacked the room name.",
};
const reviewRequests = [];
const reviewAttemptIds = [];
const lessonRequests = [];
const accountRequests = [];
const authorizationRequests = [];
const brainSource = "00000000-0000-4000-8000-000000000001";
const brainDecision = `codex-chat:${brainSource}:user:msg_${"a".repeat(64)}:0`;
const brainReport = `codex-chat:${brainSource}:assistant:msg_${"b".repeat(64)}`;
const decisionText = "Use CSV for the disposable Juniper readability fixture.";
const passingText = "The Juniper CSV parser passed the quoted label check.";
const failingText = "The Juniper CSV parser failed the trailing comma check.";
const originalReport = `${passingText}\n\n${failingText}`;
const memoryEntries = [
  { id: brainDecision, kind: "decision", text: decisionText, at: "2026-11-27T09:00:00.000Z",
    sourceLabel: "User message", relatedDecisionId: null },
  { id: `${brainReport}:0`, kind: "worked", text: passingText, sourceLabel: "Assistant report", relatedDecisionId: brainDecision },
  { id: `${brainReport}:1`, kind: "did-not-work", text: failingText, sourceLabel: "Assistant report", relatedDecisionId: brainDecision },
].map((entry) => ({ at: "2026-11-27T09:03:00.000Z", sourceType: "codex-chat", sourceId: brainSource, ...entry }));
const reportRequests = [];
const routingTime = "2026-12-01T12:00:00.000Z";
const routingGuidance = "Confirm the trailing comma check before changing the parser.";
const localSendFailure = "The disposable local message could not be saved yet.";
const localPolicyFailure = "The disposable routing setting could not be loaded.";
const routingCases = [
  { message: "What was decided for the Juniper readability fixture?", title: "Juniper decision fixture", route: "memory",
    reason: "A matching decision and its outcomes were found in Brain memory.", reply: `${decisionText}\n\n${originalReport}\n\n${brainReport}` },
  { message: "Draft steps to address the Juniper check.", route: "local", reason: "disabled",
    reply: "The local model identified a disposable parser check." },
  { message: "Check the known Juniper trailing comma failure.", title: "Juniper guided check", route: "teacher",
    reason: "The question matches a known failed check.", reply: "The local model applied guidance to the trailing comma check." },
  { message: "Summarize the Juniper check for today's reminder.", title: "Juniper local reminder", route: "local",
    reason: "disconnected", reply: "The local model drafted a disposable reminder." },
  { message: "Use the saved Juniper method to outline another check.", title: "Juniper saved method", route: "local",
    reason: "An existing method covers this question.", reply: "The local model applied the saved Juniper method.", policyEnabled: true },
  { message: "Draft a note on the Juniper trailing comma failure.", title: "Juniper private note", route: "local", mode: "local-only",
    reason: "This turn stays on this PC.", reply: "The local model drafted a disposable private note.", policyEnabled: true, failOnce: true },
  { message: "Add a follow-up for the Juniper trailing comma check.", route: "local", mode: "local-only",
    reason: "This turn stays on this PC.", reply: "The local model drafted a disposable private follow-up.", policyEnabled: true },
];
const fixtures = new Map([
  [`${api}/brain/learning`, { ok: true, result: brainEvidence || automaticBrainRouting ? memoryEntries : [], developmentChatStatus: "unconfigured" }],
  [`${api}/jarvis-chat/conversations`, { ok: true, result: [] }],
  [`${api}/jarvis-chat/status`, { ok: true, result: {
    providerKey: "ollama-local", modelKey: "ollama-local::gpt-oss:20b", runtimeModel: "gpt-oss:20b",
    dataBoundary: "local-machine", maximumOutputTokens: 4096, costClass: "local-no-provider-token-charge",
    approvalMode: "manual-approval-then-separate-execution", streaming: "unavailable",
    memory: "current-conversation-or-none", killSwitchEngaged: false, executionPermittedByPolicy: true,
    providerAvailability: "not-checked",
  } }],
  [`${api}/creator/projects`, { ok: true, projects: [] }],
  [`${api}/trading-research/practice`, {
    configured: false, currency: "GBP", allocationPence: 0, reservedPence: 0,
    availableCashPence: null, orders: [], instruments: [],
  }],
  [`${api}/project/read`, { ok: false, error: "Preview unavailable in this fixture." }],
]);

function fixtureResponse(response, payload, status = 200) {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(payload));
}

async function readFixtureJson(request) {
  assert.equal(request.method, "POST");
  assert.equal(request.headers["content-type"]?.split(";")[0], "application/json");
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function reviewAccountState() {
  const [workProfileId, personalProfileId] = reviewProfileIds;
  return {
    hostId: "fixture-review-host",
    maximumProfiles: 3,
    activeProfileId: workProfileId,
    profiles: [workProfileId, personalProfileId].map((profileId, index) => ({
      profileId, displayLabel: index === 0 ? "Fixture work account" : "Fixture personal account",
      maskedEmail: null, accessTokenExpiresAt: null, connected: true,
      active: index === 0, planUsageEnabled: true, reauthorizationRequired: false,
    })),
  };
}

function newRoutingFixture() {
  return {
    accounts: reviewAccountState(),
    preferences: new Map(reviewProfileIds.map((profileId) => [profileId, { enabled: false, dailyLimit: 3, latestAttempt: null }])),
    policyLoadGate: Promise.withResolvers(), accountBusyResponses: 1, policyUnavailable: false, routingReads: [],
    policyRequests: [], chatRequests: [], localSendAttempts: [], conversations: new Map(),
  };
}

function routingPolicy(fixture) {
  const profileId = fixture.accounts.activeProfileId;
  const { enabled = false, dailyLimit = 3, latestAttempt = null } = fixture.preferences.get(profileId) ?? {};
  const usedToday = latestAttempt ? 1 : 0;
  return { profileId, available: profileId !== null, enabled, dailyLimit, dayUtc: routingTime.slice(0, 10),
    usedToday, remainingToday: profileId === null ? 0 : dailyLimit - usedToday, latestAttempt };
}

const routingId = (number, length = 24) => number.toString(16).padStart(length, "0");
const routingDigest = (text) => createHash("sha256").update(text).digest("hex");

function routingTurn(testCase, number, ordinal) {
  const { message, route, reason, reply } = testCase;
  const withTeacher = route === "teacher";
  const fromMemory = route === "memory";
  const noConsultation = fromMemory || testCase.mode === "local-only";
  const guidance = withTeacher ? routingGuidance : "";
  const providerVisibleRequest = guidance ? `${message}\n\n${guidance}` : message;
  const requestDigest = routingDigest(providerVisibleRequest);
  const ownershipBindingId = routingId(100 + number, 32);
  const { providerKey, modelKey, runtimeModel, dataBoundary, maximumOutputTokens } = fixtures.get(`${api}/jarvis-chat/status`).result;
  return {
    turnId: routingId(200 + number), ordinal, state: fromMemory ? "succeeded" : "awaiting_approval",
    userMessage: { messageId: routingId(300 + number), role: "user", text: message, textDigest: routingDigest(message), createdAt: routingTime },
    assistantMessage: fromMemory ? routingReply(testCase) : null,
    contextMode: "none", ownershipBindingId,
    envelope: { envelopeVersion: "codexforge.jarvis-chat.envelope.v6", providerVisibleRequest, requestDigest,
      utf8Bytes: Buffer.byteLength(providerVisibleRequest), contextMessages: [], omittedEarlierMessageCount: 0 },
    runBinding: fromMemory ? null : { providerKey, modelKey, runtimeModel, dataBoundary, maximumOutputTokens,
      sourceRunId: routingId(400 + number), ownershipBindingId, runRevision: 1,
      approvalScopeHash: routingDigest(`approval ${number}`), requestEnvelopeDigest: requestDigest },
    failureCode: null, safeFailureMessage: null, requestedAt: routingTime, updatedAt: routingTime,
    brainRouting: { mode: testCase.mode ?? "on", turnKey: routingDigest(`turn ${number}`), resultOrigin: fromMemory ? "brain-memory" : null,
      decision: { route, reason, answer: fromMemory ? reply : null, guidance, teacherModel: withTeacher ? reviewModel.id : null,
        inputTokens: withTeacher ? reviewResponse.inputTokens : noConsultation ? 0 : null,
        outputTokens: withTeacher ? reviewResponse.outputTokens : noConsultation ? 0 : null } },
  };
}

function routingReply(testCase) {
  return { messageId: routingId(500 + routingCases.indexOf(testCase)), role: "assistant", text: testCase.reply,
    textDigest: routingDigest(testCase.reply), createdAt: routingTime };
}

function updateRoutingConversation(previous, conversationId, title, turn, eventType) {
  const revision = (previous?.revision ?? 0) + 1;
  const state = turn.state === "succeeded" ? "ready" : turn.state;
  const auditEvent = { auditId: routingId(600 + revision), eventType, actor: "system", turnId: turn.turnId,
    previousState: previous?.state ?? null, resultingState: state, timestamp: routingTime,
    summary: `Disposable routing fixture recorded ${state}.`, sourceRunId: turn.runBinding?.sourceRunId ?? null };
  return { recordVersion: 1, conversationId, title, state, revision, createdAt: routingTime, updatedAt: routingTime,
    currentTurnId: turn.turnId, turns: [...(previous?.turns ?? []).slice(0, turn.ordinal - 1), turn],
    auditEvents: [...(previous?.auditEvents ?? []), auditEvent], idempotencyRecords: [], pendingOperation: null,
    recordDigest: routingDigest(`${conversationId} revision ${revision}`), previousRecordDigest: previous?.recordDigest ?? null };
}

async function serveRouting(request, response, pathname, fixture) {
  const accept = (result, status = 200) => fixtureResponse(response, { ok: true, result }, status);
  if (pathname === reviewAccountsApi) {
    assert.equal(request.method, "GET");
    const busy = fixture.accountBusyResponses > 0;
    fixture.routingReads.push({ endpoint: "accounts", status: busy ? 409 : 200 });
    if (busy) {
      fixture.accountBusyResponses -= 1;
      return fixtureResponse(response, { ok: false, error: {
        code: "account_store_busy", message: "ChatGPT account settings are busy. Try again.",
      } }, 409);
    }
    return accept(fixture.accounts);
  }
  if (pathname === brainPolicyApi) {
    if (request.method === "GET") {
      fixture.routingReads.push({ endpoint: "policy", profileId: fixture.accounts.activeProfileId });
      await fixture.policyLoadGate?.promise;
      if (fixture.policyUnavailable) return fixtureResponse(response, { ok: false, error: {
        code: "fixture_policy_unavailable", message: localPolicyFailure,
      } }, 503);
    } else {
      const update = await readFixtureJson(request);
      const { profileId, enabled, dailyLimit } = update;
      assert.equal(profileId, fixture.accounts.activeProfileId);
      assert.equal(typeof enabled, "boolean");
      assert.deepEqual(update, { profileId, enabled, ...(dailyLimit !== undefined && { dailyLimit }) });
      if (dailyLimit !== undefined) assert.equal(dailyLimit, 2);
      fixture.policyRequests.push(update);
      Object.assign(fixture.preferences.get(profileId), { enabled, ...(dailyLimit !== undefined && { dailyLimit }) });
    }
    return fixtureResponse(response, { ok: true, policy: routingPolicy(fixture) });
  }
  const [existingId, endpoint] = pathname.slice(brainConversationsApi.length + 1).split("/");
  const previous = fixture.conversations.get(existingId);
  if (request.method === "GET") {
    if (!existingId) return accept(Array.from(fixture.conversations.values(), (record) => ({
      conversationId: record.conversationId, title: record.title, state: record.state, revision: record.revision,
      createdAt: record.createdAt, updatedAt: record.updatedAt, turnCount: record.turns.length,
      lastMessagePreview: record.turns.at(-1).userMessage.text,
    })));
    assert.ok(previous, `Retrieve only conversations created in the disposable browser: ${existingId}`);
    if (endpoint === "creator-handoffs") return fixtureResponse(response, { ok: true, handoffs: [] });
    assert.equal(endpoint, undefined);
    return accept(previous);
  }
  const body = await readFixtureJson(request);
  const action = body.action ?? "create";
  const responseStatus = action === "create" ? 201 : 200;
  const send = action === "create" || action === "append-turn";
  let testCase;
  let turn;
  let eventType;
  const lastTurn = previous?.turns.at(-1);
  const idempotencyKey = request.headers["idempotency-key"];
  assert.match(idempotencyKey, /^jarvis-chat-ui-/u);
  if (action === "create") {
    assert.equal(pathname, brainConversationsApi);
  } else {
    assert.ok(previous);
    assert.equal(endpoint, "actions");
    assert.equal(request.headers["if-match"], `"${previous.revision}"`);
  }
  if (send) {
    testCase = routingCases.find(({ message }) => message === body.message);
    assert.ok(testCase);
    const brainMode = testCase.mode ?? "on";
    if (action === "append-turn") {
      assert.equal(previous.state, "ready");
      assert.deepEqual(body, { action, expectedRevision: previous.revision, message: testCase.message, contextMode: "none", brainMode });
    } else {
      assert.deepEqual(body, { message: testCase.message, brainMode });
    }
    const policy = routingPolicy(fixture);
    if (brainMode === "local-only") {
      const attempt = { idempotencyKey, pathname, body };
      fixture.localSendAttempts.push(attempt);
      assert.equal(policy.usedToday, 1, "The account still has its single prior consultation");
      if (testCase.failOnce) {
        if (fixture.localSendAttempts.length === 1) {
          // The policy refresh after this uncertain send must fail independently of the send itself.
          fixture.policyUnavailable = true;
          fixture.chatRequests.push(action);
          return fixtureResponse(response, { ok: false, error: {
            code: "fixture_send_unavailable", message: localSendFailure,
          } }, 503);
        }
        assert.equal(fixture.localSendAttempts.length, 2);
        assert.deepEqual(attempt, fixture.localSendAttempts[0], "Only an exact retry may recover an uncertain send");
      }
    }
    if (testCase.route === "teacher") {
      assert.deepEqual([policy.profileId, policy.available, policy.enabled, policy.dailyLimit, policy.usedToday],
        [reviewProfileIds[0], true, true, 2, 0]);
      fixture.preferences.get(policy.profileId).latestAttempt = { startedAt: routingTime, status: "completed",
        inputTokens: reviewResponse.inputTokens, outputTokens: reviewResponse.outputTokens };
    } else {
      assert.equal(policy.enabled, testCase.policyEnabled ?? false);
      assert.equal(policy.available, testCase.reason !== "disconnected");
    }
    turn = routingTurn(testCase, routingCases.indexOf(testCase), (previous?.turns.length ?? 0) + 1);
    eventType = testCase.route === "memory" ? "turn.output_received" : "turn.run_bound";
  } else {
    testCase = routingCases.find(({ message }) => message === lastTurn.userMessage.text);
    assert.ok(testCase && lastTurn.runBinding && ["approve-turn", "execute-turn"].includes(action));
    assert.deepEqual(body, { action, expectedRevision: previous.revision,
      approvalScopeHash: lastTurn.runBinding.approvalScopeHash, acknowledgement: true });
    if (action === "approve-turn") {
      assert.equal(previous.state, "awaiting_approval");
      turn = { ...lastTurn, state: "approved" };
      eventType = "turn.approved";
    } else {
      assert.equal(previous.state, "approved");
      turn = { ...lastTurn, state: "succeeded", assistantMessage: routingReply(testCase), brainRouting: { ...lastTurn.brainRouting,
        resultOrigin: testCase.route === "teacher" ? "brain-teacher-guided-local" : "ollama-local" } };
      eventType = "turn.output_received";
    }
  }
  fixture.chatRequests.push(action);
  const conversationId = previous?.conversationId ?? routingId(700 + routingCases.indexOf(testCase));
  const conversation = updateRoutingConversation(previous, conversationId, previous?.title ?? testCase.title, turn, eventType);
  fixture.conversations.set(conversationId, conversation);
  return accept({ conversation, replayed: false, responseStatus }, responseStatus);
}

async function serveReviewAccounts(request, response, status) {
  if (request.method === "GET") return fixtureResponse(response, { ok: true, result: status });
  const body = await readFixtureJson(request);
  accountRequests.push(body);
  if (body.action === "begin") {
    assert.deepEqual(body, { action: "begin", ...(body.profileId && { profileId: body.profileId }) });
    if (body.profileId) assert.ok(reviewProfileIds.includes(body.profileId));
    return fixtureResponse(response, { ok: true, result: {
      action: "begin", authorizationUrl: fixtureAuthorizationUrl, expiresAt: "2026-12-31T12:00:00.000Z",
    } });
  }
  assert.ok(["disconnect", "refresh", "select"].includes(body.action));
  const profile = status.profiles.find((candidate) => candidate.profileId === body.profileId);
  assert.ok(profile);
  assert.deepEqual(body, {
    action: body.action, profileId: body.profileId,
    ...(body.action === "disconnect" && { confirm: true }),
  });
  if (body.action === "select") {
    status.activeProfileId = profile.profileId;
    for (const item of status.profiles) item.active = item === profile;
  }
  if (body.action === "disconnect") {
    profile.connected = profile.planUsageEnabled = profile.active = false;
    if (status.activeProfileId === profile.profileId) status.activeProfileId = null;
  }
  return fixtureResponse(response, { ok: true, result: {
    action: body.action, status, ...(body.action === "disconnect" && { revocationConfirmed: true }),
  } });
}

async function serveReview(request, response, fixture) {
  const body = await readFixtureJson(request);
  const expectedProfile = fixture.expectedProfile;
  reviewRequests.push({ action: body.action, profileId: body.profileId });
  if (body.action === "models") {
    assert.deepEqual(body, { action: "models", profileId: expectedProfile });
    return fixtureResponse(response, { ok: true, models: [reviewModel] });
  }
  assert.equal(body.action, "review");
  const { requestId, ...packet } = body;
  assert.match(requestId, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u);
  assert.deepEqual(packet, {
    action: "review", profileId: expectedProfile, model: reviewModel.id,
    question: reviewQuestion, evidence: reviewEvidence, confirmed: true,
  });
  reviewAttemptIds.push(requestId);
  if (fixture.rejectReviewOnce) {
    fixture.rejectReviewOnce = false;
    return fixtureResponse(response, { ok: false, error: { code: "fixture_unavailable", message: missedReview } }, 503);
  }
  return fixtureResponse(response, { ok: true, review: reviewResponse });
}

async function serveVerifiedLesson(request, response, expectedProfile) {
  const body = await readFixtureJson(request);
  lessonRequests.push(body);
  assert.deepEqual(body, { profileId: expectedProfile, reviewId: reviewResponse.id, ...verifiedLesson });
  return fixtureResponse(response, { ok: true, result: { lessonId: "fixture-lesson", replayed: false } }, 201);
}

async function until(label, read, timeout = 10000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await read();
    if (result) return result;
    await delay(60);
  } while (Date.now() < deadline);
  assert.fail(`Timed out waiting for ${label}`);
}

async function openProtocol(url) {
  const socket = new WebSocket(url);
  await once(socket, "open");
  let nextId = 0;
  const pending = new Map();
  const listeners = new Map();
  socket.addEventListener("message", ({ data }) => {
    const packet = JSON.parse(data);
    if (!packet.id) {
      listeners.get(packet.method)?.(packet.params);
      return;
    }
    const request = pending.get(packet.id);
    pending.delete(packet.id);
    if (packet.error) request?.reject(new Error(packet.error.message));
    else request?.resolve(packet.result);
  });
  return {
    on: (name, callback) => listeners.set(name, callback),
    close: () => socket.close(),
    send(method, params) {
      const id = ++nextId;
      const request = Promise.withResolvers();
      pending.set(id, request);
      socket.send(JSON.stringify({ id, method, params }));
      return request.promise;
    },
  };
}

async function evaluatePage(page, expression) {
  const response = await page.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (response.exceptionDetails) throw new Error(response.result.description);
  return response.result.value;
}

async function pressKey(page, key, windowsVirtualKeyCode, modifiers = 0) {
  const input = { key, code: key, windowsVirtualKeyCode, modifiers };
  await page.send("Input.dispatchKeyEvent", { ...input, type: "keyDown", ...(key === "Enter" && { text: "\r" }) });
  await page.send("Input.dispatchKeyEvent", { ...input, type: "keyUp" });
}

function reviewControls(page) {
  const evaluate = (expression) => evaluatePage(page, expression);
  const field = (label) => `Array.from(document.querySelectorAll("input, textarea, select"))
    .find(control => control.getAttribute("aria-label") === ${JSON.stringify(label)} ||
      Array.from(control.labels ?? []).some(node => node.textContent.trim().startsWith(${JSON.stringify(label)})))`;
  const action = (label) => `Array.from(document.querySelectorAll("button, summary, a"))
    .find(control => control.textContent.trim() === ${JSON.stringify(label)} && control.getClientRects().length)`;
  const heading = (label) => `Array.from(document.querySelectorAll("h1, h2, h3, h4"))
    .find(node => node.textContent.trim() === ${JSON.stringify(label)})`;
  const activate = async (label) => {
    const control = action(label);
    assert.equal(await evaluate(`(() => {
      const control = ${control};
      if (!control || control.disabled) return false;
      control.focus();
      return document.activeElement === control;
    })()`), true, `${label} is keyboard-focusable`);
    await pressKey(page, "Enter", 13);
  };
  const choose = async (label, value) => {
    assert.equal(await evaluate(`(() => {
      const control = ${field(label)};
      if (!control || control.disabled) return false;
      control.value = ${JSON.stringify(value)};
      if (control.value !== ${JSON.stringify(value)}) return false;
      control.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    })()`), true, `${label} offers the fixture selection`);
  };
  const type = async (label, text, limit) => {
    const control = field(label);
    assert.equal(await evaluate(`(() => {
      const control = ${control};
      if (!control || control.disabled || control.value !== "" || control.maxLength !== ${limit}) return false;
      control.focus();
      return document.activeElement === control;
    })()`), true, `${label} starts empty and accepts at most ${limit} characters`);
    await page.send("Input.insertText", { text });
    assert.equal(await evaluate(`(${control}).value`), text, `${label} preserves exactly typed text`);
  };
  const checkLimit = async (label, limit) => {
    const control = field(label);
    await evaluate(`(${control}).focus()`);
    await page.send("Input.insertText", { text: "x".repeat(limit + 1) });
    assert.equal(await evaluate(`(${control}).value.length`), limit, `${label} rejects characters past its limit`);
    await evaluate(`(${control}).select()`);
    await pressKey(page, "Backspace", 8);
    assert.equal(await evaluate(`(${control}).value`), "", `${label} can be cleared before the fixture text`);
  };
  return { evaluate, field, action, heading, activate, choose, type, checkLimit };
}

async function sendFixtureReview(controls, profileId, startingRequestCount) {
  const { evaluate, field, heading, choose, activate } = controls;
  await until("fixture review model choice", () => evaluate(`Boolean((${field("Review model")})?.querySelector(
    ${JSON.stringify(`option[value="${reviewModel.id}"]`)}))`));
  assert.equal(await evaluate(`(${field("Review model")}).value`), "", "The account's model is not selected automatically");
  assert.deepEqual(reviewRequests.slice(startingRequestCount), [{ action: "models", profileId }]);
  await choose("Review model", reviewModel.id);
  assert.deepEqual(reviewRequests.slice(startingRequestCount), [{ action: "models", profileId }],
    "Selecting the model does not send the preview");
  const attemptStart = reviewAttemptIds.length;
  const requests = [{ action: "models", profileId }, { action: "review", profileId }];
  await activate("Send for review");
  await until("review error returned by the disposable fixture", () =>
    evaluate(`Array.from(document.querySelectorAll('[role="alert"]')).some(node => node.textContent === ${JSON.stringify(missedReview)})`));
  assert.deepEqual(reviewRequests.slice(startingRequestCount), requests, "The failed send does not trigger an automatic retry");
  await activate("Send for review");
  await until("fixture review response", () => evaluate(`(() => {
    const title = ${heading("Review response")};
    return Boolean(title?.closest("section")?.textContent.includes(${JSON.stringify(reviewResponse.text)}));
  })()`));
  assert.equal(await evaluate('Boolean(document.querySelector("#fixture-review-markup"))'), false, "The response displays HTML-shaped text literally");
  assert.deepEqual(reviewRequests.slice(startingRequestCount), [...requests, { action: "review", profileId }]);
  assert.equal(reviewAttemptIds.length, attemptStart + 2);
  assert.equal(reviewAttemptIds[attemptStart], reviewAttemptIds.at(-1), "The explicit retry reuses its request UUID");
}

async function saveFixtureLesson(controls) {
  const { evaluate, action, activate, type } = controls;
  const before = lessonRequests.length;
  await activate("Save a verified lesson");
  await type("Decision or correction", verifiedLesson.decision, 480);
  await type("Check reference", verifiedLesson.evidence, 480);
  await type("What worked", verifiedLesson.worked, 480);
  await type("What failed", verifiedLesson.failed, 480);
  assert.equal(lessonRequests.length, before, "The reviewer and form preparation do not save a lesson");
  await activate("Save verified lesson");
  await until("explicit verified lesson save", () => evaluate(`document.body.textContent.includes("Lesson saved to Brain.") &&
    (${action("Open Brain")})?.getAttribute("href") === "/brain"`));
  assert.equal(lessonRequests.length, before + 1);
}

async function probeChatbotReview(page, origin, fixture) {
  const controls = reviewControls(page);
  const { evaluate, field, action, heading, type, choose, activate, checkLimit } = controls;
  const [work, personal] = reviewProfileIds;
  const accountReady = `Boolean((${field("Review account")})?.querySelector(${JSON.stringify(`option[value="${work}"]`)}))`;
  const previewMatches = `(() => {
    const preview = (${heading("Review preview")})?.closest("section");
    const paragraphs = Array.from(preview?.querySelectorAll("pre") ?? [], node => node.textContent);
    return paragraphs.includes(${JSON.stringify(reviewQuestion)}) && paragraphs.includes(${JSON.stringify(reviewEvidence)});
  })()`;
  const draftMatches = `(${field("Question")})?.value === ${JSON.stringify(reviewQuestion)} &&
    (${field("Evidence")})?.value === ${JSON.stringify(reviewEvidence)}`;
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async (text) => { window.fixtureClipboardText = text; },
    }});
    window.open = (url) => {
      if (String(url) === ${JSON.stringify(fixtureAuthorizationUrl)}) window.fixtureAuthorizationUrl = String(url);
      else window.fixtureUnexpectedPopup = true;
      return null;
    };
  ` });
  for (const width of [1280, 390]) {
    fixture.status = reviewAccountState();
    fixture.expectedProfile = work;
    fixture.rejectReviewOnce = true;
    const accountStart = accountRequests.length;
    const reviewStart = reviewRequests.length;
    const authorizationStart = authorizationRequests.length;
    await page.send("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: width < 600 });
    await page.send("Page.navigate", { url: `${origin}${reviewRoute}?fixture-width=${width}` });
    await until("review route account options", () => evaluate(`location.pathname === ${JSON.stringify(reviewRoute)} &&
      location.search === "?fixture-width=${width}" && ${accountReady}`).catch(() => false), 90000);
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    assert.equal(await evaluate(`(${field("Review account")}).value`), "", "Review always asks for an explicit account choice");
    await checkLimit("Question", 600);
    await checkLimit("Evidence", 1200);
    await type("Question", reviewQuestion, 600);
    await type("Evidence", reviewEvidence, 1200);
    assert.equal(await evaluate(`Boolean(${action("Send for review")})`), false, "Sending requires a preview");
    await activate("Preview review");
    await until("exact focused review preview", () => evaluate(`document.activeElement === (${heading("Review preview")}) && ${previewMatches}`));
    assert.equal(await evaluate(`(${action("Send for review")})?.disabled`), true, "Sending requires an explicit account");
    await activate("Copy for AI Software Control");
    await until("exact copy for AI Software Control", () => evaluate(`window.fixtureClipboardText === ${JSON.stringify(reviewCopy)}`));
    assert.equal(reviewRequests.length, reviewStart, "The default account alone does not trigger a model list");
    assert.equal(accountRequests.length, accountStart, "Preparing a copy does not select or connect an account");
    await choose("Review account", work);
    await sendFixtureReview(controls, work, reviewStart);
    assert.deepEqual(accountRequests.slice(accountStart), [{ action: "select", profileId: work }]);
    await saveFixtureLesson(controls);

    fixture.expectedProfile = personal;
    await choose("Review account", personal);
    await until("second explicit account's model list", async () =>
      reviewRequests.slice(reviewStart).some(request => request.action === "models" && request.profileId === personal) &&
      evaluate(`Boolean((${field("Review model")})?.querySelector(${JSON.stringify(`option[value="${reviewModel.id}"]`)}))`));
    assert.equal(await evaluate(`Boolean(${heading("Review response")})`), false, "Changing accounts clears the previous response");
    assert.equal(await evaluate(`(${field("Review model")})?.value`), "", "Changing accounts clears the selected model");
    assert.deepEqual(reviewRequests.slice(reviewStart), [
      { action: "models", profileId: work },
      { action: "review", profileId: work },
      { action: "review", profileId: work },
      { action: "models", profileId: personal },
    ]);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), true,
      `Review fits its ${width}px viewport`);

    const beforeDisconnect = accountRequests.length;
    await activate("Disconnect");
    await until("explicit disconnect confirmation", () => evaluate(`Boolean(${action("Confirm disconnect")})`));
    assert.equal(accountRequests.length, beforeDisconnect, "Opening the confirmation does not disconnect the account");
    await activate("Confirm disconnect");
    await until("explicit account disconnection", () =>
      accountRequests.slice(accountStart).some(request => request.action === "disconnect" && request.profileId === personal));
    assert.equal(fixture.status.profiles.find(profile => profile.profileId === personal).connected, false);

    await until("sign-in available after disconnect", () => evaluate(`Boolean((${action("Continue with ChatGPT")}) &&
      !(${action("Continue with ChatGPT")}).disabled)`));
    const beforeSignIn = accountRequests.length;
    const beforeSignInReview = reviewRequests.length;
    await evaluate(`(() => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (this === window.sessionStorage && key === "jarvis.expert-review.sign-in-draft") {
          throw new DOMException("Blocked by the disposable fixture", "SecurityError");
        }
        setItem.call(this, key, value);
      };
      window.restoreFixtureStorage = () => { Storage.prototype.setItem = setItem; };
    })()`);
    try {
      await activate("Continue with ChatGPT");
      await until("safe blocked-storage explanation", () => evaluate(
        `Array.from(document.querySelectorAll('[role="alert"]')).some(node =>
          node.textContent.includes("Your text is still here. Use Copy for AI Software Control"))`
      ));
      assert.equal(await evaluate(`${draftMatches} && ${previewMatches}`), true, "A blocked storage write keeps the draft and preview");
      assert.equal(accountRequests.length, beforeSignIn, "A blocked storage write stops the account begin request");
      assert.equal(authorizationRequests.length, authorizationStart, "A blocked storage write stops sign-in navigation");
      await evaluate("delete window.fixtureClipboardText");
      await activate("Copy for AI Software Control");
      await until("exact copy when storage is blocked", () => evaluate(`window.fixtureClipboardText === ${JSON.stringify(reviewCopy)}`));
      assert.equal(reviewRequests.length, beforeSignInReview, "Copying the retained draft does not send it");
    } finally {
      await evaluate("window.restoreFixtureStorage()");
    }

    await activate("Continue with ChatGPT");
    await until("exact draft and preview after cancelled sign-in", () => evaluate(
      `location.pathname === ${JSON.stringify(reviewRoute)} && location.search === "?chatgpt=cancelled" &&
        ${accountReady} && document.body.textContent.includes("Sign-in was cancelled.") &&
        ${draftMatches} && ${previewMatches}`
    ).catch(() => false));
    assert.deepEqual(accountRequests.slice(beforeSignIn), [{ action: "begin", profileId: personal }]);
    assert.equal(authorizationRequests.length, authorizationStart + 1);
    assert.equal(await evaluate(`(${field("Review account")}).value === "" &&
      (${field("Review model")}).value === "" && (${action("Send for review")})?.disabled`), true,
      "Returning from sign-in does not select an account, model or review automatically");
    assert.equal(reviewRequests.length, beforeSignInReview);

    await page.send("Page.reload");
    await until("sign-in draft consumed after reload", () => evaluate(
      `location.search === "?chatgpt=cancelled" && ${accountReady} &&
        (${field("Question")})?.value === "" && (${field("Evidence")})?.value === "" &&
        !(${heading("Review preview")})`
    ).catch(() => false));
    assert.equal(reviewRequests.length, beforeSignInReview, "Reloading a consumed handoff does not send or load models");
    console.log(`Chatbot review passed at ${width}px with offline sign-in, account, review, clipboard, and Brain fixtures.`);
  }
}

async function probeReviewHandoff(page, origin) {
  const { evaluate, field, action, activate } = reviewControls(page);
  const composer = 'document.querySelector("#jarvis-chat-composer")';
  const question = field("Question");
  const evidence = field("Evidence");
  const account = field("Review account");
  const handoffAction = action("Open in expert review");
  for (const width of [1280, 390]) {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: width < 600 });
    await page.send("Page.navigate", { url: `${origin}/jarvis?handoff-fixture=${width}` });
    await until(`Jarvis composer ready at ${width}px`, () => evaluate(`location.pathname === "/jarvis" &&
      location.search === "?handoff-fixture=${width}" && Boolean(${composer} && !${composer}.disabled)`).catch(() => false), 90000);
    assert.equal(await evaluate(`!(${handoffAction}) || (${handoffAction}).disabled`), true, "A blank draft cannot be handed off");
    await evaluate(`${composer}.focus()`);
    await page.send("Input.insertText", { text: "x".repeat(601) });
    assert.equal(await evaluate(`${composer}.value.length`), 601);
    assert.equal(await evaluate(`(() => {
      const button = ${handoffAction};
      const help = document.getElementById(button?.getAttribute("aria-describedby"));
      return Boolean(button?.disabled && help?.textContent.includes("Expert review accepts up to 600 characters."));
    })()`), true, "The handoff explains why it cannot transfer a draft over 600 characters");
    await evaluate(`${composer}.select()`);
    await pressKey(page, "Backspace", 8);
    await page.send("Input.insertText", { text: handoffQuestion });
    assert.equal(await evaluate(`${composer}.value`), handoffQuestion);
    await evaluate(`${composer}.setSelectionRange(3, 12)`);
    await activate("Open in expert review");
    await until(`draft handed to review at ${width}px`, () => evaluate(`location.pathname === ${JSON.stringify(reviewRoute)} &&
      (${question})?.value === ${JSON.stringify(handoffQuestion)}`).catch(() => false), 90000);
    assert.equal(await evaluate(`(${evidence}).value`), "", "The handoff does not attach evidence");
    assert.equal(await evaluate(`(${account}).value`), "", "The handoff does not select a review account");
    assert.equal(await evaluate(`Boolean(${action("Send for review")})`), false, "The handoff leaves preview and sending explicit");
    assert.deepEqual(reviewRequests, [], "The handoff does not send a review or load models");
    assert.deepEqual(accountRequests, [], "The handoff does not perform an account action");

    await page.send("Page.reload");
    await until(`consumed handoff stays cleared at ${width}px`, () => evaluate(`location.pathname === ${JSON.stringify(reviewRoute)} &&
      Boolean((${account})?.querySelector(${JSON.stringify(`option[value="${reviewProfileIds[0]}"]`)})) &&
      (${question})?.value === "" && (${evidence})?.value === ""`).catch(() => false));
    assert.deepEqual(reviewRequests, []);
    console.log(`Jarvis composer review handoff passed at ${width}px.`);
  }
}

function browserMetrics(selector) {
  const heading = document.querySelector(selector);
  const lead = heading.parentElement.querySelector("p") || document.querySelector("main p");
  const visible = (node) => node && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden";
  const mobile = document.querySelector("[data-codexforge-shell-mobile-nav]");
  const mobileSummary = mobile?.querySelector(":scope > summary");
  if (visible(mobileSummary)) mobile.open = true;
  const nav = Array.from(document.querySelectorAll("nav a[href]")).filter(visible);
  const navigationLink = nav.find((node) => ["/", "/jarvis"].includes(node.getAttribute("href"))) || nav[0];
  const primaryLinks = Array.from(document.querySelectorAll(
    "[data-codexforge-sidebar] nav a[data-codexforge-primary-product-area], [data-codexforge-shell-mobile-nav] nav > a[href]"
  )).filter(visible);
  const sharedNavLink = primaryLinks[0];
  const focus = document.activeElement;

  const parseColor = (value) => {
    const parts = value.match(/[\d.]+/g)?.map(Number);
    return parts && parts.length >= 3 ? [...parts.slice(0, 3), parts[3] ?? 1] : null;
  };
  const blend = (over, under) => over.slice(0, 3).map((component, index) =>
    component * over[3] + under[index] * (1 - over[3]));
  const luminance = (color) => color.slice(0, 3).map((component) => {
    const value = component / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const contrast = (node, foreground) => {
    const color = parseColor(foreground);
    const layers = [];
    for (let parent = node; color && parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      const background = parseColor(style.backgroundColor);
      if (!background || style.backgroundImage !== "none") return null;
      if (background[3] !== 1) {
        layers.push(background);
        continue;
      }
      const surface = layers.reduceRight((under, over) => blend(over, under), background);
      const light = [luminance(blend(color, surface)), luminance(surface)].sort((a, b) => b - a);
      return Number(((light[0] + 0.05) / (light[1] + 0.05)).toFixed(2));
    }
    return null;
  };
  const measure = (node) => {
    if (!visible(node)) return null;
    const style = getComputedStyle(node);
    const { left, right, width, height } = node.getBoundingClientRect();
    const text = document.createRange();
    text.selectNodeContents(node);
    const textRects = Array.from(text.getClientRects());
    const textFits = textRects.every((rect) => rect.left >= left - 1 && rect.right <= right + 1);
    return {
      text: node.textContent.trim().replace(/\s+/g, " ").slice(0, 110),
      size: Number.parseFloat(style.fontSize), line: style.lineHeight, color: style.color,
      contrast: contrast(node, style.color), width: Math.round(width), height: Math.round(height),
      fits: left >= -1 && right <= document.documentElement.clientWidth + 1 && textFits,
    };
  };
  const focusStyle = focus && getComputedStyle(focus);
  const topbar = document.querySelector("[data-codexforge-topbar]");
  const breadcrumb = topbar?.querySelector("[data-codexforge-shell-breadcrumbs]");
  const currentCrumb = breadcrumb?.querySelector('[aria-current="page"]');
  const paletteTrigger = topbar?.querySelector("[data-codexforge-command-palette-trigger]");
  const workspace = document.querySelector('[aria-label="Current workspace"]');
  const primaryMeasurements = primaryLinks.map((link) => {
    const target = measure(link);
    const label = measure(link.querySelector("span") || link);
    return { href: link.getAttribute("href"), size: label.size, height: target.height, fits: label.fits && target.fits };
  });
  return {
    width: window.innerWidth, clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    body: { size: Number.parseFloat(getComputedStyle(document.body).fontSize), line: getComputedStyle(document.body).lineHeight },
    heading: measure(heading), lead: measure(lead),
    nav: measure(navigationLink), links: nav.length,
    workspace: workspace?.textContent.trim().replace(/\s+/g, " ") || null,
    shared: topbar && {
      target: measure(sharedNavLink), label: measure(sharedNavLink?.querySelector("span") || sharedNavLink),
      summary: measure(mobileSummary), subtitle: measure(topbar.querySelector(":scope > div > p")),
      breadcrumb: measure(currentCrumb),
      currentCrumb: currentCrumb?.textContent.trim() || null,
      activePrimary: primaryLinks.filter((link) => link.getAttribute("aria-current") === "page")
        .map((link) => link.getAttribute("href")),
      primaryCount: primaryMeasurements.length,
      minimumPrimarySize: Math.min(...primaryMeasurements.map((value) => value.size)),
      minimumPrimaryHeight: Math.min(...primaryMeasurements.map((value) => value.height)),
      nonFittingPrimary: primaryMeasurements.filter((value) => !value.fits).map((value) => value.href),
      paletteTrigger: measure(paletteTrigger), paletteTriggerLabel: measure(paletteTrigger?.querySelector("span")),
      paletteSearch: measure(document.querySelector("[data-codexforge-command-palette-search-box]")),
    },
    focus: focusStyle && {
      element: focus.tagName.toLowerCase(), label: focus.getAttribute("aria-label") || focus.textContent.trim().slice(0, 56),
      visible: focus.matches(":focus-visible"), outline: Number.parseFloat(focusStyle.outlineWidth),
      color: focusStyle.outlineColor, style: focusStyle.outlineStyle,
      skip: focus.hasAttribute("data-codexforge-skip-link"),
    },
  };
}

async function probe(page, origin, route, selector) {
  const evaluate = (expression) => evaluatePage(page, expression);
  for (const width of widths) {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: width < 600 });
    const query = `?readability-width=${width}`;
    await page.send("Page.navigate", { url: `${origin}${route}${query}` });
    await until(route, () => evaluate(`location.pathname === ${JSON.stringify(route)} && location.search === ${JSON.stringify(query)} &&
      document.readyState === "complete" && Boolean(document.querySelector(${JSON.stringify(selector)}))`)
      .catch(() => false), 90000);
    await evaluate(`document.activeElement.blur(); window.scrollTo(0, 0);
      new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));`);
    await pressKey(page, "Tab", 9);
    const metrics = await evaluate(`(${browserMetrics.toString()})(${JSON.stringify(selector)})`);
    if (metrics.shared && route === "/jarvis") {
      await pressKey(page, "k", 75, 2);
      await until("command palette search focus", () => evaluate('document.activeElement.hasAttribute("data-codexforge-command-palette-search-box")'));
      metrics.shared.paletteSearch = await evaluate(`(${browserMetrics.toString()})(${JSON.stringify(selector)}).shared.paletteSearch`);
      await pressKey(page, "Escape", 27);
      await until("command palette close", () => evaluate('!document.querySelector("[data-codexforge-command-palette-overlay]")'));
    }
    console.log(JSON.stringify({ phase: baseline ? "baseline" : "checked", route, ...metrics }));
    assert.equal(metrics.width, width, `${route} viewport`);
    assert.ok(metrics.heading?.text && metrics.links > 0, `${route} heading and visible navigation`);
    assert.equal(Boolean(metrics.shared), route !== "/work-assistant", `${route} expected shell coverage`);
    if (route === "/" || route === "/files") {
      assert.match(metrics.workspace || "", /\b1 bounded project file\b/, `${route} uses the disposable workspace file`);
    }
    if (baseline) continue;
    assert.ok(metrics.focus?.visible && metrics.focus.outline >= 2 && metrics.focus.style !== "none",
      `${route} ${width}px keyboard focus ring`);
    assert.ok(metrics.body.size >= 16 && Number.parseFloat(metrics.body.line) >= metrics.body.size * 1.54,
      `${route} ${width}px base type`);
    if (metrics.shared) {
      const { summary, subtitle, paletteTrigger, paletteSearch, activePrimary, currentCrumb,
        primaryCount, minimumPrimarySize, minimumPrimaryHeight, nonFittingPrimary } = metrics.shared;
      assert.ok(primaryCount > 0 && minimumPrimarySize >= 15 && minimumPrimaryHeight >= 44,
        `${route} ${width}px primary labels and targets (${minimumPrimarySize}px type, ${minimumPrimaryHeight}px target)`);
      assert.deepEqual(nonFittingPrimary, [], `${route} ${width}px primary product navigation wraps and fits`);
      if (primaryRoutes.has(route)) assert.deepEqual(activePrimary, [route], `${route} ${width}px current primary link`);
      if (breadcrumbLabels.has(route)) assert.equal(currentCrumb, breadcrumbLabels.get(route), `${route} ${width}px current breadcrumb`);
      if (width < 600) assert.ok(summary?.height >= 44 && summary.size >= 15, `${route} ${width}px mobile disclosure`);
      assert.ok(subtitle?.size >= 15 && subtitle.fits, `${route} ${width}px topbar supporting copy`);
      assert.ok(paletteTrigger?.height >= 44, `${route} ${width}px palette trigger`);
      if (route === "/jarvis") assert.ok(paletteSearch?.size >= 16 && paletteSearch.height >= 44, `${width}px palette search`);
      assert.ok(metrics.focus.skip, `${route} ${width}px first Tab finds the skip link`);
      await evaluate('document.querySelector("[data-codexforge-skip-link]").focus()');
      await pressKey(page, "Enter", 13);
      await until("skip link moves focus", () => evaluate('document.activeElement.id === "codexforge-page-content"'));
    }
  }
}

async function probeBrainEvidence(page, origin) {
  const evaluate = (expression) => evaluatePage(page, expression);
  const panel = 'document.querySelector("[aria-labelledby=project-memory-heading]")';
  const report = `${panel}.querySelector('dl[aria-label="Source for the listed outcomes"]')`;
  const summary = `${panel}.querySelector('[aria-label="Reported outcomes for this decision"]')`;
  const buttonNamed = (scope, text) =>
    `Array.from(${scope}.querySelectorAll("button")).find(button => button.textContent.trim().startsWith(${JSON.stringify(text)}))`;
  const works = [
    { name: "Decision map", list: "Linked outcomes", clauseText: passingText, clause: 0 },
    { name: "List", list: "Recorded outcomes for this decision", clauseText: failingText, clause: 1 },
  ];
  const activate = async (expression) => {
    assert.equal(await evaluate(`(() => {
      const button = ${expression};
      if (!button || button.disabled) return false;
      button.focus();
      return document.activeElement === button;
    })()`), true, "The fixture's selected action is keyboard-focusable");
    await pressKey(page, "Enter", 13);
  };

  for (const width of widths) {
    let expectedReportReads = reportRequests.length;
    await page.send("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: width < 600 });
    await page.send("Page.navigate", { url: `${origin}/brain?evidence-width=${width}` });
    await until(`Brain page at ${width}px`, () => evaluate(`location.pathname === "/brain" &&
      location.search === "?evidence-width=${width}" &&
      ${panel}?.textContent.includes(${JSON.stringify(decisionText)})`).catch(() => false), 90000);
    assert.equal(await evaluate("window.innerWidth"), width);
    for (const { name, list, clauseText, clause } of works) {
      const viewControl = buttonNamed(`${panel}.querySelector('[aria-label="Project memory view"]')`, name);
      if (name === "List") await activate(viewControl);
      const outcomes = `${panel}.querySelector(${JSON.stringify(`ul[aria-label="${list}"]`)})`;
      await until(`Brain ${name} outcomes`, () => evaluate(`Boolean(${outcomes})`));
      const evidence = await evaluate(`(() => {
        const outcomeList = ${outcomes};
        const receipt = ${report};
        const code = receipt?.querySelector("code");
        const frame = receipt?.getBoundingClientRect();
        const range = document.createRange();
        if (code) range.selectNodeContents(code);
        const rects = Array.from(range.getClientRects());
        return {
          summary: ${summary}?.textContent.trim(),
          outcomes: Array.from(outcomeList.children, (item) => ({
            kind: item.querySelector("strong")?.textContent.trim(), text: item.querySelector("p")?.textContent.trim()
          })),
          disclosuresOpen: outcomeList.querySelectorAll('button[aria-expanded="true"]').length,
          receipts: ${panel}.querySelectorAll('dl[aria-label="Source for the listed outcomes"]').length,
          receiptLabel: receipt?.querySelector("dt")?.textContent.trim() || null,
          reportId: code?.textContent || null,
          followsOutcomes: Boolean(receipt && (outcomeList.compareDocumentPosition(receipt) & Node.DOCUMENT_POSITION_FOLLOWING)),
          lines: new Set(rects.map((rect) => Math.round(rect.top))).size,
          fits: Boolean(frame && rects.length && rects.every((rect) =>
            rect.left >= frame.left - 1 && rect.right <= Math.min(frame.right, document.documentElement.clientWidth) + 1)),
        };
      })()`);
      const scope = `${width}px ${name}`;
      assert.equal(evidence.summary, "1 passing check and 1 failing check from 1 report", scope);
      assert.deepEqual(evidence.outcomes.sort((a, b) => a.kind.localeCompare(b.kind)), [
        { kind: "Didn’t work", text: failingText },
        { kind: "Worked", text: passingText },
      ], scope);
      assert.equal(evidence.disclosuresOpen, 0, `${scope} sources start closed`);
      assert.equal(evidence.receipts, 1, `${scope} shows one shared source before opening a report`);
      assert.equal(evidence.receiptLabel, "Shared source report", scope);
      assert.equal(evidence.reportId, brainReport, `${scope} shows the full exact report ID`);
      assert.ok(evidence.followsOutcomes && evidence.fits, `${scope} receipt sits below the outcomes and fits`);
      if (width < 600) assert.ok(evidence.lines > 1, `${scope} wraps the long ID inside its card`);
      assert.equal(reportRequests.length, expectedReportReads, `${scope} shows the ID before fetching any original source`);

      const item = `Array.from(${outcomes}.children).find(item => item.textContent.includes(${JSON.stringify(clauseText)}))`;
      const readsBefore = reportRequests.length;
      await activate(buttonNamed(item, "Read source"));
      const sourceState = `(() => {
        const outcome = ${item};
        return {
          message: outcome.querySelector("blockquote")?.textContent || null,
          notes: Array.from(outcome.querySelectorAll("small"), note => note.textContent.trim()),
          actions: Array.from(outcome.querySelectorAll("button"), button => button.textContent.trim()),
          status: outcome.querySelector('[role="status"]')?.textContent || null,
        };
      })()`;
      await until(`${scope} original report`, async () => {
        const source = await evaluate(sourceState);
        if (source.status) assert.fail(`${scope} source reported ${source.status}`);
        return source.message;
      }).catch(async (error) => {
        assert.fail(`${error.message}. Source: ${JSON.stringify(await evaluate(sourceState))}. Reads: ${JSON.stringify(reportRequests.slice(readsBefore))}`);
      });
      const source = await evaluate(sourceState);
      assert.equal(source.message, originalReport, `${scope} shows the full original mixed report`);
      assert.ok(source.notes.includes(`Report ID · ${brainReport}`), `${scope} opens the same full report ID`);
      assert.deepEqual(reportRequests.slice(readsBefore), [`${brainReport}:${clause}`], `${scope} fetches only the requested clause source`);
      expectedReportReads += 1;
      assert.equal(await evaluate(`Boolean(${buttonNamed(item, "Keep local copy")})`), true, `${scope} keeps the existing local copy action`);
      await activate(buttonNamed(item, "Hide source"));
      await until(`${scope} report closes`, () => evaluate(`!(${item}).querySelector("blockquote") &&
        Boolean(${buttonNamed(item, "Read source")}) && ${report}.querySelector("code").textContent === ${JSON.stringify(brainReport)}`));
      console.log(`Brain evidence passed at ${scope}, one shared report ID on ${evidence.lines} line(s).`);
    }
  }
}

async function probeAutomaticBrainRouting(page, origin, setFixture) {
  const { evaluate, action, field, choose } = reviewControls(page);
  const settings = 'document.querySelector(\'[aria-label="Brain routing"]\')';
  const composer = 'document.querySelector("#jarvis-chat-composer")';
  const consent = field("Allow Brain to ask ChatGPT");
  const keepLocal = field("Keep this message local");
  const history = 'document.querySelector("#jarvis-chat-history-title")';
  const transcript = 'document.querySelector(\'[role="log"][aria-label="Messages"]\')';
  const chatTitle = 'document.querySelector("#jarvis-chat-lifecycle-title")';
  const quote = JSON.stringify;
  const names = { memory: "Brain memory", local: "Local model", teacher: "Local model with ChatGPT guidance" };
  const [memory, disabled, teacher, disconnected, busy, localCreate, localAppend] = routingCases;
  const [workProfileId, personalProfileId] = reviewProfileIds;

  for (const [width, height] of [[1280, 800], [390, 844]]) {
    const touch = width < 600;
    const fixture = newRoutingFixture();
    setFixture(fixture);
    const check = async (description, expression) => {
      try {
        return await until(`${width}px automatic routing: ${description}`, () => evaluate(expression));
      } catch (error) {
        if (touch) console.error("Touch fixture state", await evaluate(`({
          lastTap: window.routingLastTap,
          events: window.routingTapEvents,
          active: document.activeElement?.id || document.activeElement?.tagName,
          title: ${chatTitle}?.textContent.trim(),
          composerDisabled: ${composer}?.disabled,
          scrollY, viewport: { x: visualViewport.offsetLeft, y: visualViewport.offsetTop, scale: visualViewport.scale },
        })`));
        throw error;
      }
    };
    const keyActivate = async (control, label) => {
      assert.equal(await evaluate(`(() => {
        const node = ${control};
        if (!node || node.disabled) return false;
        node.focus();
        return document.activeElement === node;
      })()`), true, `${label} is keyboard-focusable`);
      await pressKey(page, "Enter", 13);
    };
    const pointerActivate = async (control, label) => {
      await check(`${label} is available`, `Boolean((${control}) && !(${control}).disabled)`);
      await evaluate(`(${control}).scrollIntoView({block:"center", inline:"nearest", behavior:"instant"})`);
      await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
      const point = await evaluate(`(() => {
        const node = ${control};
        if (!node || node.disabled) return null;
        const rect = node.getBoundingClientRect(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
        const hit = document.elementFromPoint(x, y);
        return {x, y, hit: hit?.id || hit?.tagName, reached: node.contains(hit)};
      })()`);
      assert.ok(point?.reached, `${label} has a visible target at ${width}px. Hit test: ${quote(point)}`);
      const { x, y } = point;
      if (touch) {
        await evaluate(`(() => {
          window.routingTapWatch?.abort();
          window.routingTapWatch = new AbortController();
          window.routingLastTap = ${quote({ label, ...point })};
          window.routingTapEvents = [];
          for (const type of ["pointerdown", "pointerup", "pointercancel", "touchstart", "touchend", "touchcancel", "click", "focusin", "focusout"]) {
            document.addEventListener(type, (event) => {
              window.routingTapEvents.push({ type, target: event.target.id || event.target.tagName });
            }, { capture: true, passive: true, signal: window.routingTapWatch.signal });
          }
        })()`);
        await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } else {
        for (const type of ["mousePressed", "mouseReleased"]) {
          await page.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
        }
      }
    };
    const activate = (control, label) => touch ? pointerActivate(control, label) : keyActivate(control, label);
    const use = (label) => activate(action(label), label);
    const go = (phase) => page.send("Page.navigate", { url: `${origin}/jarvis?automatic-routing=${width}-${phase}` });
    const ready = (mode, accountLabel) => check(`ready with ${accountLabel ?? "no account"}`, `
      ${settings}?.querySelector('[data-mode=${quote(mode)}]') &&
      ${settings}.textContent.includes(${quote(accountLabel ?? "Connect a ChatGPT account")}) &&
      Boolean(${action("Send")}) && !${composer}.disabled`);
    const openSettings = async () => {
      const details = `(${settings})?.closest("details")`;
      if (await evaluate(`Boolean(${details} && !${details}.open)`)) {
        await activate(`${details}.querySelector("summary")`, "Expand Brain routing settings");
      }
      await check("routing controls visible", `Boolean((${consent})?.getClientRects().length)`);
    };
    const startNewChat = async () => {
      await use("New chat");
      await check("New chat opens and places focus in the composer",
        `${chatTitle}?.textContent.trim() === "New chat" && document.activeElement === ${composer}`);
    };
    const typeMessage = async ({ message }, alreadyFocused = false) => {
      assert.equal(await evaluate(`${composer}.value`), "");
      if (!alreadyFocused) {
        if (touch) await pointerActivate(composer, "Message Jarvis");
        else await evaluate(`${composer}.focus()`);
      }
      await check("composer receives focus", `document.activeElement === ${composer}`);
      await page.send("Input.insertText", { text: message });
      assert.equal(await evaluate(`${composer}.value`), message);
    };
    const checkKeepLocal = (checked) => check(`the per-message local option is ${checked ? "checked" : "unchecked"}`,
      `(${keepLocal})?.checked === ${checked} && !(${keepLocal}).disabled`);
    const setKeepLocal = async () => {
      await checkKeepLocal(false);
      if (touch) {
        const label = `(${keepLocal}).closest("label")`;
        const height = await evaluate(`(${label})?.getBoundingClientRect().height`);
        assert.ok(height >= 44, `Keep this message local has a ${height}px touch target`);
        await pointerActivate(label, "Keep this message local");
      } else {
        await evaluate(`(${keepLocal}).focus()`);
        await check("local option can receive keyboard focus", `document.activeElement === (${keepLocal})`);
        const space = { key: " ", code: "Space", windowsVirtualKeyCode: 32 };
        await page.send("Input.dispatchKeyEvent", { ...space, type: "keyDown", text: " " });
        await page.send("Input.dispatchKeyEvent", { ...space, type: "keyUp" });
      }
      await checkKeepLocal(true);
    };
    const group = (testCase) => `Array.from(${transcript}?.querySelectorAll('[aria-label="Answer provenance"]') ?? [])
      .find(node => node.querySelector("strong")?.textContent === ${quote(names[testCase.route])} && node.textContent.includes(${quote(testCase.reason)}))`;
    const answer = async (testCase) => {
      await check(`${testCase.route} reply and origin`, `Boolean(${group(testCase)}) &&
        ${transcript}.textContent.includes(${quote(testCase.message)}) &&
        ${transcript}.textContent.includes(${quote(testCase.reply)})`);
      if (testCase.route === "local") {
        assert.equal(await evaluate(`Boolean((${group(testCase)}).querySelector('[aria-label="ChatGPT consultation"]'))`), false);
      }
    };
    const submitDraft = async (viaEnter) => {
      await check("Send available", `Boolean(${action("Send")} && !(${action("Send")}).disabled)`);
      if (viaEnter) {
        await evaluate(`${composer}.focus()`);
        await check("Enter will send from the focused composer", `document.activeElement === ${composer}`);
        await pressKey(page, "Enter", 13);
      } else await use("Send");
    };
    const send = async (testCase, actionName, viaEnter = false) => {
      const before = fixture.chatRequests.length;
      await submitDraft(viaEnter);
      if (testCase.route === "memory") {
        await answer(testCase);
        assert.equal(await evaluate(`Boolean(${action("Approve this run")})`), false);
        assert.deepEqual(fixture.chatRequests.slice(before), [actionName], "Grounded memory needs no provider execution");
        return;
      }
      await check("local run awaits approval", `Boolean(${action("Approve this run")})`);
      assert.deepEqual(fixture.chatRequests.slice(before), [actionName], "Send does not approve or run the local model");
      assert.equal(await evaluate(`Boolean(${action("Execute one response")})`), false);
      await use("Approve this run");
      await check("execute is separate", `Boolean(${action("Execute one response")} && !(${action("Execute one response")}).disabled)`);
      assert.deepEqual(fixture.chatRequests.slice(before), [actionName, "approve-turn"], "Approval does not execute the local run");
      await use("Execute one response");
      await answer(testCase);
      assert.deepEqual(fixture.chatRequests.slice(before), [actionName, "approve-turn", "execute-turn"]);
    };
    const checkGuidance = async () => {
      const origin = `(${group(teacher)})`;
      await check("guidance provenance shows exact model and usage", `(() => {
        const source = ${origin};
        const usage = source?.querySelector('[aria-label="ChatGPT consultation"]');
        return source?.textContent.includes("gpt-oss:20b") && usage?.textContent.includes(${quote(reviewModel.id)}) &&
          [...usage.querySelectorAll("dd")].map(node => node.textContent).join("|") === ${quote([reviewModel.id, "31", "13"].join("|"))};
      })()`);
      const disclosure = `${origin}.querySelector("summary")`;
      await check("guidance starts collapsed", `(${disclosure}).textContent === "Guidance used" && !(${disclosure}).parentElement.open`);
      await activate(disclosure, "Guidance used");
      await check("approved response displays exact guidance", `(${disclosure}).parentElement.open &&
        (${disclosure}).parentElement.querySelector("p").textContent === ${quote(routingGuidance)}`);
    };

    await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: touch });
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: touch });
    await go("connected");
    await until(`${width}px initial policy request`, () => fixture.routingReads.length > 0);
    try {
      // Keep the policy response pending while the mounted page has a chance to issue any parallel fetches.
      await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
      assert.deepEqual(fixture.routingReads, [{ endpoint: "policy", profileId: workProfileId }],
        "Account details are read only after the policy is known");
    } finally {
      fixture.policyLoadGate.resolve();
      fixture.policyLoadGate = null;
    }
    await ready("local-only", "Fixture work account");
    assert.deepEqual(fixture.routingReads, [{ endpoint: "policy", profileId: workProfileId },
      { endpoint: "accounts", status: 409 }, { endpoint: "accounts", status: 200 }],
    "A transient account lock is retried exactly once and restores the label");
    await openSettings();
    assert.equal(await evaluate(`(${consent}).checked`), false);
    assert.equal(await evaluate(`Boolean(${keepLocal})`), false, "An opted-out account needs no per-message override");
    await typeMessage(memory);
    await send(memory, "create");
    await check("composer is ready after the memory answer", `!${composer}.disabled && ${composer}.value === ""`);
    await typeMessage(disabled);
    await send(disabled, "append-turn");
    await startNewChat();
    await typeMessage(teacher, true);
    await openSettings();
    await pointerActivate(consent, "Allow Brain to ask ChatGPT");
    await ready("automatic", "Fixture work account");
    await checkKeepLocal(false);
    const allowance = field("Daily ChatGPT limit");
    await check("initial account allowance is three", `(${allowance}).value === "3"`);
    await choose("Daily ChatGPT limit", "2");
    await use("Save daily allowance");
    await check("updated account allowance is two", `(${allowance}).value === "2" &&
      (${action("Save daily allowance")}).getAttribute("aria-disabled") === "true" &&
      ${settings}.textContent.includes("2 of 2 consultations left today")`);
    assert.equal(await evaluate(`${composer}.value`), teacher.message, "Settings preserve the unsent question");
    assert.deepEqual(fixture.policyRequests, [{ profileId: workProfileId, enabled: true }, { profileId: workProfileId, enabled: true, dailyLimit: 2 }]);
    assert.deepEqual(fixture.chatRequests, ["create", "append-turn", "approve-turn", "execute-turn"], "Changing consent and allowance never sends a chat");
    await send(teacher, "create");
    await checkGuidance();
    await check("only this account used one consultation", `${settings}.textContent.includes("1 of 2 consultations left today")`);

    await startNewChat();
    await typeMessage(localCreate, true);
    const requestsBeforeLocal = fixture.chatRequests.length;
    const preferencesBeforeLocal = [...fixture.policyRequests];
    await setKeepLocal();
    assert.equal(fixture.chatRequests.length, requestsBeforeLocal, "Checking the per-message option does not send the draft");
    await submitDraft(!touch);
    await check("an uncertain local send exposes the actual error", `Array.from(document.querySelectorAll('[role="alert"]'))
      .some(node => node.textContent.includes(${quote(localSendFailure)}))`);
    await check("the policy refresh after the send failed", `${settings}.querySelector('[data-mode="unavailable"]') &&
      ${settings}.querySelector('[role="alert"]')?.textContent === ${quote(localPolicyFailure)}`);
    await checkKeepLocal(true);
    assert.equal(await evaluate(`${composer}.value`), localCreate.message, "A failed attempt retains the exact draft");
    assert.deepEqual(fixture.chatRequests.slice(requestsBeforeLocal), ["create"], "An uncertain send does not retry automatically");
    assert.equal(fixture.localSendAttempts.length, 1);
    assert.equal(await evaluate(`Boolean(${action("Approve this run")})`), false);
    await send(localCreate, "create");
    assert.deepEqual(fixture.localSendAttempts[0], fixture.localSendAttempts[1], "Explicit resend reuses the exact local request and key");
    assert.equal(await evaluate(`${composer}.value === "" && !(${keepLocal})`), true, "The confirmed send clears the per-message option even with no policy");
    fixture.policyUnavailable = false;
    await use("Reload routing setting");
    await ready("automatic", "Fixture work account");
    await checkKeepLocal(false);
    await typeMessage(localAppend);
    await setKeepLocal();
    await send(localAppend, "append-turn", !touch);
    await checkKeepLocal(false);
    assert.equal(await evaluate(`${composer}.value`), "", "Successful send clears the per-message selection and draft");
    assert.deepEqual(fixture.policyRequests, preferencesBeforeLocal, "The per-message option never writes account consent or allowance");
    assert.equal(fixture.localSendAttempts.length, 3, "Two create attempts and one append are the only checked sends");
    await check("checked messages use no additional consultation", `${settings}.textContent.includes("1 of 2 consultations left today")`);

    fixture.accountBusyResponses = Infinity;
    const busyReads = fixture.routingReads.length;
    await go("busy");
    await ready("automatic", "Details unavailable");
    await check("the busy account has a reload action", `Boolean(${action("Reload routing setting")})`);
    assert.deepEqual(fixture.routingReads.slice(busyReads), [{ endpoint: "policy", profileId: workProfileId },
      { endpoint: "accounts", status: 409 }, { endpoint: "accounts", status: 409 }],
    "Persistent lock contention uses only one account-label retry");
    assert.equal(await evaluate(`(${consent}).disabled && !${settings}.textContent.includes("Fixture work account") && !(${allowance})`), true,
      "No identity or editable consent is inferred from a policy whose account label could not be confirmed");
    await startNewChat();
    await typeMessage(busy, true);
    await send(busy, "create");
    await check("the settings stay safely unavailable after sending", `Boolean(${action("Reload routing setting")}) && (${consent}).disabled`);

    fixture.accountBusyResponses = 0;
    fixture.accounts.activeProfileId = personalProfileId;
    for (const profile of fixture.accounts.profiles) profile.active = profile.profileId === personalProfileId;
    await go("personal");
    await ready("local-only", "Fixture personal account");
    await openSettings();
    assert.equal(await evaluate(`(${consent}).checked`), false, "Another connected account stays opted out");
    assert.equal(await evaluate(`Boolean(${keepLocal})`), false, "The per-message option follows the active account's consent");
    await check("personal account retains its own default allowance", `(${allowance}).value === "3"`);

    fixture.accounts.activeProfileId = null;
    for (const profile of fixture.accounts.profiles) profile.active = profile.connected = false;
    const disconnectedReads = fixture.routingReads.length;
    await go("disconnected");
    await ready("local-only", null);
    await openSettings();
    assert.equal(await evaluate(`(${consent}).disabled && !(${consent}).checked`), true, "A disconnected account cannot opt in");
    await startNewChat();
    await typeMessage(disconnected, true);
    await send(disconnected, "create");
    if (await evaluate(`!${history}.parentElement.open`)) await activate(history, "Local history");
    const search = 'document.querySelector("#jarvis-chat-history-search")';
    if (touch) await pointerActivate(search, "Find a local chat");
    else await evaluate(`${search}.focus()`);
    await check("history search receives focus", `document.activeElement === ${search}`);
    await page.send("Input.insertText", { text: teacher.title });
    const results = `${history}.parentElement.querySelectorAll("ol button")`;
    await check("history search finds the original guided conversation", `(${results}).length === 1 && (${results})[0].textContent.includes(${quote(teacher.title)})`);
    await activate(`(${results})[0]`, teacher.title);
    await answer(teacher);
    await checkGuidance();
    const detachedRequests = fixture.routingReads.slice(disconnectedReads);
    assert.ok(detachedRequests.length > 0);
    assert.ok(detachedRequests.every(({ endpoint, profileId }) => endpoint === "policy" && profileId === null),
      "With no policy profile, the account store is never queried");
    assert.deepEqual(fixture.chatRequests, ["create", "append-turn", "approve-turn", "execute-turn", "create", "approve-turn", "execute-turn",
      "create", "create", "approve-turn", "execute-turn", "append-turn", "approve-turn", "execute-turn",
      "create", "approve-turn", "execute-turn", "create", "approve-turn", "execute-turn"],
      "Reloading and using history do not re-route or re-run any saved reply");
    console.log(`Automatic Brain routing passed at ${width}×${height} ${touch ? "emulated touch" : "keyboard"} with disposable memory, local override, guided, and history fixtures.`);
  }
  await page.send("Emulation.setTouchEmulationEnabled", { enabled: false });
}

async function runBrowser(testRoot) {
  process.env.NEXT_TELEMETRY_DISABLED = "1";
  process.env.CI = "1";
  const project = path.join(testRoot, "project");
  const profile = path.join(testRoot, "chrome");
  const server = createServer();
  const blocked = [];
  const reviewFixture = { status: reviewAccountState(), expectedProfile: reviewProfileIds[0] };
  let routingFixture = null;
  let nextApp;
  let browser;
  let page;
  try {
    // Server-side Home and Files searches see only this folder and the disposable fixture file.
    process.chdir(path.join(testRoot, "workspace"));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = server.address().port;
    const origin = `http://127.0.0.1:${port}`;
    nextApp = require("next")({ dev: true, webpack: true, dir: project, hostname: "127.0.0.1", port, httpServer: server });
    await nextApp.prepare();
    const render = nextApp.getRequestHandler();
    server.on("request", (request, response) => {
      const { pathname, searchParams } = new URL(request.url, origin);
      if (routingFixture && pathname === reviewApi) {
        blocked.push("Ordinary chat attempted to call the review endpoint directly");
        return fixtureResponse(response, { ok: false, error: { message: "Review is unavailable for this routing fixture." } }, 400);
      }
      if (routingFixture && (pathname === reviewAccountsApi || pathname === brainPolicyApi ||
        pathname === brainConversationsApi || pathname.startsWith(`${brainConversationsApi}/`))) {
        void serveRouting(request, response, pathname, routingFixture).catch((error) => {
          blocked.push(error.message);
          console.error("Unexpected routing fixture request", request.method, pathname, error);
          fixtureResponse(response, { ok: false, error: { message: "Unexpected routing fixture request." } }, 400);
        });
        return;
      }
      if (stageReview && [reviewAccountsApi, reviewApi, lessonApi].includes(pathname)) {
        const reply = pathname === reviewAccountsApi
          ? serveReviewAccounts(request, response, reviewFixture.status)
          : pathname === reviewApi
            ? serveReview(request, response, reviewFixture)
            : serveVerifiedLesson(request, response, reviewFixture.expectedProfile);
        void reply.catch((error) => {
          blocked.push(error.message);
          fixtureResponse(response, { ok: false, error: { message: "Unexpected review fixture request." } }, 400);
        });
        return;
      }
      if (request.method === "GET" && pathname === `${api}/brain/learning/report-copies`) {
        const requestedId = searchParams.get("reportId");
        if (requestedId === null) return fixtureResponse(response, { ok: true, copies: [] });
        if (brainEvidence && requestedId === brainReport) return fixtureResponse(response, { ok: true, copy: null });
        blocked.push("Unexpected report copy ID");
        return fixtureResponse(response, { ok: false }, 404);
      }
      if (request.method === "GET" && brainEvidence && pathname === `${api}/brain/learning` && searchParams.has("report")) {
        const entryId = searchParams.get("report");
        if (memoryEntries.some((entry) => entry.id === entryId && entry.kind !== "decision")) {
          reportRequests.push(entryId);
          return fixtureResponse(response, { ok: true, message: originalReport });
        }
        blocked.push("Unexpected original report ID");
        return fixtureResponse(response, { ok: false }, 404);
      }
      if (request.method === "GET" && fixtures.has(pathname)) {
        return fixtureResponse(response, fixtures.get(pathname));
      }
      if (request.method === "GET" && (routes.some(([route]) => route === pathname) ||
        (stageReview && pathname === reviewRoute) ||
        pathname.startsWith("/_next/") || existsSync(path.join(project, "public", path.basename(pathname))))) {
        void render(request, response).catch((error) => {
          response.writeHead(500).end();
          blocked.push(error.message);
        });
        return;
      }
      if (request.method !== "GET") blocked.push(`${request.method} ${pathname}`);
      return fixtureResponse(response, { ok: false, error: "Unavailable in the disposable readability fixture." }, 404);
    });

    browser = spawn(chromePath, [
      "--headless=new", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
      "--disable-background-networking", "--disable-extensions", "--disable-sync", "--no-first-run",
      "--proxy-server=127.0.0.1:1", "--proxy-bypass-list=127.0.0.1", `--user-data-dir=${profile}`, "about:blank",
    ], { windowsHide: true, stdio: "ignore" });
    const debugPort = await until("Chrome debugging port", () =>
      readFile(path.join(profile, "DevToolsActivePort"), "utf8").then((value) => value.split(/\s+/)[0]).catch(() => null));
    const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((response) => response.json());
    page = await openProtocol(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
    page.on("Fetch.requestPaused", ({ request, requestId }) => {
      if (chatbotReview && request.url === fixtureAuthorizationUrl) {
        authorizationRequests.push(request.url);
        void page.send("Fetch.fulfillRequest", {
          requestId, responseCode: 302,
          responseHeaders: [{ name: "Location", value: `${origin}${reviewRoute}?chatgpt=cancelled` }],
        }).catch((error) => blocked.push(error.message));
        return;
      }
      const local = new URL(request.url).origin === origin;
      if (!local) blocked.push("External browser request");
      const command = local ? "Fetch.continueRequest" : "Fetch.failRequest";
      void page.send(command, local ? { requestId } : { requestId, errorReason: "BlockedByClient" })
        .catch((error) => blocked.push(error.message));
    });
    await page.send("Fetch.enable");
    await page.send("Page.enable");
    if (chatbotReview) page.on("Page.javascriptDialogOpening", ({ type, message }) => {
      const accept = type === "confirm" && /disconnect/i.test(message);
      if (!accept) blocked.push("Unexpected review dialog");
      void page.send("Page.handleJavaScriptDialog", { accept }).catch((error) => blocked.push(error.message));
    });
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    console.log(`Readability fixture listens on ${origin}`);
    if (automaticBrainRouting) {
      await probeAutomaticBrainRouting(page, origin, (fixture) => { routingFixture = fixture; });
      routingFixture = null;
    }
    if (stageReview) {
      if (reviewHandoff) await probeReviewHandoff(page, origin);
      if (chatbotReview) await probeChatbotReview(page, origin, reviewFixture);
    } else if (brainEvidence) await probeBrainEvidence(page, origin);
    else if (!automaticBrainRouting) for (const [route, selector] of routes) await probe(page, origin, route, selector);
    assert.deepEqual(blocked, []);
    if (!brainEvidence && !stageReview && !automaticBrainRouting) console.log(`Readability ${baseline ? "baseline recorded" : "checks passed"} on ${routes.length} routes at ${widths.join(", ")}px.`);
  } finally {
    page?.close();
    if (browser?.exitCode === null) {
      const exited = once(browser, "exit");
      browser.kill();
      await exited;
    }
    server.closeAllConnections();
    server.close();
    await nextApp?.close();
  }
}

async function main() {
  assert.ok(chromePath && existsSync(chromePath), "Set the installed Chrome or Edge executable as argument 1.");
  const tmp = path.resolve(os.tmpdir());
  const testRoot = await mkdtemp(path.join(tmp, "codexforge-readability-"));
  assert.equal(path.dirname(path.resolve(testRoot)), tmp);
  const project = path.join(testRoot, "project");
  const workspace = path.join(testRoot, "workspace");
  const links = [];
  try {
    await mkdir(path.join(project, "src", "app"), { recursive: true });
    await mkdir(workspace);
    await writeFile(path.join(workspace, fixtureFile), fixtureContent);
    for (const name of ["src/lib", "src/types", "public", "node_modules"]) {
      const link = path.join(project, name);
      await symlink(path.join(root, name), link, process.platform === "win32" ? "junction" : "dir");
      links.push(link);
    }
    for (const name of ["next.config.ts", "tsconfig.json", "package.json", "src/app/layout.tsx",
      "src/app/globals.css", "src/app/favicon.ico", "src/app/page.tsx", "src/app/page-client.tsx"]) {
      await copyFile(path.join(root, name), path.join(project, name));
    }
    const stagedRoutes = routes.slice(1).map(([route]) => route);
    if (stageReview) stagedRoutes.push("/jarvis-chatbot", reviewRoute);
    for (const route of stagedRoutes) {
      const relative = path.join("src", "app", route.slice(1));
      await mkdir(path.join(project, relative));
      const files = await readdir(path.join(root, relative), { withFileTypes: true });
      for (const file of files.filter((entry) => entry.isFile() && /\.(?:ts|tsx|css)$/.test(entry.name))) {
        await copyFile(path.join(root, relative, file.name), path.join(project, relative, file.name));
      }
    }
    const worker = spawn(process.execPath, [__filename, ...args], {
      env: { ...process.env, CODEXFORGE_READABILITY_SMOKE_ROOT: testRoot },
      stdio: "inherit", windowsHide: true,
    });
    const [code] = await once(worker, "exit");
    if (code !== 0) process.exitCode = 1;
  } finally {
    for (const link of links) await unlink(link);
    await rm(testRoot, { recursive: true, force: true, maxRetries: 4 });
  }
}

module.exports = { fixtures, routingTurn, routingReply, updateRoutingConversation, until, evaluatePage, pressKey };

if (require.main === module) {
  const workerRoot = process.env.CODEXFORGE_READABILITY_SMOKE_ROOT;
  (workerRoot ? runBrowser(workerRoot) : main()).then(() => process.exit(process.exitCode ?? 0), (error) => {
    console.error(error);
    process.exit(1);
  });
}
