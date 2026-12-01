/* eslint-disable @typescript-eslint/no-require-imports */
// node --test scripts/smoke-codexforge-brain-verified-lesson.cjs
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

function runInTemporaryWorkspace() {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "brain-verified-lessons-"));
  const workspace = path.join(fixture, "workspace");
  const binary = "build/Release/codexforge_creator_filesystem.node";
  try {
    fs.mkdirSync(path.dirname(path.join(workspace, binary)), { recursive: true });
    fs.copyFileSync(path.resolve(__dirname, "..", binary), path.join(workspace, binary));
    const env = { ...process.env, NODE_ENV: "test" };
    delete env.NODE_TEST_CONTEXT;
    for (const key of Object.keys(env)) if (/^CODEXFORGE_(JARVIS_CHAT|CREATOR)_DETERMINISTIC_TEST_/.test(key)) delete env[key];
    const move = path.join(__dirname, "codexforge-brain-storage.cjs");
    for (const args of [[__filename, "--fixture"], [move, "move", path.join(fixture, "moved-volume")], [__filename, "--restart"]]) {
      const child = spawnSync(process.execPath, args, { cwd: workspace, env, encoding: "utf8", windowsHide: true, timeout: 45_000 });
      assert.ifError(child.error);
      assert.equal(child.status, 0, child.stderr + child.stdout);
      if (args[0] === __filename) console.log(child.stdout.trim());
    }
  } finally {
    // Windows releases the copied native binary only after its worker exits.
    assert.equal(path.dirname(fixture), path.resolve(os.tmpdir()));
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}

