/* eslint-disable @typescript-eslint/no-require-imports */
// Run with the local Work Assistant, Ollama, Edge and playwright-core available:
// node --test scripts/smoke-codexforge-work-email-paging.cjs
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const net = require("node:net");
const path = require("node:path");
const { test } = require("node:test");
const { NextRequest } = require("next/server");
const { chromium } = require("playwright-core");
require("./codexforge-brain-runtime.cjs");

const { newMailSession, MAIL_SESSION_COOKIE } = require("@/lib/codexforge/work-email/work-email-session.server");
const { createJarvisChatService } = require("@/lib/codexforge/jarvis-chat/jarvis-chat-service.server");
const { createJarvisChatPersistenceForTesting } = require("@/lib/codexforge/jarvis-chat/jarvis-chat-persistence.server");
const { createJarvisChatLifecycleAdapterForTesting } = require("@/lib/codexforge/jarvis-chat/jarvis-chat-private-alpha-adapter.server");
const { createPrivateAlphaOllamaProviderAdapter } = require("@/lib/codexforge/private-alpha/private-alpha-ollama-adapter.server");
const runtime = require("@/lib/codexforge/jarvis-chat/jarvis-chat-runtime.server");

const subject = "Colour proof";
const sender = "Print desk <print@example.invalid>";
const deadline = "Please send the cobalt proof to Mira by Tuesday at 14:20 UTC.";
const decoy = "Please send the amber proof to Levi by Thursday at 09:10 UTC.";
const question = "What should I send, to whom, and by when? Quote the exact sentence that gives me the deadline.";
const olderId = "91";
const recent = Array.from({ length: 10 }, (_, i) => String(110 - i));
const inboxIds = [...recent, ...Array.from({ length: 10 }, (_, i) => String(100 - i))];

function fixtureHeaders(id) {
  return {
    from: id === olderId ? sender : "Studio <studio@example.invalid>",
    subject: id === recent[0] || !recent.includes(id) ? subject : "Studio note " + id,
  };
}

function fixtureGmail(url, options, reads) {
  assert.equal(options.method, "GET");
  const bearer = new Headers(options.headers).get("authorization");
  if (url.pathname.endsWith("/profile")) {
    assert.equal(url.searchParams.get("fields"), "emailAddress");
    assert.ok(["Bearer fixture-access", "Bearer fixture-other", "Bearer fixture-renewed"].includes(bearer));
    return Response.json({ emailAddress: bearer === "Bearer fixture-other" ? "other@example.invalid" : "owner@example.invalid" });
  }
  assert.ok(["Bearer fixture-access", "Bearer fixture-renewed"].includes(bearer), "Message lookup must stay in the original account");
  if (url.pathname.endsWith("/messages")) {
    assert.equal(url.searchParams.get("labelIds"), "INBOX");
    assert.equal(url.searchParams.get("maxResults"), "10");
    const token = url.searchParams.get("pageToken");
    const query = url.searchParams.get("q");
    reads.pages.push([query, token]);
    let ids = inboxIds;
    if (query !== null) {
      const match = /^(from|subject):"([^"]+)"$/.exec(query);
      assert.ok(match, "Expected a sender or subject phrase: " + query);
      ids = ids.filter(id => fixtureHeaders(id)[match[1]].toLowerCase().includes(match[2].toLowerCase()));
    }
    const nextPageToken = "older+/= ?" + (query ?? "");
    if (token !== null) assert.equal(token, nextPageToken);
    const offset = token === null ? 0 : 10;
    return Response.json({
      messages: ids.slice(offset, offset + 10).map(id => ({ id })),
      nextPageToken: ids.length > offset + 10 ? nextPageToken : undefined,
    });
  }
  const id = url.pathname.split("/").at(-1);
  assert.ok(inboxIds.includes(id));
  const header = fixtureHeaders(id);
  const headers = [
    { name: "From", value: header.from },
    { name: "Subject", value: header.subject },
  ];
  const payload = { headers };
  if (url.searchParams.get("format") === "full") {
    reads.bodies.push(id);
    if (reads.missing) return new Response(null, { status: 404 });
    payload.mimeType = "text/plain";
    payload.body = { data: Buffer.from(id === olderId && !reads.changed ? deadline : decoy).toString("base64url") };
  } else {
    assert.equal(url.searchParams.get("format"), "metadata");
  }
  return Response.json({ id, labelIds: ["INBOX"], internalDate: String(1700000000000 + Number(id) * 1000), payload });
}

