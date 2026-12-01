/* eslint-disable @typescript-eslint/no-require-imports */
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const {
  createHash,
  createSign,
  generateKeyPairSync,
} = require("node:crypto");
const { spawn } = require("node:child_process");
const { mkdtemp, rm } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
require("../../../../scripts/codexforge-brain-runtime.cjs");

const {
  ChatGPTAccountsError,
  createChatGPTAccountsServiceForTesting,
} = require("./accounts.server.ts");
const {
  assertChatGPTAccountsRequest,
} = require("./accounts-http.server.ts");

const roots = [];
after(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function base64urlJson(value) {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function signIdToken(privateKey, claims, kid = "fixture-key") {
  const header = base64urlJson({ alg: "RS256", kid, typ: "JWT" });
  const payload = base64urlJson(claims);
  const signingInput = `${header}.${payload}`;
  const signature = createSign("RSA-SHA256")
    .update(signingInput, "ascii")
    .end()
    .sign(privateKey)
    .toString("base64url");
  return `${signingInput}.${signature}`;
}

function createFixtureTransport(now) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const publicJwk = publicKey.export({ format: "jwk" });
  publicJwk.kid = "fixture-key";
  publicJwk.alg = "RS256";
  publicJwk.use = "sig";
  const grants = new Map();
  const calls = [];
  const scopes =
    "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";

  function setGrant(code, grant) {
    grants.set(code, grant);
  }

  async function fetchFn(url, init = {}) {
    const target = String(url);
    calls.push({ target, init });
    if (target === "https://auth.openai.com/.well-known/openid-configuration") {
      return json({
        issuer: "https://auth.openai.com",
        authorization_endpoint: "https://auth.openai.com/api/accounts/authorize",
        token_endpoint: "https://auth.openai.com/api/accounts/oauth/token",
        jwks_uri: "https://auth.openai.com/.well-known/jwks.json",
        revocation_endpoint: "https://auth.openai.com/api/accounts/oauth/revoke",
      });
    }
    if (target === "https://auth.openai.com/.well-known/jwks.json") {
      return json({ keys: [publicJwk] });
    }
    if (target === "https://auth.openai.com/api/accounts/oauth/revoke") {
      return new Response("", { status: 200 });
    }
    if (target !== "https://auth.openai.com/api/accounts/oauth/token") {
      throw new Error(`Unexpected fixture target: ${target}`);
    }
    const body = new URLSearchParams(String(init.body));
    if (body.get("grant_type") === "refresh_token") {
      assert.equal(body.has("scope"), false);
      return json({
        access_token: "access_refreshed",
        refresh_token: "refresh_rotated",
        token_type: "Bearer",
        expires_in: 3600,
        scope: scopes,
      });
    }
    const code = body.get("code");
    const grant = grants.get(code);
    assert.ok(grant, `missing synthetic grant for ${code}`);
    const issuedAt = Math.floor(now() / 1000);
    assert.equal(body.get("grant_type"), "authorization_code");
    assert.equal(body.get("redirect_uri"), callbackUrl());
    assert.equal(body.get("resource"), "https://api.openai.com/v1");
    assert.equal(body.get("client_id"), grant.expectedClientId);
    const verifier = body.get("code_verifier");
    assert.match(verifier, /^[A-Za-z0-9_-]{43,128}$/u);
    assert.equal(
      createHash("sha256").update(verifier, "ascii").digest("base64url"),
      grant.codeChallenge
    );
    const claims = {
      iss: grant.issuer ?? "https://auth.openai.com",
      aud: grant.audience ?? body.get("client_id"),
      sub: grant.subject,
      nonce: grant.nonce,
      iat: issuedAt,
      exp: issuedAt + 3600,
      email: grant.email,
      email_verified: true,
      name: grant.name,
    };
    const signer = grant.invalidSignature
      ? generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey
      : privateKey;
    return json({
      access_token: `access_${code}`,
      refresh_token: `refresh_${code}`,
      id_token: signIdToken(signer, claims),
      token_type: "Bearer",
      expires_in: 3600,
      scope: grant.missingPlanScope
        ? "openid profile email offline_access resource.invoke"
        : scopes,
    });
  }

  return { fetchFn, setGrant, calls };
}

function callbackUrl() {
  return "http://127.0.0.1:3178/api/codexforge/chatgpt/callback";
}

test("three-account OAuth store validates exact identities, scopes, selection, refresh, and disconnect", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "codexforge-chatgpt-accounts-"));
  roots.push(root);
  let clock = Date.parse("2026-12-01T12:00:00.000Z");
  const now = () => clock;
  const transport = createFixtureTransport(now);
  const service = createChatGPTAccountsServiceForTesting({
    dataRoot: root,
    fetchFn: transport.fetchFn,
    now,
  });
  const firstHost = (await service.getStatus()).hostId;
  assert.match(firstHost, /^urn:uuid:/u);

  const profileIds = [];
  for (let index = 1; index <= 3; index += 1) {
    const begin = await service.beginAuthorization({ callbackUrl: callbackUrl() });
    const authorization = new URL(begin.authorizationUrl);
    assert.equal(authorization.origin, "https://auth.openai.com");
    assert.equal(authorization.pathname, "/api/accounts/authorize");
    assert.equal(authorization.searchParams.get("client_id"), "dynamic_agent_client");
    assert.equal(authorization.searchParams.get("agent_name_hint"), "Jarvis");
    assert.equal(authorization.searchParams.get("ext_agent_host_id"), firstHost);
    assert.equal(authorization.searchParams.get("redirect_uri"), callbackUrl());
    assert.equal(authorization.searchParams.get("resource"), "https://api.openai.com/v1");
    assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
    assert.equal(authorization.searchParams.has("id_token_hint"), false);
    assert.equal(authorization.searchParams.has("login_hint"), false);
    const verifierChallenge = authorization.searchParams.get("code_challenge");
    assert.match(verifierChallenge, /^[A-Za-z0-9_-]{43}$/u);
    const state = authorization.searchParams.get("state");
    const nonce = authorization.searchParams.get("nonce");
    const code = `code_${index}`;
    const issuedClientId =
      index === 3 ? "issued.client:workspace-3" : `oaiapp_workspace_${index}`;
    transport.setGrant(code, {
      nonce,
      codeChallenge: verifierChallenge,
      expectedClientId: issuedClientId,
      subject: `subject_${index}`,
      email: `person${index}@example.test`,
      name: `Person ${index}`,
    });
    const callback = await service.completeCallback({
      callbackUrl: callbackUrl(),
      state,
      code,
      clientId: issuedClientId,
    });
    assert.equal(callback.outcome, "connected");
    profileIds.push(callback.profileId);
  }

  const status = await service.getStatus();
  assert.equal(status.profiles.length, 3);
  assert.equal(status.activeProfileId, profileIds[2]);
  assert.deepEqual(
    status.profiles.map((profile) => profile.displayLabel),
    ["ChatGPT account 1", "ChatGPT account 2", "ChatGPT account 3"]
  );
  assert.deepEqual(
    status.profiles.map((profile) => profile.maskedEmail),
    ["p***@e***.test", "p***@e***.test", "p***@e***.test"]
  );
  assert.ok(status.profiles.every((profile) => profile.planUsageEnabled));
  const serializedStatus = JSON.stringify(status);
  for (const secret of ["access_", "refresh_", "oaiapp_", "subject_", "person1@example.test"]) {
    assert.equal(serializedStatus.includes(secret), false);
  }
  await assert.rejects(
    service.beginAuthorization({ callbackUrl: callbackUrl() }),
    (error) => error instanceof ChatGPTAccountsError && error.code === "profile_limit"
  );

  const selected = await service.selectProfile(profileIds[0]);
  assert.equal(selected.activeProfileId, profileIds[0]);
  await t.test("teacher consent follows the verified registration and reopens a Windows-protected result", {
    skip: process.platform !== "win32",
  }, async () => {
    const { createChatGPTAccountDataProtector } = require("./accounts.server.ts");
    const { createBrainTeacherPolicy } = require("./brain-teacher-policy.server.ts");
    const openPolicy = () => createBrainTeacherPolicy(service.withRegistrationSnapshot, createChatGPTAccountDataProtector(), now);
    const policy = openPolicy();
    const profileId = profileIds[0];
    assert.equal((await policy.getPolicy()).enabled, false);
    await policy.updatePolicy({ profileId, enabled: true, dailyLimit: 1 });
    let count = 0;
    const result = { id: "signed-fixture-review", model: "fixture", text: "Local fixture reply.", inputTokens: null, outputTokens: 0 };
    const generate = async id => {
      count++;
      assert.equal(id, profileId);
      assert.deepEqual(await service.getReviewAccess(id), { accessToken: "access_code_1" });
      return result;
    };
    assert.deepEqual(await policy.runBrainTeacherConsultation("signed-fixture-turn", generate), { result, reason: "completed", profileId });
    await service.selectProfile(profileIds[1]);
    assert.equal((await openPolicy().getPolicy()).enabled, false);
    assert.equal((await policy.runBrainTeacherConsultation("signed-fixture-turn", generate)).result, null);
    await service.selectProfile(profileId);
    assert.deepEqual(await openPolicy().runBrainTeacherConsultation("signed-fixture-turn", generate), { result, reason: "already_completed", profileId });
    assert.equal(count, 1);
  });
  assert.deepEqual(await service.getReviewAccess(profileIds[0]), {
    accessToken: "access_code_1",
  });
  await assert.rejects(
    service.getReviewAccess(profileIds[1]),
    (error) => error instanceof ChatGPTAccountsError && error.code === "review_access_denied"
  );

  const reauth = await service.beginAuthorization({
    callbackUrl: callbackUrl(),
    profileId: profileIds[0],
  });
  const reauthUrl = new URL(reauth.authorizationUrl);
  assert.equal(reauthUrl.searchParams.get("client_id"), "oaiapp_workspace_1");
  assert.equal(reauthUrl.searchParams.has("agent_name_hint"), false);
  assert.equal(reauthUrl.searchParams.has("id_token_hint"), false);
  transport.setGrant("reauth_bad_nonce", {
    nonce: "wrong_nonce",
    codeChallenge: reauthUrl.searchParams.get("code_challenge"),
    expectedClientId: "oaiapp_workspace_1",
    subject: "subject_1",
    email: "person1@example.test",
    name: "Person 1",
  });
  await assert.rejects(
    service.completeCallback({
      callbackUrl: callbackUrl(),
      state: reauthUrl.searchParams.get("state"),
      code: "reauth_bad_nonce",
    }),
    (error) => error instanceof ChatGPTAccountsError && error.code === "identity_invalid"
  );
  await assert.rejects(
    service.completeCallback({
      callbackUrl: callbackUrl(),
      state: reauthUrl.searchParams.get("state"),
      code: "reauth_bad_nonce",
    }),
    (error) => error instanceof ChatGPTAccountsError && error.code === "state_invalid"
  );

  async function rejectReauthorization(code, overrides, expectedCode) {
    const attempt = await service.beginAuthorization({
      callbackUrl: callbackUrl(),
      profileId: profileIds[0],
    });
    const attemptUrl = new URL(attempt.authorizationUrl);
    transport.setGrant(code, {
      nonce: attemptUrl.searchParams.get("nonce"),
      codeChallenge: attemptUrl.searchParams.get("code_challenge"),
      expectedClientId: "oaiapp_workspace_1",
      subject: "subject_1",
      email: "person1@example.test",
      name: "Person 1",
      ...overrides,
    });
    await assert.rejects(
      service.completeCallback({
        callbackUrl: callbackUrl(),
        state: attemptUrl.searchParams.get("state"),
        code,
      }),
      (error) => error instanceof ChatGPTAccountsError && error.code === expectedCode
    );
  }

  await rejectReauthorization(
    "reauth_bad_signature",
    { invalidSignature: true },
    "identity_invalid"
  );
  await rejectReauthorization(
    "reauth_bad_issuer",
    { issuer: "https://issuer.invalid" },
    "identity_invalid"
  );
  await rejectReauthorization(
    "reauth_bad_audience",
    { audience: "oaiapp_wrong_workspace" },
    "identity_invalid"
  );
  await rejectReauthorization(
    "reauth_missing_plan_scope",
    { missingPlanScope: true },
    "scope_invalid"
  );

  const beforeRefreshCalls = transport.calls.length;
  const refreshed = await service.refreshProfile(profileIds[0]);
  assert.equal(refreshed.activeProfileId, profileIds[0]);
  assert.deepEqual(await service.getReviewAccess(profileIds[0]), {
    accessToken: "access_refreshed",
  });
  assert.ok(transport.calls.length > beforeRefreshCalls);

  const disconnected = await service.disconnectProfile(profileIds[0]);
  assert.equal(disconnected.revocationConfirmed, true);
  assert.equal(disconnected.status.activeProfileId, null);
  assert.equal(disconnected.status.profiles[0].connected, false);
  await assert.rejects(
    service.getReviewAccess(profileIds[0]),
    (error) => error instanceof ChatGPTAccountsError && error.code === "review_access_denied"
  );

  const reopened = createChatGPTAccountsServiceForTesting({
    dataRoot: root,
    fetchFn: transport.fetchFn,
    now,
  });
  const reopenedStatus = await reopened.getStatus();
  assert.equal(reopenedStatus.hostId, firstHost);
  assert.equal(reopenedStatus.profiles.length, 3);
});

