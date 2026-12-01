/* eslint-disable @typescript-eslint/no-require-imports */
// Node 22+ and installed Chrome or Edge are sufficient. Pass the executable as argument 1.
// All /api requests are handled by in-memory fixtures. Next only serves the page and its assets.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { once } = require("node:events");
const { existsSync } = require("node:fs");
const { copyFile, mkdir, mkdtemp, readFile, rm, symlink, unlink } = require("node:fs/promises");
const { createServer } = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

const checkout = path.resolve(__dirname, "..");
const chromePath = process.argv[2] || [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].find(existsSync);
const api = "/api/codexforge/jarvis-chat";
const batchedRequests = [];
const unexpectedRequests = [];
const fixtureErrors = [];
const fixtureTime = "2026-01-01T00:00:00.000Z";
const id = (number, length = 24) => number.toString(16).padStart(length, "0");
const digest = (text) => createHash("sha256").update(text).digest("hex");
const conversationId = id(1);
const title = "Workshop schedule";
const initial = "Outline the workshop.\nKeep the plan short.";
const reply = `Meet on Thursday. Reference ${"A".repeat(180)}.`;
const followup = "Can we move it to Friday?";
const newChatDraft = "Draft a welcome for the volunteer team.";
const failedSend = "The local fixture could not save this message. Please try again.";
const runtimeModel = {
  providerKey: "ollama-local", modelKey: "ollama-local::gpt-oss:20b", runtimeModel: "gpt-oss:20b",
  dataBoundary: "local-machine", maximumOutputTokens: 4096,
};
const status = {
  ...runtimeModel,
  costClass: "local-no-provider-token-charge", approvalMode: "manual-approval-then-separate-execution",
  streaming: "unavailable", memory: "current-conversation-or-none", killSwitchEngaged: false,
  executionPermittedByPolicy: true, providerAvailability: "not-checked",
};
let releaseStatus;
let releaseExecution;
let conversation = null;
let rejectedCreate = false;
let policyPaused = false;
let statusUnavailable = false;

function resetFixture() {
  conversation = null;
  rejectedCreate = false;
  policyPaused = false;
  statusUnavailable = false;
  batchedRequests.length = 0;
  releaseStatus = Promise.withResolvers();
  releaseExecution = Promise.withResolvers();
}

function message(role, text, number) {
  return { messageId: id(number), role, text, textDigest: digest(text), createdAt: fixtureTime };
}

function awaitingTurn(text, ordinal, earlierMessages = []) {
  const providerVisibleRequest = [...earlierMessages.map((entry) => entry.text), text].join("\n\n");
  const requestDigest = digest(providerVisibleRequest);
  const ownershipBindingId = id(10 + ordinal, 32);
  return {
    turnId: id(20 + ordinal), ordinal, state: "awaiting_approval", userMessage: message("user", text, 30 + ordinal),
    assistantMessage: null, contextMode: earlierMessages.length ? "conversation" : "none", ownershipBindingId,
    envelope: {
      envelopeVersion: "codexforge.jarvis-chat.envelope.v6", providerVisibleRequest,
      requestDigest, utf8Bytes: Buffer.byteLength(providerVisibleRequest), omittedEarlierMessageCount: 0,
      contextMessages: earlierMessages.map(({ messageId, role, textDigest }) => ({ messageId, role, textDigest })),
    },
    runBinding: {
      ...runtimeModel, sourceRunId: id(40 + ordinal), ownershipBindingId, runRevision: 1,
      approvalScopeHash: digest(`approval ${ordinal}`), requestEnvelopeDigest: requestDigest,
    },
    failureCode: null, safeFailureMessage: null, requestedAt: fixtureTime, updatedAt: fixtureTime,
  };
}

function updateConversation(turn, eventType) {
  const revision = (conversation?.revision ?? 0) + 1;
  const state = turn.state === "succeeded" ? "ready" : turn.state;
  const auditEvent = {
    auditId: id(60 + revision), eventType, actor: "local-operator", turnId: turn.turnId,
    previousState: conversation?.state ?? null, resultingState: state, timestamp: fixtureTime,
    summary: `Fixture recorded ${state}.`, sourceRunId: turn.runBinding.sourceRunId,
  };
  conversation = {
    recordVersion: 1, conversationId, title, state, revision, createdAt: fixtureTime, updatedAt: fixtureTime,
    currentTurnId: turn.turnId, turns: [...(conversation?.turns ?? []).slice(0, turn.ordinal - 1), turn],
    auditEvents: [...(conversation?.auditEvents ?? []), auditEvent], idempotencyRecords: [], pendingOperation: null,
    recordDigest: digest(`record ${revision}`), previousRecordDigest: conversation?.recordDigest ?? null,
  };
}

