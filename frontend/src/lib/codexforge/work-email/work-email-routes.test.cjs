/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const net = require("node:net");
const { NextRequest } = require("next/server");
require("../../../../scripts/codexforge-brain-runtime.cjs");
const routes = require("@/app/api/codexforge/work-email/route");
const callback = require("@/app/api/codexforge/work-email/callback/route");
const inbox = require("@/app/api/codexforge/work-email/inbox/route");

test("saved chat mutations accept only the three fields of an account-bound Gmail reference", () => {
  const { validateJarvisChatCreateInput, validateJarvisChatActionInput } = require("@/lib/codexforge/jarvis-chat/jarvis-chat-policy");
  const source = { mailboxKey: "1".repeat(64), id: "123", fingerprint: "2".repeat(64) };
  for (const [parse, base] of [
    [validateJarvisChatCreateInput, { message: "Check the deadline." }],
    [validateJarvisChatActionInput, { action: "append-turn", expectedRevision: 1, contextMode: "conversation", message: "Check the deadline." }],
  ]) {
    assert.deepEqual(parse(base), base);
    assert.deepEqual(parse({ ...base, gmailSource: source }).gmailSource, source);
    for (const invalid of [null, { id: source.id, fingerprint: source.fingerprint }, { ...source, body: "extra" },
      { ...source, mailboxKey: "someone@example.invalid" }, { ...source, id: "" }, { ...source, fingerprint: "bad" }]) {
      assert.throws(() => parse({ ...base, gmailSource: invalid }), { code: "invalid_request" });
    }
  }
});