test("loopback account route guard rejects cross-origin mutation and callback aliases", () => {
  const good = new Request("http://127.0.0.1:3178/api/codexforge/chatgpt/accounts", {
    method: "POST",
    headers: {
      Host: "127.0.0.1:3178",
      Origin: "http://127.0.0.1:3178",
      "Sec-Fetch-Site": "same-origin",
    },
  });
  const context = assertChatGPTAccountsRequest(good, "write", ["127.0.0.1"]);
  assert.equal(context.callbackUrl, callbackUrl());

  const crossOrigin = new Request("http://127.0.0.1:3178/api/codexforge/chatgpt/accounts", {
    method: "POST",
    headers: {
      Host: "127.0.0.1:3178",
      Origin: "http://evil.invalid",
      "Sec-Fetch-Site": "cross-site",
    },
  });
  assert.throws(() =>
    assertChatGPTAccountsRequest(crossOrigin, "write", ["127.0.0.1"])
  );

  const localhost = new Request("http://localhost:3178/api/codexforge/chatgpt/accounts", {
    method: "POST",
    headers: {
      Host: "localhost:3178",
      Origin: "http://localhost:3178",
      "Sec-Fetch-Site": "same-origin",
    },
  });
  const aliasContext = assertChatGPTAccountsRequest(localhost, "write", ["127.0.0.1"]);
  assert.equal(aliasContext.origin, "http://localhost:3178");
  assert.equal(aliasContext.callbackUrl, callbackUrl());
});