function json(response, statusCode, body) {
  response.writeHead(statusCode, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

async function serveFixture(request, response, pathname) {
  const route = `${request.method} ${pathname}`;
  const accept = (result, code = 200) => json(response, code, { ok: true, result });
  switch (route) {
    case "GET /api/codexforge/brain/learning":
      return accept([]);
    case `GET ${api}/status`:
      await releaseStatus.promise;
      if (statusUnavailable) {
        return json(response, 503, { ok: false, error: { code: "status_unavailable", message: "Fixture runtime status is unavailable." } });
      }
      return accept({ ...status, killSwitchEngaged: policyPaused, executionPermittedByPolicy: !policyPaused });
    case `GET ${api}/conversations`: {
      if (!conversation) return accept([]);
      const { conversationId, title, state, revision, createdAt, updatedAt, turns } = conversation;
      return accept([{
        conversationId, title, state, revision, createdAt, updatedAt, turnCount: turns.length,
        lastMessagePreview: turns.at(-1).userMessage.text,
      }]);
    }
    case `GET ${api}/conversations/${conversationId}/creator-handoffs`:
      return json(response, 200, { ok: true, handoffs: [] });
    case `GET ${api}/conversations/${conversationId}`:
      return accept(conversation);
  }

  assert.ok(route === `POST ${api}/conversations` || route === `POST ${api}/conversations/${conversationId}/actions`, route);
  let raw = "";
  for await (const chunk of request) raw += chunk;
  const body = JSON.parse(raw);
  const action = body.action ?? "create";
  batchedRequests.push(action);
  assert.match(request.headers["idempotency-key"], /^jarvis-chat-ui-/u);
  if (action === "create") {
    assert.deepEqual(body, { message: initial });
    assert.equal(conversation, null, "Create must be explicit and leave only one chat");
    if (!rejectedCreate) {
      rejectedCreate = true;
      return json(response, 409, { ok: false, error: { code: "fixture_conflict", message: failedSend } });
    }
    updateConversation(awaitingTurn(body.message, 1), "turn.run_bound");
    return accept({ conversation, replayed: false, responseStatus: 201 }, 201);
  }

  const turn = conversation.turns.at(-1);
  assert.equal(body.expectedRevision, conversation.revision);
  assert.equal(request.headers["if-match"], `"${conversation.revision}"`);
  if (action === "append-turn") {
    assert.equal(conversation.state, "ready");
    assert.equal(body.contextMode, "conversation");
    assert.equal(body.message, followup);
    updateConversation(awaitingTurn(body.message, 2, [turn.userMessage, turn.assistantMessage]), "turn.run_bound");
  } else {
    assert.equal(body.acknowledgement, true);
    assert.equal(body.approvalScopeHash, turn.runBinding.approvalScopeHash);
    if (action === "approve-turn") {
      assert.equal(conversation.state, "awaiting_approval");
      updateConversation({ ...turn, state: "approved" }, "turn.approved");
    } else {
      assert.equal(action, "execute-turn");
      assert.equal(conversation.state, "approved");
      assert.equal(policyPaused, false);
      updateConversation({ ...turn, state: "executing" }, "turn.execution_requested");
      await releaseExecution.promise;
      updateConversation({ ...turn, state: "succeeded", assistantMessage: message("assistant", reply, 51) }, "turn.output_received");
    }
  }
  return accept({ conversation, replayed: false, responseStatus: 200 });
}

async function until(label, read, timeoutMs = 8000) {
  const finish = Date.now() + timeoutMs;
  do {
    const value = await read();
    if (value) return value;
    await delay(60);
  } while (Date.now() < finish);
  assert.fail(`Timed out waiting for ${label}`);
}

async function connect(url) {
  const socket = new WebSocket(url);
  await once(socket, "open");
  let sequence = 0;
  const pending = new Map();
  const events = new Map();
  socket.addEventListener("message", ({ data }) => {
    const item = JSON.parse(data);
    const command = pending.get(item.id);
    if (command) {
      pending.delete(item.id);
      if (item.error) command.reject(new Error(item.error.message));
      else command.resolve(item.result);
    }
    events.get(item.method)?.(item.params);
  });
  socket.addEventListener("close", () => {
    for (const command of pending.values()) command.reject(new Error("Chrome closed during a browser check"));
  });
  return {
    close: () => socket.close(),
    on: (event, handler) => events.set(event, handler),
    send(method, params) {
      const command = Promise.withResolvers();
      const id = ++sequence;
      pending.set(id, command);
      socket.send(JSON.stringify({ id, method, params }));
      return command.promise;
    },
  };
}

async function exercise(page, origin, { viewport, touch }) {
  const evaluate = async (expression) => {
    const result = await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    assert.equal(result.exceptionDetails, undefined, result.result?.description);
    return result.result.value;
  };
  const check = (label, expression, timeoutMs) => until(label, () => evaluate(expression), timeoutMs);
  const quote = JSON.stringify;
  const element = (selector, name) => `find(${quote(selector)}, ${quote(name ?? "")})`;
  const button = (name) => element("button", name);
  const click = async (selector, name) => {
    const target = element(selector, name);
    await check(`clickable ${name ?? selector}`, `Boolean(${target} && !${target}.disabled)`);
    await evaluate(`${target}.scrollIntoView({ block: "center", behavior: "instant" })`);
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    const { x, y, height, hit, isTarget } = await evaluate(`(() => {
      const target = ${target};
      const rect = target.getBoundingClientRect();
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, height: rect.height, hit: hit?.id || hit?.tagName, isTarget: target.contains(hit) };
    })()`);
    assert.ok(isTarget, `${name ?? selector} center is covered by ${hit} at ${x}, ${y}`);
    const coordinates = { x, y, button: "left", clickCount: 1 };
    if (touch) {
      assert.ok(height >= 44, `${name ?? selector} has a ${height}px touch target`);
      await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
      await page.send("Input.dispatchMouseEvent", { ...coordinates, type: "mousePressed" });
      await page.send("Input.dispatchMouseEvent", { ...coordinates, type: "mouseReleased" });
    }
  };
  const key = async (key, windowsVirtualKeyCode, modifiers = 0) => {
    const input = { key, code: key, windowsVirtualKeyCode, modifiers };
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", ...input, ...(key === "Enter" && { text: "\r" }) });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...input });
  };
  const resize = (width) => page.send("Emulation.setDeviceMetricsOverride", {
    width, height: touch ? 844 : 800, deviceScaleFactor: 1, mobile: touch,
  });
  const noOverflow = async (width) => {
    await check(`${width}px viewport`, `window.innerWidth === ${width}`);
    const layout = await evaluate(`({ client: document.documentElement.clientWidth, content: document.documentElement.scrollWidth })`);
    assert.ok(layout.content <= layout.client, `${width}px viewport has ${layout.content}px of content in ${layout.client}px`);
  };
  const installHelpers = () => evaluate(`window.find = (selector, name) => Array.from(document.querySelectorAll(selector))
    .find(node => node.getClientRects().length && (!name || node.textContent.trim() === name));`);
  const composer = `document.querySelector("#jarvis-chat-composer")`;
  const focusComposer = () => check("composer focus", `document.activeElement === ${composer}`);
  const focusReviewAction = (name) => check(`${name} focus`, `document.activeElement === ${button(name)}`);
  const logContains = (text) => `document.querySelector('[role="log"]')?.textContent.includes(${quote(text)})`;
  const runtimeBoundary = 'document.querySelector("#jarvis-model-data-boundary")';
  const modelSummary = `${runtimeBoundary}?.querySelector("summary").textContent`;
  const assertRuntimeLabel = async () => {
    await check(`active runtime label ${runtimeModel.runtimeModel}`,
      `${modelSummary}.includes(${quote(`Model for new messages · ${runtimeModel.runtimeModel}`)})`);
    const facts = await evaluate(`Object.fromEntries(Array.from(${runtimeBoundary}.querySelectorAll("dt"), term =>
      [term.textContent.trim(), term.nextElementSibling.textContent.trim()]))`);
    assert.equal(facts["Model key"], runtimeModel.modelKey);
    assert.equal(facts["Runtime model"], runtimeModel.runtimeModel);
    assert.equal(Number(facts["Output limit"].replace(/\D/g, "")), runtimeModel.maximumOutputTokens);
  };
  const assertStatusDoesNotGuessModel = async (statusLabel) => {
    await check(`model status ${statusLabel}`, `${modelSummary}.includes(${quote(`Model for new messages · ${statusLabel}`)})`);
    assert.doesNotMatch(await evaluate(`${runtimeBoundary}.textContent`), /gpt-oss:|4,?096/u,
      `The model and output limit are not guessed while runtime status is ${statusLabel.toLowerCase()}`);
  };
  const assertReviewLabel = async (approved = false) => {
    const review = await evaluate('document.getElementById("jarvis-plan-approval")?.textContent');
    assert.ok(review?.includes(runtimeModel.runtimeModel), "Request controls show the bound model");
    if (approved) assert.ok(review.includes("Approved model"), "Execution identifies the already approved model");
    const tokens = /([\d,.\s]+)\s+output tokens/u.exec(review)?.[1];
    assert.equal(Number(tokens?.replace(/\D/g, "")), runtimeModel.maximumOutputTokens, "Request controls show the bound output limit");
  };
  const assertHistoricalReplyLabel = async () => {
    const label = await evaluate(`Array.from(document.querySelectorAll('[role="log"] article'))
      .find(article => article.querySelector("p")?.textContent === ${quote(reply)})?.textContent`);
    assert.ok(label?.includes("Reply model") && label.includes(runtimeModel.runtimeModel),
      "The old reply displays its recorded model");
  };

  await page.send("Page.enable");
  page.on("Fetch.requestPaused", ({ request, requestId }) => {
    const sameOrigin = new URL(request.url).origin === origin;
    if (!sameOrigin) unexpectedRequests.push(`${request.method} ${request.url}`);
    const method = sameOrigin ? "Fetch.continueRequest" : "Fetch.failRequest";
    const params = sameOrigin ? { requestId } : { requestId, errorReason: "BlockedByClient" };
    void page.send(method, params).catch((error) => fixtureErrors.push(error));
  });
  await page.send("Fetch.enable");
  await page.send("Browser.grantPermissions", { origin, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  await page.send("Emulation.setTouchEmulationEnabled", { enabled: touch });
  await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await resize(viewport);
  await page.send("Page.navigate", { url: `${origin}/jarvis?layout=${viewport}` });
  await check("server-rendered Jarvis route", 'document.querySelector("h1")?.textContent.trim() === "Jarvis Chat"', 60_000);
  await installHelpers();
  await check("loading explanation attached to disabled composer",
    `Boolean(${composer}?.disabled && ${composer}.getAttribute("aria-describedby").split(" ")
      .some(id => /load/i.test(document.getElementById(id)?.textContent ?? "")))`);
  await assertStatusDoesNotGuessModel("Loading");
  releaseStatus.resolve();
  await check("composer becomes available", `Boolean(${composer} && !${composer}.disabled)`);
  await assertRuntimeLabel();
  await noOverflow(viewport);

  await click('a[href="#jarvis-review-tools"]', "Project tools");
  await check("project tools focus", 'document.activeElement.id === "jarvis-review-tools"');
  for (const href of ["/jarvis-websites", "/files", "/patch-preview-workbench", "/validation", "/jarvis-audit"]) {
    assert.equal(await evaluate(`Boolean(document.querySelector('#jarvis-review-tools a[href="${href}"]'))`), true);
  }
  await click('a[href="#jarvis-chat-composer"]', "Write a message");
  await focusComposer();
  await page.send("Input.insertText", { text: "Outline the workshop." });
  await key("Enter", 13, 8);
  await page.send("Input.insertText", { text: "Keep the plan short." });
  assert.equal(await evaluate(`${composer}.value`), initial);
  assert.deepEqual(batchedRequests, []);
  await key("Enter", 13);
  await check("submission error announced", `Boolean([...document.querySelectorAll('[role="alert"]')]
    .find(node => node.textContent.includes(${quote(failedSend)})))`);
  assert.equal(await evaluate(`${composer}.value`), initial, "A rejected submission keeps the draft");
  assert.deepEqual(batchedRequests, ["create"]);
  await click("button", "Refresh local chats");
  await focusComposer();
  assert.equal(await evaluate(`${composer}.value`), initial, "Refreshing after a rejected submission keeps the draft");

  await click("button", "Send for review");
  await check("review button appears", `Boolean(${button("Approve this run")})`);
  await assertReviewLabel();
  await focusReviewAction("Approve this run");
  assert.equal(await evaluate(`Boolean(${button("Execute one response")})`), false);
  assert.deepEqual(batchedRequests, ["create", "create"]);
  if (touch) await click("button", "Approve this run");
  else await key("Enter", 13);
  await check("execution requires a separate action", `Boolean(${button("Execute one response")} && !${button("Execute one response")}.disabled)`);
  await assertReviewLabel(true);
  await focusReviewAction("Execute one response");
  assert.deepEqual(batchedRequests, ["create", "create", "approve-turn"]);

  policyPaused = true;
  await page.send("Page.reload");
  await check("policy prevents execution", `Boolean([...document.querySelectorAll("button")].find(node =>
    node.textContent.trim() === "Execute one response" && node.disabled &&
    document.getElementById(node.getAttribute("aria-describedby"))?.textContent.trim()))`);
  await assertReviewLabel(true);
  assert.deepEqual(batchedRequests, ["create", "create", "approve-turn"]);
  policyPaused = false;
  await page.send("Page.reload");
  await check("approved turn restored", 'Boolean([...document.querySelectorAll("button")].find(node => node.textContent.trim() === "Execute one response" && !node.disabled))');
  await installHelpers();
  await assertReviewLabel(true);
  await click("button", "Execute one response");
  await check("stop is available during execution", `Boolean(${button("Stop response")} && !${button("Stop response")}.disabled)`);
  await check("running composer explains why it is disabled", `Boolean(${composer}.disabled && ${composer}.getAttribute("aria-describedby").split(" ")
    .some(id => /progress|execut|running|respond/i.test(document.getElementById(id)?.textContent ?? "")))`);
  assert.equal(Boolean(await evaluate(logContains(reply))), false);
  releaseExecution.resolve();
  await check("completed reply in transcript log", logContains(reply));
  await focusComposer();
  await assertHistoricalReplyLabel();
  statusUnavailable = true;
  await page.send("Page.navigate", { url: `${origin}/jarvis?layout=${viewport}&runtime-status=unavailable` });
  await check("saved reply reloads even when model status is unavailable",
    `location.search.includes("runtime-status=unavailable") && ${logContains(reply)}`);
  await installHelpers();
  await assertStatusDoesNotGuessModel("Unavailable");
  await assertHistoricalReplyLabel();
  assert.deepEqual(batchedRequests, ["create", "create", "approve-turn", "execute-turn"], "Reading model status and saved replies performs no chat mutations");
  statusUnavailable = false;
  await click("button", "Refresh local chats");
  await assertRuntimeLabel();
  await check("saved reply reloads when runtime status returns", logContains(reply));
  await assertHistoricalReplyLabel();
  await noOverflow(viewport);
  if (touch) {
    await resize(320);
    await noOverflow(320);
    await resize(viewport);
  }

  await click("button", "Copy response");
  await check("copy feedback announced", 'Boolean([...document.querySelectorAll(\'[role="status"]\')].find(node => /copied/i.test(node.textContent)))');
  assert.equal(await evaluate("navigator.clipboard.readText()"), reply);
  await click("button", "Continue with chat context");
  await focusComposer();
  assert.equal(await evaluate('document.querySelector("#jarvis-chat-context").value'), "conversation");
  assert.deepEqual(batchedRequests, ["create", "create", "approve-turn", "execute-turn"]);
  await page.send("Input.insertText", { text: followup });

  await click("button", "New chat");
  await focusComposer();
  assert.equal(await evaluate(`${composer}.value`), "", "A saved conversation's unsent message stays with that conversation");
  await page.send("Input.insertText", { text: newChatDraft });
  assert.equal(await evaluate(`${composer}.value`), newChatDraft);
  if (touch) {
    await check("mobile history closed", '!document.querySelector("#jarvis-chat-history-title").parentElement.open');
    await click("#jarvis-chat-history-title");
  } else {
    await check("laptop history open", 'document.querySelector("#jarvis-chat-history-title").parentElement.open');
  }
  if (touch) await evaluate(`(() => {
    window.historyInputEvents = [];
    for (const type of ["pointerdown", "touchstart", "touchend", "click", "focusin"]) {
      document.addEventListener(type, (event) => {
        window.historyInputEvents.push({ type, target: event.target.id || event.target.tagName });
      }, { capture: true, once: true });
    }
  })()`);
  await click("#jarvis-chat-history-search");
  try {
    await check("history search receives focus", 'document.activeElement.id === "jarvis-chat-history-search"');
  } catch (error) {
    if (touch) console.error(await evaluate(`({ events: window.historyInputEvents, active: document.activeElement.id || document.activeElement.tagName,
      viewport: { x: window.visualViewport.offsetLeft, y: window.visualViewport.offsetTop, scale: window.visualViewport.scale } })`));
    throw error;
  }
  await page.send("Input.insertText", { text: "no matching chat" });
  await check("history search empty result announced", 'Boolean([...document.querySelectorAll(\'[role="status"]\')].find(node => /0.*match/i.test(node.textContent)))');
  await key("a", 65, 2);
  await page.send("Input.insertText", { text: "workshop" });
  await check("history search finds the saved chat", 'Boolean(document.querySelector("#jarvis-chat-history-search").value === "workshop" && [...document.querySelectorAll("button")].find(node => node.textContent.includes("Workshop schedule")))');
  const historyResult = 'aside[aria-labelledby="jarvis-chat-history-title"] ol button';
  assert.equal(await evaluate(`document.querySelector(${quote(historyResult)}).textContent.includes("Draft ·")`), true);
  await click(historyResult);
  await check("history restores the saved conversation", `${logContains(initial)} && ${logContains(reply)} && !${composer}.disabled`);
  assert.equal(await evaluate(`${composer}.value`), followup, "Reopening a saved conversation restores its unsent draft");
  assert.equal(await evaluate('document.querySelector("#jarvis-chat-context").value'), "conversation", "The draft's context choice returns with it");

  await click("button", "New chat");
  await focusComposer();
  assert.equal(await evaluate(`${composer}.value`), newChatDraft, "Returning to New chat restores its own unsent draft");
  assert.deepEqual(batchedRequests, ["create", "create", "approve-turn", "execute-turn"], "Switching between drafts sends no requests to create or change chats");
  await click(historyResult);
  await check("saved composer becomes available again", `${logContains(reply)} && !${composer}.disabled`);
  assert.equal(await evaluate(`${composer}.value`), followup);
  await click("button", "Send for review");
  await check("follow-up awaits approval", `Boolean(${button("Approve this run")}) && ${logContains(followup)} && ${composer}.value === ""`);
  await assertReviewLabel();
  await click("button", "New chat");
  await focusComposer();
  assert.equal(await evaluate(`${composer}.value`), newChatDraft);
  await click(historyResult);
  await check("history restores both messages and the response", `${logContains(initial)} && ${logContains(reply)} && ${logContains(followup)}`);
  await assertHistoricalReplyLabel();
  assert.equal(await evaluate(`${composer}.value`), "", "A submitted draft stays cleared after reopening the conversation");
  await noOverflow(viewport);
  assert.deepEqual(batchedRequests, ["create", "create", "approve-turn", "execute-turn", "append-turn"]);
}

async function runBrowser(testRoot) {
  process.env.NEXT_TELEMETRY_DISABLED = "1";
  process.env.CI = "1";
  process.env.CODEXFORGE_JARVIS_CHAT_DETERMINISTIC_TEST_MODE = "1";
  process.env.CODEXFORGE_CREATOR_DETERMINISTIC_TEST_MODE = "1";
  process.env.CODEXFORGE_JARVIS_CHAT_DETERMINISTIC_TEST_SUFFIX = "jarvis-everyday-ui";
  process.env.CODEXFORGE_CREATOR_DETERMINISTIC_TEST_SUFFIX = "jarvis-everyday-ui";
  const project = path.join(testRoot, "project");
  const profile = path.join(testRoot, "chrome");
  const server = createServer();
  let nextApp;
  let browser;
  let page;
  try {
    process.chdir(project);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = server.address().port;
    const origin = `http://127.0.0.1:${port}`;
    nextApp = require("next")({ dev: true, webpack: true, dir: project, hostname: "127.0.0.1", port, httpServer: server });
    await nextApp.prepare();
    const render = nextApp.getRequestHandler();
    server.on("request", (request, response) => {
      const { pathname } = new URL(request.url, origin);
      if (pathname.startsWith("/api/")) {
        void serveFixture(request, response, pathname).catch((error) => {
          fixtureErrors.push(error);
          json(response, 500, { ok: false, error: { code: "fixture_error", message: "Unexpected fixture request." } });
        });
        return;
      }
      if (request.method === "GET" && (pathname === "/jarvis" || pathname.startsWith("/_next/static/") || pathname === "/favicon.ico")) {
        void render(request, response);
        return;
      }
      // Links may anticipate a page transition. Deny every request outside the route under test.
      if (!request.headers["next-router-prefetch"] && request.method !== "GET") unexpectedRequests.push(`${request.method} ${pathname}`);
      response.writeHead(404).end();
    });

    browser = spawn(chromePath, [
      "--headless=new", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
      "--disable-background-networking", "--disable-extensions", "--disable-sync", "--no-first-run",
      "--proxy-server=127.0.0.1:1", "--proxy-bypass-list=127.0.0.1", `--user-data-dir=${profile}`, "about:blank",
    ], { windowsHide: true, stdio: "ignore" });
    const debugPort = await until("Chrome debugging port", async () => {
      assert.equal(browser.exitCode, null, "Chrome exited before debugging started");
      return readFile(path.join(profile, "DevToolsActivePort"), "utf8").then((value) => value.split(/\s+/u)[0]).catch(() => null);
    });
    const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((result) => result.json());
    page = await connect(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
    console.log(`Jarvis test server uses loopback port ${port} and a disposable output directory.`);
    resetFixture();
    await exercise(page, origin, { viewport: 1280, touch: false });
    console.log("1280 × 800 laptop emulation passed keyboard and saved-history checks.");
    await page.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
    resetFixture();
    await exercise(page, origin, { viewport: 390, touch: true });
    assert.deepEqual(fixtureErrors, []);
    assert.deepEqual(unexpectedRequests, []);
    console.log("Jarvis browser smoke passed at 320px, 390px and 1280px with in-memory API fixtures.");
  } finally {
    releaseStatus?.resolve();
    releaseExecution?.resolve();
    if (fixtureErrors.length) console.error(...fixtureErrors);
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
  const temporaryRoot = path.resolve(os.tmpdir());
  const testRoot = await mkdtemp(path.join(temporaryRoot, "jarvis-everyday-ui-"));
  assert.equal(path.dirname(path.resolve(testRoot)), temporaryRoot);
  const project = path.join(testRoot, "project");
  const links = [];
  try {
    // Next discovers real route files, while Webpack can read the shared components
    // through the source link. Builds, profiles and runtime storage stay on this test root.
    await mkdir(path.join(project, "src", "app", "jarvis"), { recursive: true });
    await mkdir(path.join(project, "src", "app", "work-assistant"));
    for (const name of ["src/lib", "src/types", "public", "node_modules"]) {
      const link = path.join(project, name);
      await symlink(path.join(checkout, name), link, process.platform === "win32" ? "junction" : "dir");
      links.push(link);
    }
    for (const name of [
      "next.config.ts", "tsconfig.json", "package.json",
      "src/app/layout.tsx", "src/app/globals.css", "src/app/favicon.ico",
      "src/app/jarvis/page.tsx", "src/app/jarvis/page-client.tsx",
      "src/app/work-assistant/WorkEmailPanel.tsx", "src/app/work-assistant/WorkEmailPanel.module.css",
      "src/app/work-assistant/work-email-draft.ts",
    ]) {
      await copyFile(path.join(checkout, name), path.join(project, name));
    }
    // Next's filesystem watchers can outlive server.close(). Remove the scratch
    // directory only after its worker has exited.
    const worker = spawn(process.execPath, [__filename, chromePath], {
      env: { ...process.env, CODEXFORGE_JARVIS_UI_SMOKE_ROOT: testRoot },
      stdio: "inherit",
      windowsHide: true,
    });
    const [code] = await once(worker, "exit");
    if (code !== 0) process.exitCode = 1;
  } finally {
    for (const link of links) await unlink(link);
    await rm(testRoot, { recursive: true, force: true, maxRetries: 4 });
  }
}

const workerRoot = process.env.CODEXFORGE_JARVIS_UI_SMOKE_ROOT;
const run = workerRoot ? runBrowser(workerRoot) : main();
run.then(() => process.exit(process.exitCode ?? 0), (error) => {
  console.error(error);
  process.exit(1);
});
