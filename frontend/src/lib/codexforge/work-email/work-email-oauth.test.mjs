import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import "../../../../scripts/codexforge-brain-runtime.cjs";

const require = createRequire(import.meta.url);
const { beginEmailOAuth, finishEmailOAuth, listGmailInboxPage, listOAuthInbox, readOAuthMessage } = require("./work-email-oauth.server.ts");
const callback = "http://localhost:3000/api/codexforge/work-email/callback";
const readScope = "https://www.googleapis.com/auth/gmail.readonly";
const graphScope = "https://graph.microsoft.com/Mail.Read";
const json = value => Response.json(value);
const encoded = value => Buffer.from(value).toString("base64url");

test("OAuth uses a fresh state, PKCE and an explicit read-only scope for each provider", async t => {
  process.env.CODEXFORGE_GMAIL_CLIENT_ID = "fixture-gmail";
  process.env.CODEXFORGE_GMAIL_CLIENT_SECRET = "fixture-client-secret";
  process.env.CODEXFORGE_HOTMAIL_CLIENT_ID = "fixture-microsoft";
  for (const [provider, scope, host] of [
    ["gmail", readScope, "accounts.google.com"],
    ["hotmail", graphScope, "login.microsoftonline.com"],
  ]) {
    const flow = beginEmailOAuth(provider, callback);
    const url = new URL(flow.authorizationUrl);
    assert.equal(url.host, host);
    assert.equal(url.searchParams.get("scope"), scope);
    assert.equal(url.searchParams.get("redirect_uri"), callback);
    assert.equal(url.searchParams.get("state"), flow.state);
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.equal(url.searchParams.get("code_challenge"), createHash("sha256").update(flow.verifier).digest("base64url"));
    assert.ok(!flow.authorizationUrl.includes("fixture-client-secret"));
    assert.notEqual(flow.state, beginEmailOAuth(provider, callback).state);
    assert.throws(() => beginEmailOAuth(provider, "https://example.org/api/codexforge/work-email/callback"));
    let grant = provider === "gmail" ? readScope : "Mail.Read";
    const fetchMock = t.mock.method(globalThis, "fetch", async (endpoint, init) => {
      assert.equal(new URL(endpoint).hostname, provider === "gmail" ? "oauth2.googleapis.com" : "login.microsoftonline.com");
      assert.equal(init.method, "POST");
      assert.equal(init.redirect, "error");
      assert.equal(init.body.get("code_verifier"), flow.verifier);
      return json({ access_token: "fixture-access", expires_in: 1200, token_type: "Bearer", scope: grant });
    });
    const token = await finishEmailOAuth(provider, callback, "fixture-code", flow.verifier);
    assert.equal(token.accessToken, "fixture-access");
    assert.ok(token.expiresAt > Date.now());
    for (grant of [grant + " Mail.Send", "", undefined]) {
      await assert.rejects(finishEmailOAuth(provider, callback, "fixture-code", flow.verifier), { status: 403 });
    }
    fetchMock.mock.restore();
  }
});