async function verify(t) {
  const workspace = process.cwd();
  const fixture = path.dirname(workspace);
  assert.equal(path.dirname(fixture), path.resolve(os.tmpdir()));
  assert.match(path.basename(fixture), /^brain-verified-lessons-/);
  const volume = path.join(fixture, "brain-volume");
  require("./codexforge-brain-runtime.cjs");
  assert.equal(require("@/lib/codexforge/server-safe-paths").CODEXFORGE_PROJECT_ROOT, workspace);
  const { storageLocation, selectStorage, withStorageMaintenance } = require("@/lib/codexforge/brain/learning/brain-storage.server");
  const { resolveJarvisCreatorRuntimeIdentity } = require("@/lib/codexforge/jarvis-chat/jarvis-creator-runtime-identity.server");
  assert.equal(resolveJarvisCreatorRuntimeIdentity().testSuffix, null, "Run in normal mode with the temporary workspace");
  const { runExpertReviewOnce } = require("@/lib/codexforge/chatgpt/review-receipts.server");
  const { readProjectMemoryFeed, readCodexProjectMemoryFeed } = require("@/lib/codexforge/brain/learning/project-learning.server");
  const { readVerifiedLessons } = require("@/lib/codexforge/brain/learning/verified-lesson.server");
  const { findSimilarWork } = require("@/lib/codexforge/brain/learning/similar-work");
  const { outcomeReportId } = require("@/lib/codexforge/brain/learning/outcome-identity");
  const { publishRecall, readPublishedRecall, recallSourceGenerations } = require("@/lib/codexforge/brain/learning/published-recall.server");
  const { POST } = require("@/app/api/codexforge/brain/learning/verified-lesson/route");
  const { readProjectNoteMemory } = require("@/lib/codexforge/brain/learning/project-note-memory.server");
  const publication = require("@/lib/codexforge/brain/learning/startup-context.server");
  if (process.argv.includes("--restart")) {
    const { input, lessonId } = JSON.parse(fs.readFileSync(path.join(fixture, "retry.json"), "utf8"));
    const { saveVerifiedLesson } = require("@/lib/codexforge/brain/learning/verified-lesson.server");
    assert.equal(storageLocation().container, path.join(fixture, "moved-volume"));
    assert.deepEqual(saveVerifiedLesson(input), { lessonId, replayed: true });
    assert.equal((await readProjectMemoryFeed()).result.filter(entry => entry.verifiedReview).length, 5);
    return;
  }
  assert.equal(storageLocation(), null);
  const storeId = randomUUID();
  fs.mkdirSync(path.join(volume, ".codexforge/brain"), { recursive: true });
  fs.writeFileSync(path.join(volume, ".codexforge/brain/store-id"), storeId);
  withStorageMaintenance(() => selectStorage({ version: 1, container: volume, workspace, storeId }));
  const disk = path.join(volume, ".codexforge/brain/verified-lessons");
  const local = path.join(workspace, ".codexforge/brain/verified-lessons");
  const listener = net.createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  t.after(() => listener.close());
  const host = "127.0.0.1:" + listener.address().port;
  const origin = "http://" + host;
  async function send(input, headers = {}) {
    const response = await POST(new Request(origin + "/api/codexforge/brain/learning/verified-lesson", {
      method: "POST", headers: { Host: host, Origin: origin, "Content-Type": "application/json", ...headers }, body: JSON.stringify(input),
    }));
    return { status: response.status, body: await response.json() };
  }
  const profileId = "fixture-profile";
  const reviewId = randomUUID();
  const expertText = "Whole expert answer marker, intentionally absent from Brain.";
  const request = { action: "review", confirmed: true, profileId, requestId: reviewId, model: "fixture-model",
    question: "Private fixture question", evidence: "Private expert prompt context" };
  const input = { profileId, reviewId, decision: "Use matte paper for the cobalt proof.",
    evidence: "Print proof check PR-42", worked: "Matte paper preserved the cobalt ink.", failed: "Gloss paper smeared the cobalt ink." };

  await t.test("rejects unknown and pending reviews, unsafe fields and a different origin", async () => {
    assert.equal((await send(input)).status, 404);
    const pending = randomUUID();
    await assert.rejects(runExpertReviewOnce({ ...request, requestId: pending }, async () => { throw new Error("fixture interrupted"); }));
    assert.equal((await send({ ...input, reviewId: pending })).status, 404);
    for (const invalid of [{ answer: expertText }, { decision: "" }, { evidence: "" }, { worked: "", failed: "" },
      { worked: "x".repeat(481) }, { decision: "password: fake-fixture-secret" }]) {
      assert.equal((await send({ ...input, ...invalid })).status, 400);
    }
    assert.equal((await send(input, { Origin: "https://unrelated.invalid" })).status, 403);
    assert.ok(!fs.existsSync(disk));
  });

  await runExpertReviewOnce(request, async () => ({ id: reviewId, model: request.model, text: expertText, inputTokens: 10, outputTokens: 14 }));
  assert.ok(!fs.existsSync(disk), "Completing a review alone must never save a lesson");
  assert.equal((await send({ ...input, profileId: "different-profile" })).status, 404);
  let lessonId;
  await t.test("concurrent exact saves yield one durable lesson on the selected drive", async () => {
    const before = await recallSourceGenerations();
    assert.ok(!Object.hasOwn(before, "verified-lessons"));
    await publishRecall([], [], before);
    assert.deepEqual((await readPublishedRecall()).entries, []);
    const results = await Promise.all([send(input), send({ ...input, decision: " " + input.decision + " " })]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 201]);
    lessonId = results[0].body.result.lessonId;
    assert.ok(results.every(result => result.body.ok && result.body.result.lessonId === lessonId && result.body.result.replayed === (result.status === 200)));
    assert.equal(fs.readdirSync(disk).length, 1);
    assert.equal(fs.existsSync(local), false);
    const stored = fs.readFileSync(path.join(disk, fs.readdirSync(disk)[0]), "utf8");
    assert.deepEqual(JSON.parse(stored).lesson, input);
    for (const raw of [expertText, request.question, request.evidence]) assert.ok(!stored.includes(raw));
    assert.notEqual((await recallSourceGenerations())["verified-lessons"], before["verified-lessons"]);
    assert.equal(await readPublishedRecall(), null, "The old snapshot cannot claim to include the new lesson");
  });

  await t.test("general Brain feed and recall link the evidence and both outcomes to the decision", async () => {
    const feed = await readProjectMemoryFeed();
    const records = feed.result.filter(entry => entry.verifiedReview?.reviewId === reviewId);
    assert.equal(records.length, 3);
    for (const record of records) {
      assert.equal(record.sourceType, "brain-review");
      assert.equal(record.sourceId, "chatgpt-review:" + profileId + ":" + reviewId);
      assert.deepEqual(record.verifiedReview, { profileId, reviewId, evidence: input.evidence });
      assert.equal(record.relatedDecisionId, record.kind === "decision" ? null : lessonId);
    }
    assert.equal(records.find(entry => entry.id === lessonId).text, input.decision);
    assert.equal(records.find(entry => entry.kind === "worked").text, input.worked);
    assert.equal(records.find(entry => entry.kind === "did-not-work").text, input.failed);
    assert.equal(new Set(records.filter(entry => entry.kind !== "decision").map(outcomeReportId)).size, 1);
    const reminder = findSimilarWork(feed.result, "What worked and failed with matte paper for the cobalt proof?").find(item => item.decision.id === lessonId);
    assert.ok(reminder);
    assert.deepEqual(new Set(reminder.outcomes.map(({ entry }) => entry.text)), new Set([input.worked, input.failed]));
    assert.deepEqual((await readCodexProjectMemoryFeed()).result, []);
    assert.deepEqual(await readProjectNoteMemory(), []);
  });

  await t.test("publication retry keeps the same ID and disk record", async () => {
    const second = { ...input, decision: "Keep the cobalt proof flat.", worked: "", failed: "Folding left a crease." };
    const fail = t.mock.method(publication, "publishProjectStartupContext", async () => { throw new Error("fixture busy"); });
    try { assert.equal((await send(second)).body.error.code, "briefing_pending"); } finally { fail.mock.restore(); }
    const retry = await send(second);
    assert.equal(retry.status, 200);
    assert.ok(retry.body.result.replayed && retry.body.result.lessonId !== lessonId);
    assert.equal(fs.readdirSync(disk).length, 2);
    assert.equal(readVerifiedLessons().length, 5);
  });

  await t.test("test namespaces and an offline selected drive stay isolated", async () => {
    for (const owner of ["JARVIS_CHAT", "CREATOR"]) {
      process.env["CODEXFORGE_" + owner + "_DETERMINISTIC_TEST_MODE"] = "1";
      process.env["CODEXFORGE_" + owner + "_DETERMINISTIC_TEST_SUFFIX"] = "verified-fixture";
    }
    assert.deepEqual(readVerifiedLessons(), []);
    for (const owner of ["JARVIS_CHAT", "CREATOR"]) {
      delete process.env["CODEXFORGE_" + owner + "_DETERMINISTIC_TEST_MODE"];
      delete process.env["CODEXFORGE_" + owner + "_DETERMINISTIC_TEST_SUFFIX"];
    }
    const marker = path.join(volume, ".codexforge/brain/store-id");
    fs.writeFileSync(marker, randomUUID());
    assert.equal((await send(input)).body.error.code, "brain_storage_unavailable");
    assert.equal(fs.existsSync(local), false);
    fs.writeFileSync(marker, storeId);
    assert.equal((await send(input)).body.result.lessonId, lessonId);
  });
  fs.writeFileSync(path.join(fixture, "retry.json"), JSON.stringify({ input, lessonId }));
}

test("verified expert lessons, including restart on the configured Brain volume",
  process.argv.includes("--fixture") || process.argv.includes("--restart") ? verify : runInTemporaryWorkspace);