test("sign-in is bound to the browser, app origin and pending consent, and disconnect removes inbox access", async t => {
  const listener = net.createServer().listen(0, "127.0.0.1");
  t.after(() => listener.close());
  await once(listener, "listening");
  const host = "127.0.0.1:" + listener.address().port;
  const origin = "http://" + host;
  const api = origin + "/api/codexforge/work-email";
  const conversationId = "abcdef0123456789abcdef01";
  process.env.CODEXFORGE_AOL_CLIENT_ID = "fixture";
  process.env.CODEXFORGE_AOL_CLIENT_SECRET = "fixture-secret";
  function request(url, extraHeaders = {}, options = {}) {
    return new NextRequest(url, { ...options, headers: { host, ...extraHeaders } });
  }
  function action(actionName, cookie = "", originHeader = origin) {
    return routes.POST(request(api, { Cookie: cookie, Origin: originHeader, "Content-Type": "application/json" }, {
      method: "POST", body: JSON.stringify({ action: actionName, provider: "aol", conversationId }),
    }));
  }
  const initial = await action("connect");
  assert.equal(initial.status, 200);
  const cookie = initial.headers.get("set-cookie").split(";")[0];
  assert.match(initial.headers.get("set-cookie"), /HttpOnly/i);
  const authorize = new URL((await initial.json()).url);
  assert.equal(authorize.origin, "https://api.login.aol.com");
  assert.equal(authorize.searchParams.get("scope"), "openid email mail-r");
  assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authorize.searchParams.has("client_secret"), false);
  const redirect = new URL(authorize.searchParams.get("redirect_uri"));
  redirect.search = new URLSearchParams({ state: authorize.searchParams.get("state"), code: "single-use" }).toString();

  const contacted = [];
  t.mock.method(global, "fetch", async (url, options) => {
    contacted.push(url);
    if (url === "https://api.login.aol.com/oauth2/get_token") {
      assert.equal(options.body.get("code"), "single-use");
      assert.ok(options.body.get("code_verifier"));
      return Response.json({ access_token: "mock-access", token_type: "bearer", expires_in: 60, scope: "openid email mail-r" });
    }
    assert.equal(url, "https://api.login.aol.com/openid/v1/userinfo");
    assert.equal(options.headers.Authorization, "Bearer mock-access");
    return Response.json({ email: "fixture@example.invalid" });
  });
  assert.equal((await callback.GET(request(redirect))).headers.get("location"), origin + "/work-assistant?email=failed");
  assert.equal(contacted.length, 0);
  const done = await callback.GET(request(redirect, { Cookie: cookie, "Sec-Fetch-Site": "cross-site" }));
  assert.equal(done.status, 303);
  assert.equal(done.headers.get("location"), origin + "/work-assistant?email=connected&conversation=" + conversationId);
  assert.equal(done.headers.get("referrer-policy"), "no-referrer");
  assert.match((await callback.GET(request(redirect, { Cookie: cookie }))).headers.get("location"), /email=failed$/);
  assert.equal(contacted.length, 2);
  const status = await routes.GET(request(api, { Cookie: cookie })).json();
  assert.deepEqual(status.providers.find(row => row.id === "aol"), { id: "aol", configured: true, connected: true });
  assert.doesNotMatch(JSON.stringify(status), /fixture|mock-access|single-use/);
  assert.equal(routes.GET(request(api, { Cookie: cookie, "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal((await action("disconnect", cookie, "http://example.invalid")).status, 403);
  assert.equal((await inbox.GET(request(api + "/inbox?provider=aol"))).status, 401);
  assert.equal((await action("disconnect", cookie)).status, 200);
  assert.equal((await inbox.GET(request(api + "/inbox?provider=aol", { Cookie: cookie }))).status, 401);
});

test("Gmail inbox lists scope a search and its cursor to one field, and a final page has no continuation", async t => {
  const { newMailSession, MAIL_SESSION_COOKIE } = require("./work-email-session.server.ts");
  const listener = net.createServer().listen(0, "127.0.0.1");
  t.after(() => listener.close());
  await once(listener, "listening");
  const host = "127.0.0.1:" + listener.address().port;
  const origin = "http://" + host;
  const session = newMailSession(origin);
  const connection = { accessToken: "fixture", expiresAt: Date.now() + 60_000 };
  session.accounts.gmail = { connection };
  session.accounts.hotmail = { connection };
  const cursor = "fixture+/=?";
  const queries = [];
  const fetch = t.mock.method(global, "fetch", async (url, init) => {
    const request = new URL(url);
    assert.equal(request.hostname, "gmail.googleapis.com");
    assert.equal(init.method, "GET");
    assert.equal(request.searchParams.get("labelIds"), "INBOX");
    queries.push([request.searchParams.get("q"), request.searchParams.get("pageToken")]);
    return Response.json({});
  });
  async function read(query) {
    const req = new NextRequest(origin + "/api/codexforge/work-email/inbox?" + query, {
      headers: { host, Cookie: MAIL_SESSION_COOKIE + "=" + session.id, "Sec-Fetch-Site": "same-origin" },
    });
    return inbox.GET(req);
  }
  for (const query of [
    "provider=hotmail&pageToken=one", "provider=gmail&pageToken=", "provider=gmail&id=id&pageToken=one",
    "provider=gmail&pageToken=one&pageToken=two", "provider=hotmail&sender=Ana", "provider=gmail&id=id&subject=Proof",
    "provider=gmail&sender=Ana&subject=Proof", "provider=gmail&subject=one&subject=two", "provider=gmail&subject=",
    "provider=gmail&sender=%20%22%20", "provider=gmail&sender=Ana%00Sue", "provider=gmail&subject=" + "a".repeat(501),
    "provider=gmail&fingerprint=" + "a".repeat(64), "provider=hotmail&id=id&fingerprint=" + "a".repeat(64),
    "provider=gmail&id=id&fingerprint=nonsense", "provider=gmail&id=id&fingerprint=one&fingerprint=two",
  ]) {
    assert.equal((await read(query)).status, 400);
  }
  assert.equal(fetch.mock.callCount(), 0);
  const response = await read(new URLSearchParams({ provider: "gmail", pageToken: cursor }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { messages: [] });
  const sender = new URLSearchParams({ provider: "gmail", sender: "  ana+proof@example.invalid " });
  assert.equal((await read(sender)).status, 200);
  const subject = new URLSearchParams({ provider: "gmail", subject: 'June "proof" OR in:anywhere', pageToken: cursor });
  assert.equal((await read(subject)).status, 200);
  assert.deepEqual(queries, [
    [null, cursor], ['from:"ana+proof@example.invalid"', null], ['subject:"June proof OR in:anywhere"', cursor],
  ]);
});

test("AOL rejects a grant with write permission before looking up the address", async t => {
  const { finishAolConsent } = require("./work-email-aol-oauth.server.ts");
  const fetch = t.mock.method(global, "fetch", async () => Response.json({
    access_token: "test", expires_in: 60, token_type: "bearer", scope: "mail-r mail-w",
  }));
  await assert.rejects(finishAolConsent("http://localhost/callback", "fixture", "fixture"));
  assert.equal(fetch.mock.callCount(), 1);
});

test("the three inboxes are independent and a late sign-in cannot undo a disconnect", () => {
  const { newMailSession, findMailSession, startConsent, takeConsent } = require("./work-email-session.server.ts");
  const session = newMailSession("http://127.0.0.1:3178");
  const redirectUri = session.origin + "/api/codexforge/work-email/callback";
  assert.equal(findMailSession(session.id, "http://127.0.0.1:3000"), undefined);
  for (const provider of ["gmail", "hotmail", "aol"]) {
    startConsent(session, {
      state: provider, verifier: "fixture", provider, redirectUri, conversationId: null, expiresAt: Date.now() + 1000,
    });
  }
  const token = { accessToken: "fixture", expiresAt: Date.now() + 60_000 };
  const outstanding = takeConsent(session, "aol", redirectUri);
  delete session.accounts.aol;
  assert.equal(outstanding.save(token), false);
  for (const provider of ["gmail", "hotmail"]) {
    assert.equal(takeConsent(session, provider, redirectUri).save(token), true);
    assert.equal(session.accounts[provider].connection, token);
  }
  session.expiresAt = Date.now() - 1;
  assert.equal(findMailSession(session.id, session.origin), undefined);
});