function startPowerShell(script, args, stdinValue) {
  const child = spawn(
    "powershell.exe",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...args],
    { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }
  );
  if (stdinValue !== undefined) child.stdin.end(stdinValue, "ascii");
  return child;
}

function collect(child) {
  return new Promise((resolve, reject) => {
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (value) => stdout.push(value));
    child.stderr.on("data", (value) => stderr.push(value));
    child.once("error", reject);
    child.once("exit", (code) =>
      resolve({
        code,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      })
    );
  });
}

function waitReady(child) {
  return new Promise((resolve, reject) => {
    let output = "";
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error("lock helper timeout"));
    }, 5000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (/READY\r?\n/u.test(output)) {
        clearTimeout(timeout);
        resolve();
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`lock helper exited ${code}`));
    });
  });
}

test("Windows DPAPI round-trip is user-bound and process-bound lock recovers after owner exit", {
  skip: process.platform !== "win32",
}, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "codexforge-chatgpt-native-"));
  roots.push(root);
  const scripts = path.resolve(__dirname, "../../../../scripts");
  const dpapi = path.join(scripts, "codexforge-chatgpt-dpapi.ps1");
  const synthetic = Buffer.from("synthetic-token-not-a-real-credential", "utf8");
  const protectedResult = await collect(
    startPowerShell(dpapi, ["-Operation", "protect"], synthetic.toString("base64"))
  );
  assert.equal(protectedResult.code, 0);
  assert.equal(protectedResult.stdout.includes(synthetic.toString("base64")), false);
  const unprotectedResult = await collect(
    startPowerShell(dpapi, ["-Operation", "unprotect"], protectedResult.stdout.trim())
  );
  assert.equal(unprotectedResult.code, 0);
  assert.deepEqual(Buffer.from(unprotectedResult.stdout.trim(), "base64"), synthetic);

  const lockScript = path.join(scripts, "codexforge-chatgpt-account-lock.ps1");
  const lockFile = path.join(root, "accounts.lock");
  const first = startPowerShell(lockScript, ["-LockFile", lockFile]);
  const children = new Set([first]);
  t.after(() => {
    for (const child of children) {
      if (child.exitCode === null) child.kill();
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    }
  });
  await waitReady(first);
  const competingChild = startPowerShell(lockScript, ["-LockFile", lockFile], "release\n");
  children.add(competingChild);
  const competing = await collect(competingChild);
  assert.equal(competing.code, 2, "a live owner must not lose its lock");

  const firstExit = new Promise((resolve) => first.once("exit", resolve));
  first.kill();
  await firstExit;
  const recovered = startPowerShell(lockScript, ["-LockFile", lockFile]);
  children.add(recovered);
  await waitReady(recovered);
  const recoveredExit = new Promise((resolve) => recovered.once("exit", resolve));
  recovered.stdin.end("release\n", "utf8");
  await recoveredExit;
});
