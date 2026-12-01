/* eslint-disable @typescript-eslint/no-require-imports */
// node --test scripts/smoke-codexforge-brain-route-memory.cjs
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const purchase = [
  "## 2026-12-01 — Test purchase",
  "Decision: For the Jarvis purchase fixture, calculate in integer pence. The reserve limits how many items can be bought. It remains part of the closing cash balance.",
  "Worked: A local arithmetic check started with 6300 pence, reserved 1200, and bought four items at 1250 pence with one 75-pence fee. Closing cash was 1225 pence, of which 25 pence was free to spend. A fifth item would breach the reserve.",
  "Did not work: In the eight-task local review, GPT-OSS 120B with medium reasoning returned 25 pence for total remaining cash. That figure excluded the 1200-pence reserve."
].join("\n");
const bookings = [
  "## 2026-12-01 — Synthetic meeting fixture",
  "Decision: Use nonempty half-open intervals for the amber booking check.",
  "Did not work: The local scheduling check counted two adjoining appointments as overlapping."
].join("\n");
const proofs = [
  "## 2026-12-01 — Synthetic proof fixture",
  "Decision: Use matte paper for the cobalt proof.",
  "Worked: The local inspection passed the contrast check.",
  "## 2026-12-01 — Second proof fixture",
  "Decision: Use heavy paper for the cobalt proof cover.",
  "Worked: The cover folding check passed."
].join("\n");
const notes = [purchase, bookings, proofs].join("\n\n");
const noteFile = path.join("docs", "development", "project-memory.md");
const question = "For the amber booking check, do these half-open meeting intervals overlap?";
const variation = "In the amber booking check, would two half-open bookings conflict at 11 and 12?";
const numeric = pair => "For the amber booking check, do two nonempty half-open intervals " + pair + " overlap?";
const touching = numeric("[7, 12) and [12, 15)");
const method = "Method: Two half-open intervals overlap if a.start < b.end and b.start < a.end.\nCheck: Adjoining intervals do not overlap.";
const purchasePrompt = (start, reserve, cost, fee) => "In a fictional ledger I have £" + start + ". After keeping £" + reserve +
  " as a reserve, I may buy whole items at £" + cost + " each, with one flat £" + fee + " purchase fee. " +
  "Return only a JSON object with units (maximum whole items I can buy) and remainingPence (all cash left after buying).";

