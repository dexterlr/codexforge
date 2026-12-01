/* eslint-disable @typescript-eslint/no-require-imports */
// Run against a disposable Work Assistant server with Edge, playwright-core and local Ollama.
// Set WORK_ASSISTANT_TEST_ORIGIN to that server, then node --test scripts/smoke-codexforge-work-notes.cjs.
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
const { createJarvisChatService } = require("@/lib/codexforge/jarvis-chat/jarvis-chat-service.server");
const { createJarvisChatPersistenceForTesting } = require("@/lib/codexforge/jarvis-chat/jarvis-chat-persistence.server");
const { createJarvisChatLifecycleAdapterForTesting } = require("@/lib/codexforge/jarvis-chat/jarvis-chat-private-alpha-adapter.server");
const { createPrivateAlphaOllamaProviderAdapter } = require("@/lib/codexforge/private-alpha/private-alpha-ollama-adapter.server");
const runtime = require("@/lib/codexforge/jarvis-chat/jarvis-chat-runtime.server");

const title = "Print handoff — cobalt proof";
const notes = title + "\nMira will send the cobalt proof by Tuesday at 14:20 UTC.\nThe studio chose matte paper.";
const decoyTitle = "Print handoff — amber proof";
const followup = "Who will send the proof, on which day and at what time? Use only our meeting notes.";

