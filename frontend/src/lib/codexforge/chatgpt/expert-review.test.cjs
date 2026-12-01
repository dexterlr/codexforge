/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
require("../../../../scripts/codexforge-brain-runtime.cjs");
const { ExpertReviewError, parseExpertReviewRequest } = require("./expert-review.ts");
const { listReviewModels, requestExpertReview } = require("./review-provider.server.ts");
const input = { action: "review", profileId: "profile-one", model: "review-model", question: "Which check passed?", evidence: "fixture:123 passed.", confirmed: true, requestId: randomUUID() };
const reply = { id: input.requestId, model: input.model, text: "fixture:123 passed.", inputTokens: 56, outputTokens: 6 };

test("reviews require a specific account and explicit bounded evidence", () => {
  assert.deepEqual(parseExpertReviewRequest(input), input);
  for (const delta of [{ confirmed: false }, { question: " " }, { evidence: "x".repeat(1201) }, { history: [] }, { model: "" }, { requestId: "undefined" }, { profileId: "../one" }]) {
    assert.throws(() => parseExpertReviewRequest({ ...input, ...delta }));
  }
  assert.deepEqual(parseExpertReviewRequest({ action: "models", profileId: "profile-one" }), { action: "models", profileId: "profile-one" });
});

test("only account-visible catalog models can be selected", async () => {
  const result = await listReviewModels("synthetic", async (url, options) => {
    assert.equal(url, "https://api.openai.com/v1/models");
    assert.equal(options.headers.Authorization, "Bearer synthetic");
    return Response.json({
      models: [
        { slug: "expert", display_name: "Expert", visibility: "list" },
        { slug: "hidden", display_name: "Internal", visibility: "hide" },
        { slug: "expert", display_name: "Repeated", visibility: "list" }
      ]
    });
  });
  assert.deepEqual(result, [{ id: "expert", label: "Expert" }]);
});

function stream(events) {
  const bytes = Buffer.from(events.map(event => "data: " + JSON.stringify(event) + "\r\n\r\n").join(""));
  return new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.subarray(i, i + 3));
      controller.close();
    }
  }), { headers: { "content-type": "text/event-stream; charset=utf-8" } });
}
test("inference sends only the preview and returns measured usage on completion", async () => {
  const result = await requestExpertReview(input, "synthetic", async (url, options) => {
    assert.equal(url, "https://api.openai.com/v1/responses");
    const body = JSON.parse(options.body);
    assert.equal(options.redirect, "error");
    assert.equal(body.store, false);
    assert.equal(body.stream, true);
    assert.deepEqual(body.input, [{ role: "user", content: JSON.stringify({ question: input.question, evidence: input.evidence }) }]);
    assert.deepEqual(Object.keys(body).sort(), ["input", "instructions", "model", "store", "stream"]);
    return stream([{ type: "response.output_text.delta", delta: "fixture:123 " }, { type: "response.output_text.delta", delta: "passed." },
    { type: "response.completed", response: { status: "completed", usage: { input_tokens: 56, output_tokens: 6 } } }]);
  });
  assert.deepEqual(result, reply);
  await assert.rejects(requestExpertReview(input, "synthetic", async () => stream([{ type: "response.output_text.delta", delta: "partial" }])), /complete review/);
  await assert.rejects(requestExpertReview(input, "synthetic", async () => Response.json({ error: { code: "subscription_sharing_usage_limit_exceeded" } }, { status: 429 })),
    { status: 429, code: "review_limit" });
});

const native = path.join("build", "Release", "codexforge_creator_filesystem.node");
test("duplicate approvals run once and verified lessons require a completed receipt for the same profile", {
  skip: process.platform !== "win32" || !fs.existsSync(path.resolve(native)) ? "Requires the Windows filesystem addon" : false,
}, async () => {
  if (process.env.JARVIS_REVIEW_RECEIPT_TEST_CHILD === "1") {
    assert.equal(path.dirname(process.cwd()), os.tmpdir());
    assert.match(path.basename(process.cwd()), /^jarvis-review-receipts-test-/);
    const { runExpertReviewOnce, isCompletedChatGPTReview } = require("./review-receipts.server.ts");
    let calls = 0, release;
    const gate = new Promise(resolve => { release = resolve; });
    const generate = async () => { calls++; await gate; return reply; };
    const first = runExpertReviewOnce(input, generate);
    assert.equal(isCompletedChatGPTReview(input.profileId, input.requestId), false);
    await assert.rejects(runExpertReviewOnce(input, generate), { code: "review_pending" });
    release();
    assert.deepEqual(await first, reply);
    assert.deepEqual(await runExpertReviewOnce(input, generate), reply);
    assert.equal(isCompletedChatGPTReview(input.profileId, input.requestId), true);
    assert.equal(isCompletedChatGPTReview("profile-two", input.requestId), false);
    await assert.rejects(runExpertReviewOnce({ ...input, evidence: "Different" }, generate), { code: "review_changed" });
    assert.equal(calls, 1);
    const limited = { ...input, requestId: randomUUID() };
    await assert.rejects(runExpertReviewOnce(limited, async () => { throw new ExpertReviewError(429, "review_limit", "Usage limit reached."); }), { code: "review_limit" });
    await assert.rejects(runExpertReviewOnce(limited, generate), { code: "review_limit" });
    assert.equal(isCompletedChatGPTReview(limited.profileId, limited.requestId), false);
    assert.equal(calls, 1);
    return;
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-review-receipts-test-"));
  try {
    fs.mkdirSync(path.join(temp, "build", "Release"), { recursive: true });
    fs.copyFileSync(path.join(process.cwd(), native), path.join(temp, native));
    const child = spawnSync(process.execPath, ["--test", "--test-name-pattern=duplicate approvals", __filename], {
      cwd: temp, encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined, JARVIS_REVIEW_RECEIPT_TEST_CHILD: "1" }, timeout: 30_000,
    });
    assert.equal(child.status, 0, child.stdout + child.stderr);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