async function fixture(t) {
  assert.equal(path.dirname(process.cwd()), os.tmpdir());
  assert.match(path.basename(process.cwd()), /^brain-route-fixture-/);
  global.fetch = () => { throw new Error("Unexpected network request"); };
  require("./codexforge-brain-runtime.cjs").usePromptCompiler();
  assert.equal(require("@/lib/codexforge/server-safe-paths").CODEXFORGE_PROJECT_ROOT, process.cwd());
  const { lookupBrainRouteMemory: lookup, rememberBrainTeacherMethod: remember } = require("@/lib/codexforge/brain/learning/brain-route-memory.server");
  const { runExpertReviewOnce } = require("@/lib/codexforge/chatgpt/review-receipts.server");
  const { readProjectNoteMemory } = require("@/lib/codexforge/brain/learning/project-note-memory.server");
  const { writeDecisionSupersession } = require("@/lib/codexforge/brain/learning/decision-supersession.server");
  const profileId = "temporary-profile";
  async function complete(text) {
    const requestId = randomUUID();
    await runExpertReviewOnce({ action: "review", confirmed: true, profileId, requestId,
      model: "fixture-model", question: "Teach an interval method.", evidence: "An isolated generic interval example." },
    async () => ({ id: requestId, model: "fixture-model", text, inputTokens: 1, outputTokens: 1 }));
    return profileId + "/" + requestId;
  }
  if (process.argv.includes("--restart")) {
    const { receiptId, evidenceKey, learnedKey } = JSON.parse(fs.readFileSync("checkpoint.json", "utf8"));
    await t.test("restart reopens the original completed receipt for a fresh variation", async () => {
      const result = await lookup(variation);
      assert.ok(result.guidance.includes(receiptId));
      assert.ok(result.guidance.includes("a.start < b.end and b.start < a.end"));
      assert.equal(result.answer, null);
      assert.equal(result.evidenceKey, learnedKey);
      assert.equal((await lookup("Do the half-open bookings overlap if zero-duration intervals are valid?")).guidance, "");
      assert.equal((await lookup("Calculate a paint colour for my office.")).guidance, "");
    });
    await t.test("a current receipt answers numeric overlap using exact endpoint comparisons after restart", async () => {
      for (const [pair, expected] of [
        ["[7, 12) and [12, 15)", /^No\..*touch/], ["[12, 15) and [7, 12)", /^No\..*touch/],
        ["[-4, -1) and [0, 6)", /^No\..*gap/], ["[3, 4) and [0, 2)", /^No\..*gap/],
        ["[1, 4) and [3, 6)", /^Yes\..*overlap/], ["[0, 8) and [2, 3)", /^Yes\..*overlap/],
        ["[-1.5, 0.20) and [-1.50, 0.2)", /^Yes\..*overlap/],
        ["[9007199254740988, 9007199254740990) and [9007199254740990, 9007199254740991)", /^No\..*touch/],
        ["[-9007199254740991, -9007199254740989) and [-9007199254740990, 0)", /^Yes\..*overlap/],
        // These distinct internal endpoints round to the same binary float if parsed as decimals.
        ["[8.0, 8.000000000000002) and [8.000000000000001, 8.000000000000003)", /^Yes\..*overlap/]
      ]) {
        const result = await lookup(numeric(pair));
        assert.match(result.answer, expected, pair);
        assert.ok(result.answer.includes("[" + receiptId + "]"), pair);
        assert.equal(result.evidenceKey, learnedKey);
      }
      for (const prompt of [
        numeric("[9007199254740991, 9007199254740993) and [9007199254740992, 9007199254740994)"),
        numeric("[-9007199254740992, 0) and [-2, -1)"),
        numeric("[1.00000000000000001, 1.00000000000000003) and [0, 2)"),
        numeric("[2², 24) and [10, 23)"), numeric("[0, 1] and [1, 2)"),
        touching.replace("nonempty half-open", "closed"),
        numeric("[2, 2) and [1, 4)"), numeric("[4, 1) and [2, 6)"),
        touching + " Return only JSON.", touching.replace("overlap?", "overlap at 11 and 12?"),
        touching.replace("do two", "when do two")
      ]) assert.equal((await lookup(prompt)).answer, null, prompt);
      for (const phrase of ["intervals ", ""]) {
        const notation = touching.replace("two nonempty half-open intervals ", phrase);
        assert.match((await lookup(notation)).answer, /^No\..*touch/);
      }
      const how = await lookup(touching.replace("do two", "how do I test whether two"));
      assert.equal(how.answer, null);
      assert.ok(how.guidance.includes(receiptId));
    });
    await t.test("both nonempty spellings can promote and reuse the checked pair method", async () => {
      const scopedQuestion = spelling => "For the amber booking check, do two " + spelling + " half-open intervals overlap in the same time zone?";
      const joined = await lookup(scopedQuestion("nonempty"));
      assert.ok(joined.guidance.includes(receiptId));
      assert.deepEqual(await lookup(scopedQuestion("non-empty")), joined);
      for (const lead of ["How can we", "How do I"]) {
        const retry = "For the amber booking check, our overlap check failed. " + lead + " test whether two nonempty half-open meeting intervals overlap?";
        assert.deepEqual(await lookup(retry), joined);
      }
      for (const spelling of ["nonempty", "non-empty"]) {
        const scoped = scopedQuestion(spelling);
        const lookupResult = await lookup(scoped);
        const reply = method.replace("Two half-open", "Two " + spelling + " half-open");
        const newReceipt = await complete(reply);
        const saved = await remember({ question: scoped, method: reply, receiptId: newReceipt, evidenceKey: lookupResult.evidenceKey });
        assert.equal(saved.status, "verified", scoped);
      }
      const concrete = await lookup("For the amber booking check, do half-open intervals [1, 4) and [3, 6) overlap?");
      assert.match(concrete.guidance, /36 endpoint cases/);
    });
    await t.test("group, empty and cross-zone questions can neither reuse nor promote the pair rule", async () => {
      const broader = [
        "Do three nonempty half-open intervals overlap simultaneously?",
        "Can all 3 half-open bookings overlap at once?",
        "Do half-open intervals [1, 4), [2, 6) and [3, 5) overlap?",
        "Do two half-open intervals overlap if one may be empty?",
        "Do two half-open intervals overlap if an interval can have length 0?",
        "Can these half-open intervals [2, 2) and [1, 5) overlap?",
        "Do two half-open bookings overlap across different time zones?",
        "Do two nonempty half-open meetings overlap if one is in UTC and one in PST?",
        "Do two half-open intervals at 09:00+01:00 and 09:30-05:00 overlap?",
        "Our overlap check failed. The bookings use different local clocks. How do I test whether two nonempty half-open meeting intervals overlap?",
        "Our overlap check failed when a slot was empty. How do I test whether two half-open meeting intervals overlap?"
      ];
      const probeReceipt = await complete(method);
      for (const text of broader) {
        const prompt = "For the amber booking check, " + text;
        const result = await lookup(prompt);
        assert.equal(result.guidance, "", text);
        assert.equal(result.answer, null, text);
        const saved = await remember({ question: prompt, method, receiptId: probeReceipt, evidenceKey: result.evidenceKey });
        assert.equal(saved.status, "provisional", text);
      }
      assert.match((await lookup(variation)).guidance, /36 endpoint cases/);
    });
    await t.test("changed evidence and a superseding decision retire the learned method", async () => {
      fs.writeFileSync(noteFile, notes.replace("adjoining appointments", "back-to-back appointments"));
      const changed = await lookup(variation);
      assert.notEqual(changed.evidenceKey, evidenceKey);
      assert.equal(changed.guidance, "");
      assert.equal((await lookup(touching)).answer, null);
      assert.equal((await remember({ question, method, receiptId, evidenceKey })).status, "provisional");
      fs.writeFileSync(noteFile, notes + "\n## 2026-12-01 — Competing convention\nDecision: Count touching appointments as overlapping for the amber booking check.\n");
      const conflicted = await lookup(variation);
      assert.equal(conflicted.guidance, "");
      assert.equal(conflicted.answer, null);
      fs.writeFileSync(noteFile, notes);
      const decision = (await readProjectNoteMemory()).find(e => e.kind === "decision" && e.text.includes("half-open"));
      writeDecisionSupersession(decision, "Use closed intervals for the amber booking check.");
      const revised = await lookup(variation);
      assert.equal(revised.guidance, "");
      assert.equal((await lookup(touching)).answer, null);
      assert.notEqual(revised.evidenceKey, evidenceKey);
      const history = await lookup("Decision history for the amber booking check");
      assert.match(history.answer, /Current decision[^\n]*Use closed intervals/);
      assert.match(history.answer, /Earlier decision[^\n]*Use nonempty half-open/);
      assert.match(history.answer, /Earlier failed/);
    });
    await t.test("a missing original receipt disables its method even after restoring the source", async () => {
      const unscoped = "Do two nonempty half-open intervals overlap?";
      fs.writeFileSync(noteFile, purchase);
      // The old decision still exists in its history. Use a fresh isolated source namespace
      // for this receipt-revocation case rather than modifying that history.
      for (const owner of ["JARVIS_CHAT", "CREATOR"]) {
        process.env["CODEXFORGE_" + owner + "_DETERMINISTIC_TEST_MODE"] = "1";
        process.env["CODEXFORGE_" + owner + "_DETERMINISTIC_TEST_SUFFIX"] = "route-revocation";
      }
      const before = await lookup(unscoped);
      assert.equal((await remember({ question: unscoped, method, receiptId, evidenceKey: before.evidenceKey })).status, "verified");
      const learned = await lookup(unscoped);
      assert.ok(learned.guidance.includes(receiptId));
      const specific = "Do two half-open intervals [7, 12) and [12, 15) overlap?";
      assert.ok((await lookup(specific)).answer.includes(receiptId));
      const receipts = path.join(".codexforge", "chatgpt-review-receipts");
      const file = fs.readdirSync(receipts, { recursive: true }).find(file => file.endsWith(receiptId.split("/")[1] + ".json"));
      const receiptFile = path.join(receipts, file);
      const original = fs.readFileSync(receiptFile);
      const changed = JSON.parse(original);
      changed.review.text = method.replace("a.start <", "a.start <=");
      fs.writeFileSync(receiptFile, JSON.stringify(changed));
      assert.equal((await lookup(specific)).answer, null);
      fs.writeFileSync(receiptFile, original);
      assert.ok((await lookup(specific)).answer.includes(receiptId));
      fs.unlinkSync(receiptFile);
      const revoked = await lookup(unscoped);
      assert.equal(revoked.guidance, "");
      assert.equal((await lookup(specific)).answer, null);
      assert.notEqual(revoked.evidenceKey, learned.evidenceKey);
    });
    return;
  }
  fs.mkdirSync(path.dirname(noteFile), { recursive: true });
  fs.writeFileSync(noteFile, notes);
  await t.test("direct recall cites the right current decision and asks on unknown or ambiguous names", async () => {
    const entries = await readProjectNoteMemory();
    const current = await lookup("What did we decide about the cobalt proof?");
    assert.match(current.answer, /Use matte paper/);
    assert.ok(current.answer.includes(entries.find(e => e.text.startsWith("The local inspection")).id));
    assert.doesNotMatch(current.answer, /folding/);
    assert.equal((await lookup("Can you remind me what we decided about the cobalt proof?")).answer, current.answer);
    assert.match((await lookup("What did we decide about cobalt?")).answer, /Which current decision/);
    assert.match((await lookup("What did we decide about the missing binder?")).answer, /couldn’t identify/);
    assert.match((await lookup("What worked and what failed for the Jarvis purchase fixture?")).answer, /Current failed/);
    assert.equal((await lookup("Print another cobalt proof.")).answer, null);
    assert.equal((await lookup("What did we decide about the cobalt proof? Then create a new artwork.")).answer, null);
  });
  await t.test("a checked purchase uses current numbers, honours JSON, and distinguishes total from free cash", async () => {
    for (const [args, expected] of [
      [[63, 12, "12.50", "0.75"], { units: 4, remainingPence: 1225 }],
      [[84, 18, "15.50", "1.25"], { units: 4, remainingPence: 2075 }],
      [[20, 18, 5, 1], { units: 0, remainingPence: 2000 }],
      [[30, 18, 11, 1], { units: 1, remainingPence: 1800 }]
    ]) assert.deepEqual(JSON.parse((await lookup(purchasePrompt(...args))).answer), expected);
    const reordered = "Price 1550 pence, cash 8400 pence, reserve 1800 pence, one flat 125-pence purchase fee. Return JSON with units and remainingPence.";
    assert.deepEqual(JSON.parse((await lookup(reordered)).answer), { units: 4, remainingPence: 2075 });
    assert.equal((await lookup(reordered.replace("remainingPence", "remainingDollars"))).answer, null);
    assert.equal((await lookup("Should I reserve cash to buy an instrument someday?")).guidance, "");
    const unclear = await lookup("Cash £84, reserve £18, price £15.50, fee £1.25. What can I buy if some units qualify for a discount?");
    assert.equal(unclear.answer, null);
    assert.match(unclear.guidance, /Closing = opening - units × price - applied fee/);
    assert.match(unclear.guidance, /closing = spendable \+ reserve/);
    assert.match(unclear.guidance, /project-note:/);
    fs.writeFileSync(noteFile, notes.replace("Closing cash was 1225", "Closing cash was 25"));
    assert.equal((await lookup(purchasePrompt(84, 18, "15.50", "1.25"))).answer, null);
    fs.writeFileSync(noteFile, notes);
  });
  await t.test("only the completed receipt's independently checked predicate can become reusable guidance", async () => {
    const before = await lookup(question);
    const { evidenceKey } = before;
    assert.equal(before.guidance, "");
    assert.equal((await lookup(touching)).answer, null);
    assert.match(before.weakness.description, /adjoining appointments/);
    const receiptId = await complete(method);
    const save = { question, method, receiptId, evidenceKey };
    assert.equal((await remember({ ...save, receiptId: profileId + "/" + randomUUID() })).status, "rejected");
    assert.equal((await remember({ ...save, receiptId: "other-account/" + receiptId.split("/")[1] })).status, "rejected");
    assert.equal((await remember({ ...save, method: "Made-up reply" })).status, "rejected");
    const wrong = method.replace("a.start <", "a.start <=");
    const wrongId = await complete(wrong);
    assert.equal((await remember({ ...save, method: wrong, receiptId: wrongId })).status, "provisional");
    assert.equal((await lookup(variation)).guidance, "");
    assert.equal((await lookup(touching)).answer, null);
    assert.equal((await remember(save)).status, "verified");
    assert.equal((await remember(save)).status, "verified");
    const after = await lookup(variation);
    assert.ok(after.guidance.includes(receiptId));
    assert.ok(!after.guidance.includes("Check: Adjoining"));
    assert.equal(after.weakness, undefined);
    assert.equal((await readProjectNoteMemory()).filter(e => e.kind === "decision").length, 4);
    assert.notEqual(after.evidenceKey, evidenceKey);
    assert.equal((await remember({ ...save, evidenceKey: after.evidenceKey })).status, "verified");
    fs.writeFileSync("checkpoint.json", JSON.stringify({ receiptId, evidenceKey, learnedKey: after.evidenceKey }));
  });
  await t.test("the Jarvis router uses a direct answer or a checked method without consulting a teacher", async () => {
    const { prepareBrainChatTurn } = require("@/lib/codexforge/chatgpt/brain-chat-router.server");
    let consultations = 0;
    const unexpected = () => { consultations++; throw new Error("Unexpected teacher request"); };
    const route = text => prepareBrainChatTurn({ question: text, turnKey: randomUUID(), hasConversationContext: false },
      { lookup, remember, consult: unexpected, generate: unexpected });
    const direct = await route(purchasePrompt(84, 18, "15.50", "1.25"));
    assert.equal(direct.route, "memory");
    assert.deepEqual(JSON.parse(direct.answer), { units: 4, remainingPence: 2075 });
    const checked = await route(variation);
    assert.equal(checked.route, "local");
    assert.match(checked.guidance, /36 endpoint cases/);
    assert.equal(consultations, 0);
  });
}

function run() {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "brain-route-fixture-"));
  const binary = "build/Release/codexforge_creator_filesystem.node";
  try {
    fs.mkdirSync(path.dirname(path.join(workspace, binary)), { recursive: true });
    fs.copyFileSync(path.resolve(__dirname, "..", binary), path.join(workspace, binary));
    const env = { ...process.env, NODE_ENV: "test" };
    delete env.NODE_TEST_CONTEXT;
    for (const key of Object.keys(env)) if (/^CODEXFORGE_(JARVIS_CHAT|CREATOR)_DETERMINISTIC_TEST_/.test(key)) delete env[key];
    for (const phase of ["--fixture", "--restart"]) {
      const child = spawnSync(process.execPath, [__filename, phase], { cwd: workspace, env, encoding: "utf8", windowsHide: true, timeout: 60000 });
      assert.ifError(child.error);
      assert.equal(child.status, 0, child.stdout + child.stderr);
      console.log(child.stdout.trim());
    }
  } finally {
    assert.equal(path.dirname(workspace), os.tmpdir());
    fs.rmSync(workspace, { recursive: true, force: true });
  }
}

test("local Brain routing with isolated project memory and completed review receipts",
  process.argv.includes("--fixture") || process.argv.includes("--restart") ? fixture : run);