test("Work Assistant meeting notes", async t => {
  const base = new URL(process.env.WORK_ASSISTANT_TEST_ORIGIN);
  assert.equal(base.hostname, "127.0.0.1");
  assert.ok(base.port && base.port !== "3178", "Use a separate local server");
  const home = new URL("/work-assistant", base).href;
  const suffix = "work-notes-" + randomUUID();
  const testParent = path.resolve(".codexforge/private-alpha-tests");
  const testDir = path.resolve(testParent, suffix);
  assert.equal(path.dirname(testDir), testParent);
  t.after(() => fs.rm(testDir, { recursive: true, force: true }));
  process.env.CODEXFORGE_JARVIS_CHAT_DETERMINISTIC_TEST_MODE = "1";
  process.env.CODEXFORGE_JARVIS_CHAT_DETERMINISTIC_TEST_SUFFIX = suffix;
  const loopback = net.createServer().listen(0, "127.0.0.1");
  await once(loopback, "listening");
  t.after(() => loopback.close());
  const modelCalls = [];
  let nextReplyFixture;
  const localFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (endpoint, options) => {
    const url = new URL(endpoint);
    assert.equal(url.origin, "http://127.0.0.1:11434");
    if (url.pathname === "/api/chat") {
      const request = JSON.parse(options.body);
      modelCalls.push(request);
      if (nextReplyFixture) {
        const content = nextReplyFixture;
        nextReplyFixture = undefined;
        return Response.json({ model: request.model, done: true, message: { role: "assistant", content } });
      }
    }
    return localFetch(endpoint, options);
  });
  const service = createJarvisChatService({
    persistence: createJarvisChatPersistenceForTesting(suffix),
    lifecycle: createJarvisChatLifecycleAdapterForTesting(suffix, createPrivateAlphaOllamaProviderAdapter()),
  });
  t.mock.method(runtime, "getJarvisChatRuntimeService", () => service);
  const handlers = {
    "jarvis-chat/status": require("@/app/api/codexforge/jarvis-chat/status/route"),
    "jarvis-chat/conversations": require("@/app/api/codexforge/jarvis-chat/conversations/route"),
    "jarvis-chat/conversations/:id": require("@/app/api/codexforge/jarvis-chat/conversations/[conversationId]/route"),
    "jarvis-chat/conversations/:id/actions": require("@/app/api/codexforge/jarvis-chat/conversations/[conversationId]/actions/route"),
  };
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: "block" });
  let createAttempts = 0;
  let actionAttempts = 0;
  let rejectNextCreate = false;
  let dropSavedResponse = false;
  let savedBeforeTimeout;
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
    assert.ok(handler, "Unexpected request " + req.method() + " " + endpoint);
    if (endpoint.endsWith("/actions") && req.method() === "POST") actionAttempts++;
    if (endpoint === "jarvis-chat/conversations" && req.method() === "POST") {
      createAttempts++;
      if (rejectNextCreate) {
        rejectNextCreate = false;
        return route.fulfill({ status: 503, json: { ok: false, error: { code: "fixture_interrupted", message: "Fixture interrupted the save." } } });
      }
    }
    const headers = { ...await req.allHeaders(), host: base.host };
    const request = new NextRequest(url, { method: req.method(), headers, body: req.postData() });
    const response = await handler(request, { params: Promise.resolve({ conversationId: id }) });
    if (dropSavedResponse && endpoint === "jarvis-chat/conversations" && req.method() === "POST") {
      dropSavedResponse = false;
      assert.equal(response.status, 201);
      const { result } = await response.json();
      assert.equal(result.replayed, false);
      savedBeforeTimeout = result.conversation.conversationId;
      const stored = await service.getConversation(savedBeforeTimeout);
      assert.equal(stored.turns[0].userMessage.text, req.postDataJSON().message);
      return route.abort("timedout");
    }
    return route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
  });

  const chooseNotes = page => page.getByText("Summarize notes", { exact: true }).click();
  const notesMode = page => page.getByRole("radio", { name: /Summarize notes/ });
  const input = page => page.getByRole("textbox", { name: "Your notes" });
  const send = page => page.getByRole("button", { name: "Send", exact: true });
  const replies = page => page.getByRole("article", { name: "Jarvis reply" });
  async function paste(page, text) {
    await input(page).focus();
    await page.keyboard.insertText(text);
    assert.equal(await input(page).inputValue(), text);
  }

  await t.test("summarize, close the tab, reopen the intended chat, and follow up locally", async () => {
    const page = await context.newPage();
    await page.goto(home);
    await chooseNotes(page);
    await paste(page, notes);
    await send(page).click();
    await replies(page).first().waitFor({ timeout: 180_000 });
    const summary = await replies(page).first().innerText();
    assert.match(summary, /matte/i);
    assert.match(summary, /Mira/i);
    const id = new URL(page.url()).searchParams.get("conversation");
    assert.match(id, /^[a-f0-9]{24}$/);
    await page.close();
    // Make the similarly named conversation the most recent one.
    await service.createConversation({ message: decoyTitle + "\nLevi will send it on Thursday." }, randomUUID());
    const returned = await context.newPage();
    await returned.goto(home);
    const history = returned.getByRole("complementary", { name: "Recent conversations" });
    await history.getByRole("link", { name: new RegExp(decoyTitle) }).waitFor();
    await history.getByRole("link", { name: new RegExp(title) }).click();
    await replies(returned).first().waitFor();
    assert.equal(new URL(returned.url()).searchParams.get("conversation"), id);
    assert.ok((await returned.getByRole("article", { name: "Your message" }).innerText()).includes(notes));
    assert.equal(await replies(returned).first().innerText(), summary);
    await returned.getByLabel("Ask a follow-up").fill(followup);
    await send(returned).click();
    await replies(returned).nth(1).waitFor({ timeout: 180_000 });
    const answer = await replies(returned).nth(1).locator("div").first().innerText();
    assert.match(answer, /Mira/i);
    assert.match(answer, /Tuesday/i);
    assert.match(answer, /(?:14:20|2:20\s*p\.?m)/i);
    assert.doesNotMatch(answer, /amber|Levi|Thursday/i);
    assert.equal(modelCalls.length, 2);
    const prompt = modelCalls[1].messages.map(m => m.content).join("\n");
    assert.ok(prompt.includes(notes) && prompt.includes(followup));
    assert.ok(!prompt.includes(decoyTitle));
    t.diagnostic("Local " + modelCalls[1].model + " follow-up: " + answer);
    await returned.close();
  });

  await t.test("empty notes, rejected save, reload recovery, successful retry, and cleared draft", async () => {
    const page = await context.newPage();
    await page.goto(home);
    await chooseNotes(page);
    const before = createAttempts;
    await input(page).fill("  \n  ");
    assert.equal(await send(page).isDisabled(), true);
    await input(page).press("Enter");
    assert.equal(createAttempts, before);
    const unfinished = "Packaging check\nSam will label the envelope.";
    await input(page).fill(unfinished);
    rejectNextCreate = true;
    await send(page).click();
    await page.getByRole("alert").filter({ hasText: "Fixture interrupted" }).waitFor();
    assert.equal(await input(page).inputValue(), unfinished);
    await page.reload();
    await page.getByRole("form", { name: "Start a Jarvis conversation" }).waitFor();
    await page.getByRole("complementary", { name: "Recent conversations" }).getByRole("link").first().waitFor();
    assert.ok(await notesMode(page).isChecked(), "An interrupted notes draft should reopen in Summarize notes");
    assert.equal(await input(page).inputValue(), unfinished);
    await send(page).click();
    await replies(page).first().waitFor({ timeout: 180_000 });
    assert.equal(createAttempts, before + 2);
    await page.getByRole("button", { name: "New chat", exact: true }).click();
    await chooseNotes(page);
    assert.equal(await input(page).inputValue(), "");
    await page.reload();
    await chooseNotes(page);
    assert.equal(await input(page).inputValue(), "");
    await page.close();
  });

  await t.test("switching tools, tab isolation, and explicitly discarding an unfinished draft", async () => {
    const page = await context.newPage();
    await page.goto(home);
    await chooseNotes(page);
    await page.getByRole("button", { name: "Use an example" }).click();
    const example = await input(page).inputValue();
    assert.ok(example.length > 0);
    await page.getByText("Ask a question", { exact: true }).click();
    await page.reload();
    await page.getByRole("textbox", { name: "Your question" }).waitFor();
    await chooseNotes(page);
    assert.equal(await input(page).inputValue(), example);
    await page.getByRole("complementary", { name: "Recent conversations" }).getByRole("link", { name: new RegExp(title) }).click();
    await replies(page).first().waitFor();
    assert.equal(await page.getByLabel("Ask a follow-up").inputValue(), "");
    assert.ok(!(await page.getByRole("list", { name: "Conversation messages" }).innerText()).includes(example));
    await page.getByRole("button", { name: "New chat", exact: true }).click();
    assert.equal(await input(page).inputValue(), example);
    const separate = await context.newPage();
    await separate.goto(home);
    await chooseNotes(separate);
    assert.equal(await input(separate).inputValue(), "");
    await separate.close();
    await page.getByRole("button", { name: "Discard draft" }).click();
    assert.equal(await send(page).isDisabled(), true);
    await page.reload();
    await chooseNotes(page);
    assert.equal(await input(page).inputValue(), "");
    await page.close();
  });

  await t.test("with tab storage blocked, notes can still be sent", async () => {
    const page = await context.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(window, "sessionStorage", {
        get() { throw new DOMException("Storage is blocked", "SecurityError"); },
      });
    });
    await page.goto(home);
    await chooseNotes(page);
    await paste(page, "Paper trial\nThe team picked recycled card.");
    await page.getByText(/Draft recovery is unavailable in this tab/).waitFor();
    await send(page).click();
    await replies(page).first().waitFor({ timeout: 180_000 });
    assert.match(await replies(page).first().innerText(), /recycled/i);
    await page.close();
  });

  for (const recovery of ["immediate retry", "retry after refresh", "open from Recent conversations"]) {
    await t.test("server saved the note but the browser timed out: " + recovery, async () => {
      const page = await context.newPage();
      const title = "Supply check " + recovery;
      const note = title + "\nKai ordered kraft envelopes.";
      // Even an identical pre-existing note belongs to a different save.
      const earlier = await service.createConversation({ message: note + "\n\nSummarize these notes. List any decisions and next steps mentioned." }, randomUUID());
      const initialModels = modelCalls.length;
      await page.goto(home);
      await chooseNotes(page);
      await paste(page, note);
      dropSavedResponse = true;
      await send(page).click();
      await page.getByRole("form", { name: "Start a Jarvis conversation" }).getByRole("alert").waitFor();
      assert.equal(await input(page).inputValue(), note);
      const committedId = savedBeforeTimeout;
      assert.ok(committedId && committedId !== earlier.conversation.conversationId);
      if (recovery === "retry after refresh") {
        await page.getByText("Plan a task", { exact: true }).click();
        await chooseNotes(page);
        await page.reload();
        await input(page).waitFor();
        assert.equal(await input(page).inputValue(), note);
        await page.getByText(/Choose Send again to resume this save/).waitFor();
      }
      if (recovery === "open from Recent conversations") {
        // Both rows have identical notes. The newest entry is the one just saved.
        const rows = page.getByRole("complementary").getByRole("link", { name: new RegExp(title) });
        await rows.nth(1).waitFor({ timeout: 6000 });
        await rows.first().click();
        await page.getByText("Send the saved message above to receive a local reply.").waitFor();
        assert.equal(new URL(page.url()).searchParams.get("conversation"), committedId);
        await send(page).click();
        await replies(page).first().waitFor({ timeout: 180_000 });
        await page.goBack();
        await input(page).waitFor();
        assert.equal(await input(page).inputValue(), note);
      }
      const actionsBeforeRetry = actionAttempts;
      await send(page).click();
      await replies(page).first().waitFor({ timeout: 180_000 });
      assert.equal(new URL(page.url()).searchParams.get("conversation"), committedId,
        "Retry must resolve to the original committed note");
      assert.equal((await service.listConversations()).filter(chat => chat.title === title).length, 2, "Only the earlier identical note and the original save should exist");
      const stored = await service.getConversation(committedId);
      assert.equal(stored.turns.length, 1);
      assert.equal(stored.turns[0].userMessage.text, (await service.getConversation(earlier.conversation.conversationId)).turns[0].userMessage.text);
      assert.equal(modelCalls.length, initialModels + 1);
      if (recovery === "open from Recent conversations") assert.equal(actionAttempts, actionsBeforeRetry,
        "Reopening an answered note must not attempt any further actions");
      await page.getByRole("button", { name: "New chat", exact: true }).click();
      await chooseNotes(page);
      assert.equal(await input(page).inputValue(), "");
      await page.close();
    });
  }

  await t.test("editing the note after a lost confirmation starts a separate intentional save", async () => {
    const page = await context.newPage();
    await page.goto(home);
    await chooseNotes(page);
    const heading = "Packing list revision";
    await paste(page, heading + "\nOrder green tags.");
    dropSavedResponse = true;
    await send(page).click();
    await page.getByRole("form", { name: "Start a Jarvis conversation" }).getByRole("alert").waitFor();
    const originalId = savedBeforeTimeout;
    await input(page).fill(heading + "\nOrder purple tags.");
    await send(page).click();
    await replies(page).first().waitFor({ timeout: 180_000 });
    const editedId = new URL(page.url()).searchParams.get("conversation");
    assert.notEqual(editedId, originalId);
    assert.match((await service.getConversation(originalId)).turns[0].userMessage.text, /green tags/);
    assert.match((await service.getConversation(editedId)).turns[0].userMessage.text, /purple tags/);
    assert.equal((await service.listConversations()).filter(chat => chat.title === heading).length, 2);
    await page.close();
  });

  await t.test("choose same-title notes by visible content, find them farther back, and return to an unsent draft", async () => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 390, height: 720 });
    const heading = "Production check-in";
    const intended = "Teal cartons go to the north studio on Monday.";
    const other = "Coral sleeves go to the south studio on Tuesday.";
    await page.goto(home);
    for (const detail of [intended, other]) {
      await chooseNotes(page);
      await paste(page, heading + "\n" + detail);
      await send(page).click();
      await replies(page).first().waitFor({ timeout: 180_000 });
      await page.getByRole("button", { name: "New chat", exact: true }).click();
    }
    const aside = page.getByRole("complementary");
    const twins = aside.getByRole("link", { name: new RegExp(heading) });
    await twins.nth(1).waitFor();
    const labels = await twins.allInnerTexts();
    assert.equal(labels.length, 2);
    assert.ok(labels.some(label => /teal cartons/i.test(label)) && labels.some(label => /coral sleeves/i.test(label)),
      "The two recent rows must show distinguishing content before opening either one. Visible rows: " + JSON.stringify(labels));

    for (let i = 0; i < 18; i++) {
      await service.createConversation({ message: "Studio booking " + (i + 1) + "\nReview the room calendar." }, randomUUID());
    }
    await page.reload();
    await chooseNotes(page);
    const draft = "Unsent supply notes\nCount the spare envelopes.";
    await paste(page, draft);
    await aside.getByRole("button", { name: "View all conversations" }).waitFor();
    assert.equal(await twins.count(), 0);
    await aside.getByRole("button", { name: "View all conversations" }).click();
    const target = aside.getByRole("link", { name: /teal cartons/i });
    const list = aside.getByRole("list");
    assert.ok((await target.boundingBox()).y - (await list.boundingBox()).y > 720, "Intended chat is more than a screen down");
    const search = aside.getByRole("searchbox", { name: /Search conversations/i });
    assert.ok(await search.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return document.activeElement === el && rect.top >= 0 && rect.bottom <= window.innerHeight;
    }), "Expanding a long list should put its search field in view and within keyboard reach");
    await search.fill("missing fixture phrase");
    await aside.getByText(/No matching conversations/).waitFor();
    assert.equal(await aside.getByRole("link").count(), 0);
    await search.fill(" TEAL  check-in ");
    assert.equal(await aside.getByRole("link").count(), 1);
    const excerpt = target.getByText(/teal cartons/i);
    await excerpt.scrollIntoViewIfNeeded();
    // A clipped preview or a match present only in the accessible name cannot identify the row on screen.
    assert.ok(await excerpt.evaluate(el => el.clientHeight >= el.scrollHeight && el.clientWidth >= el.scrollWidth));
    assert.match(await target.innerText(), /north studio/i);
    await target.click();
    const transcript = page.getByRole("list", { name: "Conversation messages" });
    await transcript.getByText(new RegExp(intended, "i")).first().waitFor();
    assert.doesNotMatch(await transcript.innerText(), /coral sleeves|spare envelopes/i);
    await page.goBack();
    await input(page).waitFor();
    assert.equal(await input(page).inputValue(), draft);
    assert.ok(await notesMode(page).isChecked());
    await page.close();
  });

  await t.test("notes, saved previews, wrapped reply items, and copying at desktop and phone widths", async () => {
    const page = await context.newPage();
    const widths = [1280, 390, 320];
    const note = "Materials review\nBook the studio.\nBring samples to the meeting.\nReview the materials list.\nCheck the proof before shipping.";
    await page.goto(home);
    await chooseNotes(page);
    await paste(page, note);
    for (const width of widths) {
      await page.setViewportSize({ width, height: 800 });
      assert.ok(await input(page).evaluate(el => el.scrollHeight <= el.clientHeight + 1), "All five lines visible at " + width);
    }
    const longNote = Array(30).fill("Review the studio materials.").join("\n");
    await input(page).fill(longNote);
    assert.ok(await input(page).evaluate(el => el.scrollHeight > el.clientHeight && el.clientHeight < window.innerHeight / 2));
    await input(page).fill(note);
    const step = "Mira will label every studio sample before the delivery on Tuesday afternoon so the print team can check all the materials before shipping.";
    const fence = "```\n1. **literal**\n```";
    const copiedText = "Next steps\n- Check the stock code MATTE.\n  1. " + step + "\n\n" + fence;
    nextReplyFixture = copiedText.replace("Next steps", "**Next steps**").replace("MATTE", "`MATTE`");
    await send(page).click();
    const reply = replies(page).first();
    await reply.waitFor({ timeout: 30_000 });
    assert.equal(await reply.locator("strong").innerText(), "Next steps");
    assert.equal(await reply.locator("code").innerText(), "MATTE");
    assert.ok((await reply.innerText()).includes(fence));
    const item = reply.getByText(step, { exact: true });
    for (const width of widths) {
      await page.setViewportSize({ width, height: 800 });
      assert.ok(await item.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const rects = [...range.getClientRects()];
        const lines = rects.filter((rect, i) => i === 0 || rect.top !== rects[i - 1].top);
        return lines.length > 1 && lines.every(line => Math.abs(line.left - lines[0].left) < 1)
          && lines[0].left >= el.previousElementSibling.getBoundingClientRect().right - 1;
      }), "Wrapped text aligns after the list number at " + width);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    }
    // Exercise the Copy reply button without writing to the operator's clipboard.
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async text => { window.fixtureCopiedReply = text; } },
    }));
    await reply.getByRole("button", { name: "Copy reply" }).click();
    await reply.getByText("Copied.", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.fixtureCopiedReply), copiedText);
    await page.getByRole("button", { name: "New chat", exact: true }).click();
    const row = page.getByRole("complementary").getByRole("link", { name: /Materials review/ });
    await row.waitFor();
    assert.match(await row.innerText(), /Next steps/);
    if (await page.getByRole("button", { name: "View all conversations" }).count()) {
      await page.getByRole("button", { name: "View all conversations" }).click();
      await page.getByRole("searchbox", { name: "Search conversations" }).fill("Materials MATTE.");
      assert.equal(await row.count(), 1);
    }
    assert.doesNotMatch(await row.innerText(), /\*\*Next steps\*\*|`MATTE`/);
    await page.close();
  });
});