test("Gmail lists inbox headers and previews only an inline body", async t => {
  let kind = "multipart";
  t.mock.method(globalThis, "fetch", async (endpoint, init) => {
    const url = new URL(endpoint);
    assert.equal(url.hostname, "gmail.googleapis.com");
    assert.equal(init.method, "GET");
    assert.equal(init.cache, "no-store");
    assert.equal(init.headers.get("Authorization"), "Bearer fixture-access");
    if (url.pathname.endsWith("/messages")) {
      assert.equal(url.searchParams.get("labelIds"), "INBOX");
      assert.equal(url.searchParams.get("fields"), "messages/id,nextPageToken");
      return json({ messages: [{ id: "123" }, { id: "456" }] });
    }
    if (url.pathname.endsWith("/456")) return new Response(null, { status: 404 });
    assert.ok(url.pathname.endsWith("/123"));
    const message = { id: "123", internalDate: "1700000000000", labelIds: ["INBOX"] };
    if (url.searchParams.get("format") === "metadata") {
      assert.deepEqual(url.searchParams.getAll("metadataHeaders"), ["From", "Subject"]);
      return json({ ...message, payload: { headers: [{ name: "from", value: "Team" }, { name: "subject", value: "Review" }] } });
    }
    assert.equal(url.searchParams.get("format"), "full");
    const html = { mimeType: "text/html", body: { data: encoded('<p>See <a href="https://example.org">agenda</a></p><img src="tracker"><script>secret</script>') } };
    const inline = { mimeType: "text/plain", body: { data: encoded("Plain message") } };
    if (kind === "moved") return json({ ...message, labelIds: ["TRASH"] });
    if (kind === "html") return json({ ...message, payload: html });
    const parts = [
      { ...inline, filename: "private.txt", body: { data: encoded("attachment text") } },
      { mimeType: "message/rfc822", parts: [inline] }, html, inline,
    ];
    return json({ ...message, payload: { mimeType: "multipart/mixed", parts } });
  });
  assert.deepEqual(await listOAuthInbox("gmail", "fixture-access"), [
    { id: "123", from: "Team", subject: "Review", date: "2023-11-14T22:13:20.000Z" },
  ]);
  assert.equal((await readOAuthMessage("gmail", "fixture-access", "123")).body, "Plain message");
  kind = "html";
  assert.equal((await readOAuthMessage("gmail", "fixture-access", "123")).body, "See agenda");
  kind = "moved";
  await assert.rejects(readOAuthMessage("gmail", "fixture-access", "123"), { status: 404 });
});

test("Gmail forwards the opaque cursor and retains one even when every message in the page moved", async t => {
  const cursor = "sample+/= ?";
  t.mock.method(globalThis, "fetch", async (endpoint, init) => {
    const url = new URL(endpoint);
    assert.equal(init.method, "GET");
    if (url.pathname.endsWith("/messages/first")) return new Response(null, { status: 404 });
    assert.equal(url.searchParams.get("labelIds"), "INBOX");
    assert.equal(url.searchParams.get("maxResults"), "10");
    if (!url.searchParams.has("pageToken")) return json({ messages: [{ id: "first" }], nextPageToken: cursor });
    assert.equal(url.searchParams.get("pageToken"), cursor);
    return json({});
  });
  const first = await listGmailInboxPage("fixture-access");
  assert.deepEqual(first, { messages: [], nextPageToken: cursor });
  const last = await listGmailInboxPage("fixture-access", first.nextPageToken);
  assert.deepEqual(last.messages, []);
  assert.equal(last.nextPageToken, undefined);
});

test("Hotmail uses inbox-scoped GET, requests text, caps the preview and returns a safe expiry error", async t => {
  let expired = false;
  const saved = { id: "a+=", from: { emailAddress: { name: "Sam", address: "sam@example.org" } }, subject: "Test", receivedDateTime: "2025-05-01T12:00:00Z" };
  t.mock.method(globalThis, "fetch", async (endpoint, init) => {
    const url = new URL(endpoint);
    assert.equal(url.hostname, "graph.microsoft.com");
    assert.equal(init.method, "GET");
    if (expired) return new Response("private provider response", { status: 401 });
    if (url.pathname.endsWith("/messages")) {
      assert.equal(url.searchParams.get("$select"), "id,subject,from,receivedDateTime");
      assert.equal(url.searchParams.get("$orderby"), "receivedDateTime desc");
      return json({ value: [saved] });
    }
    assert.ok(url.pathname.endsWith("/me/mailFolders/inbox/messages/a%2B%3D"));
    assert.equal(init.headers.get("Prefer"), 'outlook.body-content-type="text"');
    return json({ ...saved, body: { contentType: "text", content: "A".repeat(9000) } });
  });
  const [summary] = await listOAuthInbox("hotmail", "fixture-access");
  assert.equal(summary.from, "Sam <sam@example.org>");
  const message = await readOAuthMessage("hotmail", "fixture-access", summary.id);
  assert.equal(message.body.length, 8000);
  assert.equal(message.truncated, true);
  expired = true;
  await assert.rejects(listOAuthInbox("hotmail", "fixture-access"), error =>
    error.status === 401 && !error.message.includes("private provider response"));
});