async function verifyOlderEmail(t, useSearch) {
  const base = new URL(process.env.WORK_ASSISTANT_TEST_ORIGIN || "http://127.0.0.1:3178");
  assert.ok(["127.0.0.1", "localhost"].includes(base.hostname));
  const listener = net.createServer().listen(0, "127.0.0.1");
  t.after(() => listener.close());
  await once(listener, "listening");
  const suffix = "mail-paging-" + randomUUID();
  const testParent = path.resolve(".codexforge/private-alpha-tests");
  const testDir = path.resolve(testParent, suffix);
  assert.equal(path.dirname(testDir), testParent);
  t.after(() => fs.rm(testDir, { recursive: true, force: true }));

  // Route every API request into this process. Use real route handlers and local
  // generation, with isolated persistence and no publication to project memory.
  process.env.CODEXFORGE_JARVIS_CHAT_DETERMINISTIC_TEST_MODE = "1";
  process.env.CODEXFORGE_JARVIS_CHAT_DETERMINISTIC_TEST_SUFFIX = suffix;
  const mail = newMailSession(base.origin);
  mail.accounts.gmail = { connection: { accessToken: "fixture-access", expiresAt: Date.now() + 600_000 } };
  const reads = { pages: [], bodies: [] };
  const modelCalls = [];
  const localFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (endpoint, options) => {
    const url = new URL(endpoint);
    if (url.hostname === "gmail.googleapis.com") return fixtureGmail(url, options, reads);
    assert.equal(url.origin, "http://127.0.0.1:11434");
    if (url.pathname === "/api/chat") modelCalls.push(JSON.parse(options.body));
    return localFetch(endpoint, options);
  });
  const service = createJarvisChatService({
    persistence: createJarvisChatPersistenceForTesting(suffix),
    lifecycle: createJarvisChatLifecycleAdapterForTesting(suffix, createPrivateAlphaOllamaProviderAdapter()),
  });
  t.mock.method(runtime, "getJarvisChatRuntimeService", () => service);

  const handlers = {
    "work-email": require("@/app/api/codexforge/work-email/route"),
    "work-email/inbox": require("@/app/api/codexforge/work-email/inbox/route"),
    "jarvis-chat/status": require("@/app/api/codexforge/jarvis-chat/status/route"),
    "jarvis-chat/conversations": require("@/app/api/codexforge/jarvis-chat/conversations/route"),
    "jarvis-chat/conversations/:id": require("@/app/api/codexforge/jarvis-chat/conversations/[conversationId]/route"),
    "jarvis-chat/conversations/:id/actions": require("@/app/api/codexforge/jarvis-chat/conversations/[conversationId]/actions/route"),
  };
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: "block" });
  const writes = [];
  await context.route("**/api/**", async route => {
    const req = route.request();
    const url = new URL(req.url());
    assert.equal(url.origin, base.origin);
    const endpoint = url.pathname.replace(/^\/api\/codexforge\//, "");
    if (endpoint === "brain/learning" && req.method() === "GET") {
      return route.fulfill({ json: { ok: true, result: [], developmentChatStatus: "unconfigured" } });
    }
    const id = endpoint.match(/^jarvis-chat\/conversations\/([a-f0-9]{24})(?:\/|$)/)?.[1];
    const handler = handlers[id ? endpoint.replace(id, ":id") : endpoint]?.[req.method()];
    assert.ok(handler, "Unexpected fixture request: " + req.method() + " " + endpoint);
    const headers = { ...await req.allHeaders(), host: base.host, cookie: MAIL_SESSION_COOKIE + "=" + mail.id };
    if (req.method() === "POST") {
      assert.ok(endpoint.startsWith("jarvis-chat/conversations"));
      writes.push(req.postDataJSON().action || "create");
    }
    const request = new NextRequest(url, { method: req.method(), headers, body: req.postData() });
    const response = await handler(request, { params: Promise.resolve({ conversationId: id }) });
    const body = await response.text();
    if (reads.expectedError && url.searchParams.has("fingerprint")) {
      assert.equal(response.status, reads.expectedError);
      assert.deepEqual(Object.keys(JSON.parse(body)), ["error"]);
    } else assert.ok(response.ok, endpoint + " " + response.status);
    return route.fulfill({ status: response.status, contentType: "application/json", body });
  });

  const page = await context.newPage();
  await page.goto(base.origin + "/work-assistant?email=open");
  await page.getByRole("button", { name: /Gmail Open inbox/ }).click();
  const more = page.getByRole("button", { name: "Load older messages" });
  await more.waitFor();
  const older = page.getByRole("button", { name: /Colour proof Print desk/ });
  assert.equal(await older.count(), 0);
  assert.equal(await page.getByRole("button", { name: /Colour proof Studio/ }).count(), 1);
  if (useSearch) {
    await page.setViewportSize({ width: 390, height: 800 });
    const form = page.getByRole("search", { name: "Search Gmail inbox" });
    assert.ok(await form.evaluate(el => el.getBoundingClientRect().right <= window.innerWidth));
    const input = form.getByRole("searchbox");
    const submit = form.getByRole("button", { name: "Search", exact: true });
    await input.fill("print@example.invalid");
    await input.press("Enter");
    await older.waitFor();
    assert.equal(await page.getByRole("listitem").filter({ hasText: "Studio" }).count(), 0);
    await form.getByRole("combobox", { name: "Search by" }).selectOption("subject");
    await submit.click();
    await page.getByText("No matching emails. Try another sender or subject.").waitFor();
    assert.equal(await older.count(), 0);
    assert.equal(await page.getByRole("button", { name: "Load more results" }).count(), 0);
    await page.getByRole("button", { name: "Clear search" }).click();
    await more.waitFor();
    assert.equal(await older.count(), 0);
    assert.equal(await input.inputValue(), "");

    await input.fill(subject);
    await submit.click();
    const moreResults = page.getByRole("button", { name: "Load more results" });
    await moreResults.waitFor();
    assert.equal(await page.getByRole("button", { name: /Colour proof Studio/ }).count(), 10);
    assert.equal(await older.count(), 0);
    await moreResults.click();
    await older.waitFor();
    assert.equal(await moreResults.count(), 0);
    const similar = page.getByRole("button", { name: /Colour proof Studio/ }).first();
    await similar.click();
    await page.getByText(decoy, { exact: true }).waitFor();
    await page.getByRole("button", { name: "Back to messages" }).click();
    await older.waitFor();
    assert.equal(await similar.evaluate(el => el === document.activeElement), true);
    assert.equal(await input.inputValue(), subject);
    const subjectQuery = 'subject:"Colour proof"';
    assert.deepEqual(reads.pages, [
      [null, null], ['from:"print@example.invalid"', null], ['subject:"print@example.invalid"', null],
      [null, null], [subjectQuery, null], [subjectQuery, "older+/= ?" + subjectQuery],
    ]);
  } else {
    await more.click();
    await older.waitFor();
    assert.equal(await more.count(), 0);
    assert.deepEqual(reads.pages, [[null, null], [null, "older+/= ?"]]);
  }
  await older.click();
  await page.getByText(deadline, { exact: true }).waitFor();
  await page.getByText("Ask about this email", { exact: true }).click();
  await page.getByPlaceholder("What do I need to do, and by when?").fill(question);
  await page.getByRole("button", { name: "Add question to chat" }).click();
  const staged = await page.locator("#work-assistant-draft").inputValue();
  assert.ok(staged.includes(question) && staged.includes(sender) && staged.includes(deadline));
  assert.ok(!staged.includes(decoy));
  assert.deepEqual(writes, []);
  await page.getByRole("button", { name: "Send", exact: true }).click();

  const reply = page.getByRole("article", { name: "Jarvis reply" }).locator("p");
  await reply.waitFor({ timeout: 180_000 });
  const answer = await reply.innerText();
  assert.ok(answer.includes(deadline), answer);
  assert.doesNotMatch(answer, /amber|Levi|Thursday|09:10/i);
  const source = page.getByRole("article", { name: "Your message" }).locator("details");
  async function openSource() {
    const summary = source.locator("summary");
    await summary.waitFor();
    assert.equal(await summary.textContent(), "Source email · " + subject);
    assert.equal(await source.evaluate(el => el.open), false);
    await summary.click();
    const excerpt = source.locator("p");
    await excerpt.waitFor();
    assert.equal(await excerpt.textContent(), "From: " + sender + "\nSubject: " + subject + "\n\n> " + deadline);
  }
  await openSource();
  await page.reload();
  await reply.waitFor();
  assert.equal(await reply.innerText(), answer);
  await openSource();
  await source.getByRole("button", { name: "Open original email" }).click();
  const original = source.getByRole("region", { name: "Original inbox message" });
  await original.getByRole("heading", { name: subject, exact: true }).waitFor();
  await original.getByText(deadline, { exact: true }).waitFor();
  assert.ok((await original.innerText()).includes(sender));
  assert.deepEqual(reads.bodies, useSearch ? [recent[0], olderId, olderId] : [olderId, olderId]);
  if (useSearch) {
    await source.getByRole("button", { name: "Close original email" }).click();
    reads.changed = true;
    reads.expectedError = 409;
    await source.getByRole("button", { name: "Open original email" }).click();
    await original.getByText("The original email could not be verified in the connected inbox.").waitFor();
    assert.ok(!(await original.innerText()).includes(decoy));
  }
  assert.deepEqual(writes, ["create", "approve-turn", "execute-turn"]);
  assert.equal(modelCalls.length, 1);
  assert.equal(modelCalls[0].model, "gpt-oss:20b");
  const prompt = modelCalls[0].messages.filter(message => message.role === "user").map(message => message.content).join("\n");
  assert.ok(prompt.includes(question) && prompt.includes(deadline));
  assert.ok(!prompt.includes(decoy));
  if (useSearch) {
    reads.changed = false;
    reads.expectedError = null;
    await page.getByRole("button", { name: /Email Read-only/ }).click();
    await page.getByRole("button", { name: /Gmail Open inbox/ }).click();
    await page.getByRole("button", { name: /Colour proof Studio/ }).click();
    await page.getByText("Ask about this email", { exact: true }).click();
    await page.getByPlaceholder("What do I need to do, and by when?").fill(question);
    await page.getByRole("button", { name: "Add question to chat" }).click();
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const secondReply = page.getByRole("article", { name: "Jarvis reply" }).nth(1);
    await secondReply.waitFor({ timeout: 180_000 });
    assert.ok((await secondReply.innerText()).includes(decoy));
    const savedPath = new URL(page.url()).pathname + new URL(page.url()).search;
    const chatId = new URL(page.url()).searchParams.get("conversation");
    await page.close();
    const resumed = await context.newPage();
    await resumed.goto(base.origin + "/work-assistant");
    await resumed.getByRole("complementary", { name: "Recent conversations" }).locator("a[href=" + JSON.stringify(savedPath) + "]").click();
    const turns = resumed.getByRole("article", { name: "Your message" });
    await turns.nth(1).waitFor();
    const stored = await service.getConversation(chatId);
    const modelInputs = JSON.stringify(modelCalls);
    for (const [index, line] of [deadline, decoy].entries()) {
      const pointer = stored.turns[index].userMessage.gmailSource;
      assert.deepEqual(Object.keys(pointer).sort(), ["fingerprint", "id", "mailboxKey"]);
      assert.equal(pointer.id, [olderId, recent[0]][index]);
      assert.equal(pointer.mailboxKey, stored.turns[0].userMessage.gmailSource.mailboxKey);
      assert.ok(!modelInputs.includes(pointer.mailboxKey) && !modelInputs.includes(pointer.fingerprint));
      assert.ok(!JSON.stringify(stored).includes("owner@example.invalid"));
      const turn = turns.nth(index);
      await turn.locator("summary").click();
      await turn.getByRole("button", { name: "Open original email" }).click();
      await turn.getByRole("region", { name: "Original inbox message" }).getByText(line, { exact: true }).waitFor();
    }
    assert.deepEqual(reads.bodies.slice(-2), [olderId, recent[0]]);
    const first = turns.first();
    await first.getByRole("button", { name: "Close original email" }).click();
    const before = reads.bodies.length;
    delete mail.accounts.gmail.connection;
    reads.expectedError = 401;
    await first.getByRole("button", { name: "Open original email" }).click();
    const reader = first.getByRole("region", { name: "Original inbox message" });
    await reader.getByText("Sign in to this inbox to see its messages.").waitFor();
    mail.accounts.gmail.connection = { accessToken: "fixture-other", expiresAt: Date.now() + 600_000 };
    reads.expectedError = 409;
    await reader.getByRole("button", { name: "Try again" }).click();
    await reader.getByText(/belongs to a different Gmail account/).waitFor();
    assert.equal(reads.bodies.length, before);
    mail.accounts.gmail.connection = { accessToken: "fixture-renewed", expiresAt: Date.now() + 600_000 };
    reads.missing = true;
    reads.expectedError = 404;
    await reader.getByRole("button", { name: "Try again" }).click();
    await reader.getByText(/no longer in your inbox/i).waitFor();
    reads.missing = false;
    reads.expectedError = null;
    await reader.getByRole("button", { name: "Try again" }).click();
    await reader.getByText(deadline, { exact: true }).waitFor();

    // Records created by earlier versions have an excerpt but no account-bound pointer.
    const legacy = await service.createConversation({ message: staged }, randomUUID());
    const legacyId = legacy.conversation.conversationId;
    assert.ok(!("gmailSource" in legacy.conversation.turns[0].userMessage));
    await resumed.goto(base.origin + "/work-assistant?conversation=" + legacyId);
    const legacySource = resumed.getByRole("article", { name: "Your message" }).locator("details");
    await legacySource.locator("summary").click();
    await legacySource.getByText("This message was saved without an inbox link.").waitFor();
    assert.ok((await legacySource.locator("p").textContent()).includes(deadline));
    assert.equal(await legacySource.getByRole("button", { name: "Open original email" }).count(), 0);
  }
}

test("page to an older Gmail message, ask local Jarvis, and reopen its exact source", t => verifyOlderEmail(t, false));
test("search Gmail by sender and subject, clear empty results, then ask about an older match", t => verifyOlderEmail(t, true));
