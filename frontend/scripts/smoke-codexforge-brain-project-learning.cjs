"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const suffix = "brain-learning-" + randomUUID().slice(0, 12);
const testRoots = ["private-alpha-tests", "creator-tests", "brain-tests"].map(name => path.join(root, ".codexforge", name, suffix));
assert(testRoots.every(dir => !fs.existsSync(dir)));
process.env.NODE_ENV = "test";
for (const owner of ["JARVIS_CHAT", "CREATOR"]) {
  process.env[`CODEXFORGE_${owner}_DETERMINISTIC_TEST_MODE`] = "1";
  process.env[`CODEXFORGE_${owner}_DETERMINISTIC_TEST_SUFFIX`] = suffix;
}

const resolve = Module._resolveFilename;
Module._resolveFilename = function(request, ...args) {
  return resolve.call(this, request.startsWith("@/") ? path.join(root, "src", request.slice(2)) : request, ...args);
};
const load = Module._load;
Module._load = function(request, ...args) {
  return request === "server-only" ? {} : load.call(this, request, ...args);
};
require.extensions[".ts"] = function(module, filename) {
  const source = fs.readFileSync(filename, "utf8");
  module._compile(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  }).outputText, filename);
};

const { GET } = require("@/app/api/codexforge/brain/learning/route.ts");
const { getJarvisChatRuntimeService } = require("@/lib/codexforge/jarvis-chat/jarvis-chat-runtime.server.ts");
const { extractConversationMemory, recallProjectMemory } = require("@/lib/codexforge/brain/learning/project-learning.ts");
const { projectMemoryGraph } = require("@/lib/codexforge/brain/learning/project-memory-graph.ts");
const { formatContext } = require("@/lib/codexforge/brain/learning/startup-context.server.ts");
const { linkProjectNoteReports, parseProjectNoteMemory, readProjectNoteMemory } = require("@/lib/codexforge/brain/learning/project-note-memory.server.ts");
const { createCreatorService } = require("@/lib/codexforge/creator/creator-service.server.ts");
const { createCreatorGenerationLifecycleAdapterForTesting } = require("@/lib/codexforge/creator/creator-private-alpha-adapter.server.ts");
const { getCreatorRuntimePersistence } = require("@/lib/codexforge/creator/creator-runtime.server.ts");

function checkChatRevisionStorage() {
  const { mergeRetainedChatMemory } = require("@/lib/codexforge/brain/learning/retained-chat-memory.server");
  const { writeDecisionSupersession, writeChatDecisionSupersession, withDecisionSupersessions } =
    require("@/lib/codexforge/brain/learning/decision-supersession.server");
  const thread = randomUUID();
  const first = { id: `codex-chat:${thread}:user:first:0`, text: "Use CSV for exports.", kind: "decision",
    relatedDecisionId: null, sourceId: thread, sourceType: "codex-chat", sourceLabel: "User message",
    at: "2020-04-01T10:00:00.000Z" };
  const change = { ...first, id: `codex-chat:${thread}:user:change:0`, text: "Actually use JSON instead.",
    at: "2020-04-02T10:00:00.000Z" };
  const oldOutcome = { ...first, id: `codex-chat:${thread}:user:old-report:0`, kind: "did-not-work",
    text: "CSV failed.", relatedDecisionId: first.id };
  const newOutcome = { ...change, id: `codex-chat:${thread}:user:new-report:0`, kind: "worked",
    text: "JSON worked.", relatedDecisionId: change.id };
  // Re-read an older, eight-field archive with richer conversation context available.
  const legacy = [first, change, oldOutcome, newOutcome];
  mergeRetainedChatMemory(thread, legacy, suffix);
  const updated = [first, { ...change, changeContextId: first.id }, oldOutcome, newOutcome];
  mergeRetainedChatMemory(thread, updated, suffix);
  mergeRetainedChatMemory(thread, updated, suffix);
  const archived = mergeRetainedChatMemory(thread, [], suffix);
  assert.equal(archived.length, 4);
  assert.equal(archived.find(entry => entry.id === change.id).changeContextId, first.id);
  assert.throws(() => mergeRetainedChatMemory(thread, [{ ...change, changeContextId: "foreign" }], suffix));
  const canonical = "Use JSON for exports.";
  const saved = writeChatDecisionSupersession(first, archived.find(entry => entry.id === change.id), canonical);
  assert.equal(saved.id, change.id);
  assert.equal(saved.sourceId, thread);
  assert.equal(saved.text, canonical);
  assert.deepEqual(writeChatDecisionSupersession(first, archived.find(e => e.id === change.id), canonical), saved);
  assert.equal(writeChatDecisionSupersession(first, { ...change, id: `codex-chat:${thread}:user:other:0` }, canonical), null);
  assert.throws(() => writeDecisionSupersession(first, canonical), e => e.status === 409);
  const reviewed = writeDecisionSupersession(saved, "Use XML for exports.");
  const jarvis = { ...change, id: "jarvis:another-chat:turn:0", sourceType: "jarvis", sourceId: "another-chat",
    at: new Date(Date.parse(reviewed.at) + 1000).toISOString(), sourceLabel: "Exports · Turn 1",
    text: "Replace XML with YAML for exports." };
  const last = writeChatDecisionSupersession(reviewed, jarvis, "Use YAML for exports.");
  const projected = new Map(withDecisionSupersessions([oldOutcome, newOutcome]).map(entry => [entry.id, entry]));
  assert.equal(projected.get(first.id).supersededByDecisionId, saved.id);
  assert.deepEqual(projected.get(saved.id), { ...saved, supersededByDecisionId: reviewed.id });
  assert.deepEqual(projected.get(reviewed.id), { ...reviewed, supersededByDecisionId: last.id });
  assert.deepEqual(projected.get(jarvis.id), last);
  assert.deepEqual(projected.get(oldOutcome.id), oldOutcome);
  assert.deepEqual(projected.get(newOutcome.id), newOutcome);
  console.log("PASS durable chat/manual/chat chain, original message attribution, stable retries and legacy archive enrichment");
}

function checkHistoricalChangeResolution() {
  const { reconcileChatDecisions } = require("@/lib/codexforge/brain/learning/chat-decision-history.server");
  const { writeDecisionSupersession } = require("@/lib/codexforge/brain/learning/decision-supersession.server");
  const { extractCodexChatMemory } = require("@/lib/codexforge/brain/learning/project-learning");
  const firstThread = randomUUID(), secondThread = randomUUID();
  function statements(thread, at, texts) {
    return extractCodexChatMemory(thread, texts.map(text => ({
      id: randomUUID(), turnId: randomUUID(), role: "user", at, text,
    })));
  }
  const [labels] = statements(firstThread, "2020-05-01T10:00:00.000Z", ["We decided to use red for envelope labels."]);
  const [receipts] = statements(secondThread, "2020-05-02T10:00:00.000Z", ["We decided to use red for printed receipts."]);
  const [ambiguous] = statements(randomUUID(), "2020-05-03T10:00:00.000Z", ["Use lime instead of red."]);
  const raw = [labels, receipts, ambiguous];
  const byId = entries => new Map(entries.map(entry => [entry.id, entry]));
  const initial = reconcileChatDecisions(raw);
  assert.equal(byId(initial).get(ambiguous.id).unresolvedDecisionChange, true);
  assert(!formatContext(initial).includes("lime"));
  assert(formatContext(initial).includes(labels.text) && formatContext(initial).includes(receipts.text));
  const reviewed = writeDecisionSupersession(labels, "Use silver for envelope labels.");
  // At the time of the lime message, both red settings were live. A later review cannot supply its missing scope.
  const replay = reconcileChatDecisions([...raw].reverse());
  const history = byId(replay);
  assert.equal(history.get(ambiguous.id).unresolvedDecisionChange, true, "An old ambiguous change became a new directive");
  assert.equal(history.get(ambiguous.id).supersedesDecisionId, undefined);
  assert.equal(history.get(labels.id).supersededByDecisionId, reviewed.id);
  assert.equal(history.get(receipts.id).supersededByDecisionId, undefined);
  const briefing = formatContext(replay);
  assert(briefing.includes(reviewed.text) && briefing.includes(receipts.text));
  assert(!briefing.includes("lime") && !briefing.includes(labels.text));

  const afterReview = new Date(Date.parse(reviewed.at) + 1000).toISOString();
  const [scoped, followup] = statements(randomUUID(), afterReview, [
    "Use cyan instead of red for printed receipts.", "Actually, use teal instead.",
  ]);
  assert.equal(followup.changeContextId, scoped.id);
  // Archive enumeration can return a same-timestamp successor before the decision it explicitly refers to.
  const current = reconcileChatDecisions([...raw, followup, scoped]);
  const chain = byId(current);
  assert.equal(chain.get(scoped.id).supersedesDecisionId, receipts.id);
  assert.equal(chain.get(scoped.id).text, "Use cyan for printed receipts.");
  assert.equal(chain.get(followup.id).supersedesDecisionId, scoped.id);
  assert.equal(chain.get(followup.id).text, "Use teal for printed receipts.");
  const latest = formatContext(current);
  assert(latest.includes(reviewed.text) && latest.includes("Use teal for printed receipts."));
  assert(!latest.includes("lime") && !latest.includes("cyan") && !latest.includes(receipts.text));
  console.log("PASS ambiguous decisions stay unresolved across later reviews, scoped chat changes and equal-time successors");
}

function checkPlanningToExecution() {
  const { extractCodexChatMemory } = require("@/lib/codexforge/brain/learning/project-learning");
  const { mergeRetainedChatMemory } = require("@/lib/codexforge/brain/learning/retained-chat-memory.server");
  const { reconcileChatDecisions } = require("@/lib/codexforge/brain/learning/chat-decision-history.server");
  const { recallableProjectEntries } = require("@/lib/codexforge/brain/learning/chat-table-evidence");
  const { resolveDecisionChangeTarget } = require("@/lib/codexforge/brain/learning/decision-change");
  const { findSimilarWork, formatSimilarWorkReminder } = require("@/lib/codexforge/brain/learning/similar-work");
  const plan = "Draft a two-sentence plan to validate how the Brain software automatically learns from decisions on the existing page. Keep this planning-only.";
  const run = "can you run that test now and check the brain page saves the decision and what worked and failed, then open a new chat to see if it remembers the updated decision and both lessons while keeping this chat open";
  const reply = "> Project memory reports “TypeScript, storage integration tests, and browser checks passed” and records a follow-up to “test that a new chat reminds us what worked and what failed”.\n\n" +
    "State a decision and its reason in a project chat, report one success and one failure, then refresh the existing Brain page to check that it automatically saved the decision and linked both outcomes to it. " +
    "Revise the decision in chat, verify that the page marks the original as superseded, and start a new chat about the same work to check whether it recalls the revised decision and both lessons without prompting.";
  const worked = "TypeScript, storage integration tests, and browser checks passed.";
  const failed = "Two older checks still flag the Brain graph-loading effect and a Decision Log styling expectation.";
  const chatId = randomUUID();
  function message(id, turnId, role, text, minute) {
    return { id, turnId, role, text, at: new Date(Date.UTC(2026, 10, 28, 9, minute)).toISOString() };
  }
  const history = [
    { ...message("planning", "first", "user", plan, 0), origin: "delegated-task" },
    message("proposed-plan", "first", "assistant", reply, 1),
    message("execution", "second", "user", run, 2),
    message("results", "second", "assistant", worked + "\n" + failed, 3),
  ];
  const codex = extractCodexChatMemory(chatId, history);
  mergeRetainedChatMemory(chatId, codex, suffix);
  const archived = mergeRetainedChatMemory(chatId, [], suffix);
  const jarvis = extractConversationMemory({
    conversationId: randomUUID(), title: "Brain validation",
    turns: [plan, run, "For the Brain page, " + worked, "What failed: " + failed].map((text, index) => ({
      ordinal: index + 1, turnId: String(index), userMessage: {
        messageId: String(index), createdAt: history[index].at, text,
      },
    })),
  });
  const shortRuns = [
    "Run that test now.",
    "Actually, let’s go ahead and do it.",
    "On second thought, let’s go ahead with that test.",
    "On second thought, let’s run it.",
  ];
  const shortHistories = shortRuns.map(text => {
    const thread = randomUUID();
    // A pre-fix archive can already hold the report without either decision.
    const earlier = extractCodexChatMemory(thread, history.filter(item => item.id === "results"));
    mergeRetainedChatMemory(thread, earlier, suffix);
    const captured = extractCodexChatMemory(thread, history.map(item =>
      item.id === "execution" ? { ...item, text } : item));
    mergeRetainedChatMemory(thread, captured, suffix);
    return mergeRetainedChatMemory(thread, [], suffix);
  });
  for (const raw of [archived, jarvis, ...shortHistories]) {
    const sourceId = raw[0]?.sourceId;
    const reloaded = recallableProjectEntries(reconcileChatDecisions(raw)).filter(entry => entry.sourceId === sourceId);
    const current = reloaded.find(entry => entry.supersedesDecisionId);
    assert(current, "The request to run the planned test must become a replacement decision");
    const prior = reloaded.find(entry => entry.id === current.supersedesDecisionId);
    assert.match(prior?.text ?? "", /planning[- ]only/i);
    assert.equal(prior.supersededByDecisionId, current.id);
    assert.match(current.text, /run|execute/i);
    if (shortHistories.includes(raw)) {
      assert.match(current.text, /validate how the Brain software automatically learns from decisions on the existing page/i,
        "A bare go-ahead must retain the specific test it authorizes");
    }
    if (sourceId === chatId) {
      assert.match(prior.id, /:user:planning:\d+$/);
      assert.match(current.id, /:user:execution:\d+$/);
    }
    assert.deepEqual(reloaded.filter(entry => entry.relatedDecisionId === current.id).map(entry => entry.kind).sort(),
      ["did-not-work", "worked"], "The request is not itself an outcome and both actual reports stay with the run");
    assert.equal(reloaded.filter(entry => entry.kind !== "decision").length, 2, "An archived unlinked report counts only once after replay");
    const briefing = formatContext(reloaded);
    assert(briefing.includes(current.text) && briefing.includes(worked) && briefing.includes(failed));
    const request = raw.find(entry => entry.id === current.id).text;
    assert.deepEqual(current.planningRevision, { restriction: "Keep this planning-only.", request });
    assert(!briefing.split("\n").some(line => line.startsWith("- ") && line.includes(JSON.stringify(prior.text))),
      "The superseded plan must not be presented as a current decision");
    const recalled = findSimilarWork(reloaded, "Resume checking the Brain page and saved decisions.", randomUUID());
    const match = recalled.find(result => result.decision.id === current.id);
    assert.deepEqual(match?.outcomes.map(({ entry }) => entry.kind).sort(), ["did-not-work", "worked"]);
    for (const memory of [briefing, formatSimilarWorkReminder([match])]) {
      assert(memory.includes('Superseded instruction in that chat — "Keep this planning-only."'));
      assert(memory.includes("Operator’s replacement request — " + JSON.stringify(request)));
    }
  }
  const runEntry = archived.find(entry => entry.changeContextId);
  const otherPlan = jarvis.find(entry => /planning[- ]only/i.test(entry.text));
  assert.equal(resolveDecisionChangeTarget(runEntry, [otherPlan]).target, null,
    "A plan from a different conversation cannot stand in for a missing antecedent");

  const pass = "The Alder recall check passed for a saved decision.";
  const miss = "The Alder recall check failed for an empty history.";
  for (const [planAlder, runAlder] of [
    ["Let's plan how to test the Alder recall check.", "Actually, let's run it now."],
    ["Can you plan how to test the Alder recall check?", "Actually, let's run it now."],
    ["Let's plan the Alder recall check.", "Can you run it for me?"],
    ["Let's plan a test for the Alder recall check.", "Can you run the test we planned?"],
    ["Can you help us plan the Alder recall check?", "Please run it instead of just planning it."],
  ]) {
    const thread = randomUUID();
    const captured = extractCodexChatMemory(thread, [
      message("plan", "first", "user", planAlder, 0),
      message("proposal", "first", "assistant", "For the Alder recall check, use a saved decision and an empty history.", 1),
      message("run", "second", "user", runAlder, 2),
      message("report", "second", "assistant", pass + "\n" + miss, 3),
    ]);
    mergeRetainedChatMemory(thread, captured, suffix);
    const saved = mergeRetainedChatMemory(thread, [], suffix);
    const records = recallableProjectEntries(reconcileChatDecisions(saved)).filter(entry => entry.sourceId === thread);
    const prior = records.find(entry => entry.supersededByDecisionId);
    assert(prior, "An ordinary planning request must be superseded: " + planAlder);
    const current = records.find(entry => entry.id === prior.supersededByDecisionId);
    assert.equal(current?.supersedesDecisionId, prior.id);
    assert.deepEqual(current.planningRevision, { restriction: planAlder, request: runAlder });
    assert.match(prior.id, /:user:plan:0$/);
    assert.match(current.id, /:user:run:0$/);
    assert.match(current.text, /Alder recall check/i, "The execution decision must retain the operator's subject");
    const match = findSimilarWork(records, "What happened when we ran the Alder recall check?", randomUUID())
      .find(reminder => reminder.decision.id === current.id);
    assert(match, "A new chat must recall the execution decision for " + planAlder);
    const reminder = formatSimilarWorkReminder([match]);
    assert(reminder.includes(JSON.stringify(planAlder)), "The opening reminder must quote the original planning turn");
    assert(reminder.includes(JSON.stringify(runAlder)), "The opening reminder must quote the request to run the test");
    assert.deepEqual(new Set(match.outcomes.map(({ entry, decision }) => [entry.text, entry.kind, decision.id])), new Set([
      [pass, "worked", current.id], [miss, "did-not-work", current.id],
    ]));
    const edges = projectMemoryGraph(records).edges;
    for (const [text, label] of [[pass, "Worked"], [miss, "Didn’t work"]]) {
      const report = records.find(entry => entry.text === text);
      assert(edges.some(edge => edge.from === current.id && edge.to === report?.id && edge.label === label), text);
    }
  }
  console.log("PASS planning-to-execution supersession, durable version links and new-chat recall of both reports");
}

function checkConversationalChoiceRecall() {
  const { extractCodexChatMemory } = require("@/lib/codexforge/brain/learning/project-learning");
  const { mergeRetainedChatMemory } = require("@/lib/codexforge/brain/learning/retained-chat-memory.server");
  const { reconcileChatDecisions } = require("@/lib/codexforge/brain/learning/chat-decision-history.server");
  const { recallableProjectEntries } = require("@/lib/codexforge/brain/learning/chat-table-evidence");
  const { findSimilarWork } = require("@/lib/codexforge/brain/learning/similar-work");
  const original = "We decided to use CSV for the parcel manifest.";
  const earlier = "The CSV import test passed.";
  for (const [revisions, format, ordinal] of [
    [["Actually, JSONL instead."], "JSONL", 0],
    [["I’ve changed my mind. Let’s go with TSV."], "TSV", 1],
    [["On second thought, I’d rather use JSONL."], "JSONL", 0],
    [["I’ve changed my mind.", "Let’s go with JSONL."], "JSONL", 0],
  ]) {
    const sourceId = randomUUID();
    const replaySkippedCorrection = revisions[0] === "Actually, JSONL instead.";
    const worked = replaySkippedCorrection ? "The parcel manifest import test passed." : `The ${format} import test passed.`;
    const failed = replaySkippedCorrection ? "The parcel manifest scan test failed." : `The ${format} export test failed.`;
    const statements = [original, earlier, ...revisions, worked + " " + failed];
    const revisionIndex = statements.length - 2;
    const messages = statements.map((text, index) => {
      const isReport = index === 1 || index === statements.length - 1;
      return { id: String(index), turnId: String(isReport ? index - 1 : index),
        role: isReport ? "assistant" : "user", text, at: new Date(Date.UTC(2026, 10, 28, 11, index)).toISOString() };
    });
    if (revisions.length > 1) {
      messages.splice(revisionIndex, 0, { id: "ack", turnId: String(revisionIndex - 1), role: "assistant",
        text: "What would you like to use?", at: new Date(Date.parse(messages[revisionIndex].at) - 1).toISOString() });
    }
    const raw = extractCodexChatMemory(sourceId, messages);
    const decisionId = `codex-chat:${sourceId}:user:${revisionIndex}:${ordinal}`;
    if (replaySkippedCorrection) {
      // The previous extractor skipped the correction and linked the later reports to CSV.
      const legacy = extractCodexChatMemory(sourceId, messages.filter(message => message.id !== "2"));
      assert.deepEqual(legacy.filter(entry => entry.at === messages[3].at).map(entry => entry.relatedDecisionId),
        [raw[0].id, raw[0].id]);
      mergeRetainedChatMemory(sourceId, legacy, suffix);
    } else if (ordinal === 1) {
      // The previous extractor saved the second sentence as an independent choice.
      mergeRetainedChatMemory(sourceId, [{ ...raw[0], id: decisionId, at: messages[2].at, text: "Let’s go with TSV." }], suffix);
    }
    mergeRetainedChatMemory(sourceId, raw, suffix);
    const saved = mergeRetainedChatMemory(sourceId, [], suffix);
    const records = recallableProjectEntries(reconcileChatDecisions(saved)).filter(entry => entry.sourceId === sourceId);
    const current = records.find(entry => entry.id === decisionId);
    assert.equal(current?.text, `Use ${format} for the parcel manifest.`, revisions.join(" / "));
    const prior = records.find(entry => entry.text === original);
    assert.equal(current.supersedesDecisionId, prior.id);
    assert.equal(prior.supersededByDecisionId, current.id);
    assert.deepEqual(records.filter(entry => entry.kind === "decision" && !entry.supersededByDecisionId).map(entry => entry.id),
      [current.id], "Replaying the transcript must leave a single current choice");
    const edges = projectMemoryGraph(records).edges;
    for (const [text, choice, label] of [[earlier, prior, "Worked"], [worked, current, "Worked"], [failed, current, "Didn’t work"]]) {
      const report = records.find(entry => entry.text === text);
      assert(edges.some(edge => edge.from === choice.id && edge.to === report?.id && edge.label === label), text);
    }
    const recalled = findSimilarWork(records, "Resume work on the parcel manifest.", randomUUID());
    assert.deepEqual(recalled.map(match => match.decision.id), [current.id]);
    assert.deepEqual(recalled[0].outcomes.map(({ entry, decision }) => [entry.text, decision.id]).sort(),
      [[worked, current.id], [failed, current.id], [earlier, prior.id]].sort());
  }
  console.log("PASS conversational choices retain their message IDs, earlier evidence and both current outcomes in the graph and fresh-chat lookup");
}

async function exerciseCreator() {
  const projectTitle = "Garden calendar";
  const page = {
    contractVersion: "codexforge.creator.page.v1", creatorKind: "website-browser-app", projectTitle,
    page: { language: "en", primaryHeading: projectTitle, headerContent: "<p>Garden</p>",
      navigationContent: null, mainContent: "<p>Water the seedlings.</p>", footerContent: "<p>Spring</p>" },
    files: [{ path: "styles.css", mediaType: "text/css", content: "body { color: #222; }" }],
  };
  const output = [JSON.stringify(page), "This is an incomplete page description."];
  const fixture = {
    identity: { providerId: "ollama-local", providerLabel: "Local Ollama", modelId: "gpt-oss:20b",
      modelLabel: "gpt-oss:20b", modelKey: "ollama-local::gpt-oss:20b", locality: "local",
      dataBoundary: "local-machine", costClass: "local-no-provider-token-charge", approvedMaximumOutputTokens: 4096 },
    async getAvailability() {
      return { providerAvailable: true, modelAvailable: true, quotaState: "not-applicable", errorCode: null, safeErrorMessage: null };
    },
    async generateApprovedText() {
      assert(output.length);
      return { outputText: output.shift(), doneReason: "stop", totalDurationNanoseconds: 1, loadDurationNanoseconds: 0, promptEvalCount: 1, evalCount: 1 };
    },
  };
  const creator = createCreatorService({
    persistence: getCreatorRuntimePersistence(),
    lifecycle: createCreatorGenerationLifecycleAdapterForTesting(suffix, fixture),
  });
  const ids = [];
  for (const title of [projectTitle, "Second calendar"]) {
    let { project } = await creator.createProject({
      creatorKind: "website-browser-app", projectTitle: title, description: "Build a small accessible garden calendar.",
    }, randomUUID());
    for (const action of ["approve-generation", "execute-generation"]) {
      ({ project } = await creator.actOnProject(project.identity.projectId, { action, expectedRevision: project.stateRevision }, randomUUID()));
    }
    if (!ids.length) assert.equal(project.status, "ready", project.failureCode ?? "expected valid page");
    else assert.notEqual(project.status, "ready");
    ids.push(project.identity.projectId);
  }
  return ids;
}

async function test() {
  const request = (host = "127.0.0.1") => new Request(`http://${host}/api/codexforge/brain/learning`, { headers: { Host: host } });
  async function read() {
    const response = await GET(request());
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body.error));
    assert.equal(response.headers.get("cache-control"), "no-store");
    return body.result;
  }
  assert.notEqual((await GET(request("outside.example"))).status, 200);
  const sourceUrl = request().url + "?source=codex-chat";
  const sourceRequest = url => new Request(url, { headers: { Host: "127.0.0.1" } });
  const isolatedChat = await GET(sourceRequest(sourceUrl));
  assert.equal(isolatedChat.status, 200);
  assert.deepEqual(await isolatedChat.json(), { ok: true, result: [], developmentChatStatus: "unconfigured" });
  assert.equal((await GET(sourceRequest(sourceUrl + "&threadId=" + randomUUID()))).status, 400);
  assert.deepEqual(await read(), []);
  assert(testRoots.every(dir => !fs.existsSync(dir)), "Reading an empty catalogue created a store");
  const notes = parseProjectNoteMemory([
    "## 2026-11-26 — Sitemap", "Decision: Generate the sitemap locally.", "Worked: All links resolved.",
    "Did not work: The feed missed the newest article.", "> Worked: Unconfirmed quote.", "",
    "```text", "Decision: This is only a sample.", "```",
    "## 2026-02-30 — Invalid date", "Worked: This date is impossible.",
  ].join("\n"));
  assert.equal(notes.length, 3);
  const noteDecision = notes.find(entry => entry.kind === "decision");
  assert(notes.filter(entry => entry !== noteDecision).every(entry => entry.relatedDecisionId === noteDecision.id));
  assert.equal(recallProjectMemory(notes, "sitemap", 4).length, 3);
  const fixedFile = path.join(root, "docs", "development", "project-memory.md");
  const expectedNotes = parseProjectNoteMemory(fs.readFileSync(fixedFile, "utf8"));
  assert(expectedNotes.some(entry => entry.kind === "decision"));
  assert.deepEqual(await readProjectNoteMemory(), expectedNotes);
  console.log("PASS dated project notes, linked findings, excluded examples and reading the workspace record");

  const reportChat = randomUUID();
  const report = { ...noteDecision, id: `codex-chat:${reportChat}:assistant:rerun:0`, sourceId: reportChat,
    sourceType: "codex-chat", sourceLabel: "Assistant report",
    kind: "worked", text: "The sitemap suite passed all 31 assertions.", at: "2026-11-26T17:00:00.000Z" };
  const cited = parseProjectNoteMemory([
    "## 2026-11-26 — Sitemap", "Decision: Generate the sitemap locally.",
    "Worked report: " + report.id, "Worked report: " + report.id, "Worked report: " + report.id + ":missing",
    "> Worked report: jarvis:quoted:run:0", "", "```", "Worked report: jarvis:sample:run:0", "```",
  ].join("\n"));
  assert.deepEqual(cited[0].workedReportIds, [report.id, report.id + ":missing"]);
  const linked = linkProjectNoteReports([...cited, report], cited);
  assert.deepEqual(linked, [{ ...noteDecision, workedReportIds: [report.id] }, { ...report, relatedDecisionId: noteDecision.id }]);
  assert.deepEqual(linkProjectNoteReports(linked, cited), linked);
  const firstRun = { ...notes.find(entry => entry.kind === "worked"), text: "The first sitemap rerun passed 31 assertions." };
  const fixBriefing = formatContext([...linked, firstRun]).split("\n\n").find(block => block.includes(noteDecision.text));
  assert(fixBriefing.includes(firstRun.text) && fixBriefing.includes(report.text));
  const conflicting = parseProjectNoteMemory([
    "## 2026-11-26 — Rival", "Decision: Generate a separate feed.", "Worked report: " + report.id,
  ].join("\n"));
  const contested = [...cited, ...conflicting, report];
  assert.equal(linkProjectNoteReports(contested, contested).at(-1), report);
  const ambiguous = parseProjectNoteMemory([
    "## 2026-11-26 — Both", "Decision: Check the sitemap.", "Decision: Check the feed.", "Worked report: " + report.id,
  ].join("\n"));
  assert(ambiguous.every(entry => entry.workedReportIds === undefined));
  for (const unavailable of [{ ...report, kind: "did-not-work" }, { ...report, sourceType: "creator" },
    { ...report, relatedDecisionId: conflicting[0].id }]) {
    assert.deepEqual(linkProjectNoteReports([...cited, unavailable], cited), [noteDecision, unavailable]);
  }
  assert.deepEqual(linkProjectNoteReports([...cited, report], [noteDecision]), [noteDecision, report]);
  console.log("PASS exact worked-report citations preserve independent evidence and reject missing, conflicting or ambiguous links");

  const chat = getJarvisChatRuntimeService();
  const decision = "We decided to use SQLite.";
  let { conversation } = await chat.createConversation({ message: decision }, randomUUID());
  const chatId = conversation.conversationId;
  async function act(input) {
    const result = await chat.actOnConversation(chatId, { ...input, expectedRevision: conversation.revision }, randomUUID());
    if ("conversation" in result) conversation = result.conversation;
    return result;
  }
  const cancel = () => act({ action: "cancel-turn", reason: "Finished recording this observation." });
  await cancel();
  await act({ action: "append-turn", message: "That worked.", contextMode: "none" });
  assert(!conversation.turns.at(-1).envelope.providerVisibleRequest.includes("SQLite"));
  await cancel();
  await act({ action: "append-turn", message: "The SQLite migration failed.", contextMode: "none" });
  await cancel();

  const [passed, rejected] = await exerciseCreator();
  const entries = await read();
  const chatMemory = entries.filter(entry => entry.sourceId === chatId);
  assert.equal(chatMemory.length, 3);
  const choice = chatMemory.find(entry => entry.kind === "decision");
  assert.equal(choice.text, decision);
  assert.deepEqual(new Set(chatMemory.filter(entry => entry.relatedDecisionId === choice.id).map(entry => entry.kind)),
    new Set(["worked", "did-not-work"]));
  const related = recallProjectMemory(entries, "How did SQLite go?", 4);
  assert.deepEqual(new Set(related.map(entry => entry.kind)), new Set(["decision", "worked", "did-not-work"]));
  assert(related.every(entry => entry.sourceId === chatId));
  assert.deepEqual(recallProjectMemory(entries, "quasars"), []);
  const graph = projectMemoryGraph(chatMemory);
  assert.equal(graph.nodes.length, 3);
  assert.deepEqual(new Set(graph.edges.map(edge => edge.from)), new Set([choice.id]));
  assert.deepEqual(new Set(graph.edges.map(edge => edge.label)), new Set(["Worked", "Didn’t work"]));
  for (const edge of graph.edges) {
    const outcome = chatMemory.find(entry => entry.id === edge.to);
    const node = graph.nodes.find(node => node.id === edge.to);
    assert.equal(node.data.label, outcome.text);
    assert.equal(node.meta.createdAt, Date.parse(outcome.at));
    assert.equal(node.data.sourceId, chatId);
  }
  assert.equal(projectMemoryGraph(chatMemory.filter(entry => entry.id !== choice.id)).edges.length, 0);
  const failedCheck = chatMemory.find(entry => entry.kind === "did-not-work");
  const fix = { ...failedCheck, kind: "worked", id: "repair-fix", text: "A transaction fixed the SQLite migration.", relatedDecisionId: null };
  const rerun = { ...fix, id: "repair-rerun", text: "The SQLite migration rerun passed." };
  const repaired = { ...failedCheck, repair: { fixId: fix.id, rerunId: rerun.id } };
  const repairEdges = rows => projectMemoryGraph(rows).edges.map(edge => [edge.from, edge.to, edge.label]);
  assert.deepEqual(repairEdges([repaired, fix, rerun]), [
    [repaired.id, fix.id, "Fix"], [repaired.id, rerun.id, "Passing rerun"], [fix.id, rerun.id, "Verified by"],
  ]);
  const repeatedRepair = { ...repaired, id: "second-failure-with-same-fix" };
  assert.equal(repairEdges([repaired, repeatedRepair, fix, rerun]).filter(edge => edge[2] === "Verified by").length, 1);
  assert.deepEqual(repairEdges([repaired, fix]), []);
  assert.deepEqual(repairEdges([{ ...repaired, repair: { fixId: fix.id, rerunId: fix.id } }, fix]), [
    [repaired.id, fix.id, "Fix and passing rerun"],
  ]);
  for (const [sourceId, kind] of [[passed, "worked"], [rejected, "did-not-work"]]) {
    const local = entries.filter(entry => entry.sourceType === "creator" && entry.sourceId === sourceId);
    const approval = local.find(entry => entry.kind === "decision");
    assert(approval);
    assert(local.some(entry => entry.kind === kind && entry.relatedDecisionId === approval.id));
    assert(!local.some(entry => entry.kind !== "decision" && entry.kind !== kind));
  }
  assert(!JSON.stringify(entries).includes("Water the seedlings"));
  assert.deepEqual(await read(), entries);
  const chatDir = path.join(testRoots[0], "jarvis-chat", "conversations", chatId);
  const revisions = fs.readdirSync(path.join(chatDir, "revisions")).sort();
  const precedingHead = fs.readFileSync(path.join(chatDir, "revisions", revisions.at(-2)));
  const head = path.join(chatDir, "head.json");
  fs.writeFileSync(head, precedingHead);
  assert.deepEqual(await read(), entries);
  assert.deepEqual(fs.readFileSync(head), precedingHead, "Reading Brain memory changed the conversation head");
  assert.equal((await chat.getConversation(chatId)).revision, conversation.revision);
  console.log("PASS durable decisions, contradictory reports, verified Creator outcomes, relevant recall, repeated reads and context isolation");

  const turn = conversation.turns[0];
  const extractText = (text) => extractConversationMemory({ ...conversation, turns: [{
    ...turn, state: "succeeded", userMessage: { ...turn.userMessage, text },
    assistantMessage: { ...turn.userMessage, role: "assistant", text: "We chose Postgres. That worked." },
  }] });
  const ignored = [
    "Did the deployment work?", "If the migration failed, try again.", "Maybe the test passed.",
    "I worked on the SQLite migration.", "We have a fixed budget.", "I want to understand what worked.",
    "The migration needs to be fixed.",
    "What failed last time", "Please remind me what worked and what failed last time.",
    "Please check what failed in the migration. Keep this planning-only.",
    "> We decided to use Postgres.", "```\nThe migration failed.\n```",
    "[Brain memory]\n> We decided to use SQLite.\n[/Brain memory]",
  ];
  for (const line of ignored) assert.deepEqual(extractText(line), [], line);
  const qualified = extractText("We decided to use `SQLite` if the server is offline.");
  assert.equal(qualified[0]?.kind, "decision");
  assert(qualified[0].text.includes("if the server is offline"));
  assert.equal(extractText("Nothing worked.")[0]?.kind, "did-not-work");
  assert.equal(extractText("[Brain memory]\nWe decided to use SQLite.\n[/Brain memory]\nWe decided to use Redis.")[0].text, "We decided to use Redis.");
  await act({ action: "delete-conversation", confirmationConversationId: chatId });
  const afterDelete = await read();
  assert(!afterDelete.some(entry => entry.sourceId === chatId));
  assert(afterDelete.some(entry => entry.sourceId === passed));
  console.log("PASS assistant/quote/recall exclusion, deliberate deletion and independent source retention");

  const { POST } = require("@/app/api/codexforge/brain/learning/supersede/route");
  function supersede(decisionId, replacementText, origin = "http://127.0.0.1") {
    return POST(new Request("http://127.0.0.1/api/codexforge/brain/learning/supersede", {
      method: "POST", headers: { Host: "127.0.0.1", Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ decisionId, replacementText }),
    }));
  }
  const original = afterDelete.find(entry => entry.sourceId === passed && entry.kind === "decision");
  const originalOutcomes = afterDelete.filter(entry => entry.relatedDecisionId === original.id);
  assert(originalOutcomes.length > 0);
  assert.equal((await supersede(original.id, "Invalid origin", "https://another.example")).status, 403);
  assert.equal((await supersede(originalOutcomes[0].id, "No replacement for outcomes")).status, 400);
  assert.equal((await supersede("unknown-record", "No such decision")).status, 404);
  assert.equal((await supersede(original.id, original.text)).status, 400);
  assert.equal((await supersede(original.id, "A".repeat(481))).status, 400);
  const choices = ["Use local review for revisions.", "Use review by appointment."];
  const writes = await Promise.all(choices.map(text => supersede(original.id, text)));
  assert.deepEqual(writes.map(response => response.status).sort(), [200, 409]);
  const winner = (await writes.find(response => response.ok).json()).result;
  assert.equal(winner.supersedesDecisionId, original.id);
  assert.equal(winner.sourceType, "brain-review");
  assert.deepEqual((await (await supersede(original.id, winner.text)).json()).result, winner);
  const next = (await (await supersede(winner.id, "Review each revision with the team.")).json()).result;
  const history = await read();
  assert.equal(history.find(entry => entry.id === original.id).supersededByDecisionId, winner.id);
  assert.equal(history.find(entry => entry.id === winner.id).supersededByDecisionId, next.id);
  assert.equal(history.find(entry => entry.id === next.id).supersedesDecisionId, winner.id);
  assert.equal(history.find(entry => entry.id === next.id).supersededByDecisionId, undefined);
  assert.deepEqual(history.filter(entry => entry.relatedDecisionId === original.id), originalOutcomes);
  assert(!history.some(entry => entry.relatedDecisionId === next.id));
  console.log("PASS decision supersession, stale writes, retries, chains and original outcome attribution");

  const decisions = [original, winner, next].map(({ id }) => history.find(entry => entry.id === id));
  const independent = { ...original, id: "separate-decision", text: "Keep archive copies locally." };
  const outcomes = [
    [original.id, "worked", "The first trial preserved annotations."],
    [winner.id, "did-not-work", "The intermediate trial missed late edits."],
    [next.id, "worked", "The team review caught duplicate entries."],
    [next.id, "did-not-work", "The team review missed the deadline."],
    [independent.id, "worked", "The archive restored successfully."],
  ].map(([relatedDecisionId, kind, text], i) => ({
    ...originalOutcomes[0], id: `revision-outcome-${i}`, relatedDecisionId, kind, text,
  }));
  const records = [...decisions, independent, ...outcomes];
  const context = formatContext(records);
  assert(!context.includes(original.text));
  assert(!context.includes(winner.text));
  const blocks = context.trim().split("\n\n").slice(2);
  assert.equal(blocks.length, 2);
  const blockFor = decision => blocks.find(block => block.split("\n")[0].endsWith(JSON.stringify(decision.text)));
  const currentBlock = blockFor(next);
  assert.match(currentBlock, /^- Current replacement — Decision \(/);
  const independentBlock = blockFor(independent);
  assert.match(independentBlock, /^- Decision \(/);
  const expectedLabels = ["Earlier version only — Worked", "Earlier version only — Did not work", "Worked", "Did not work", "Worked"];
  for (const [i, outcome] of outcomes.entries()) {
    const block = outcome.relatedDecisionId === independent.id ? independentBlock : currentBlock;
    const line = block.split("\n").find(line => line.endsWith(JSON.stringify(outcome.text)));
    assert(line?.startsWith(`  - ${expectedLabels[i]} (`), `Wrong startup attribution for ${outcome.text}`);
    assert.equal(context.split(JSON.stringify(outcome.text)).length - 1, 1);
  }
  const relationships = projectMemoryGraph(records).edges.map(({ from, to, label }) => [from, to, label]);
  const expectedEdges = [
    [winner.id, original.id, "Supersedes"], [next.id, winner.id, "Supersedes"],
    ...outcomes.map(outcome => [outcome.relatedDecisionId, outcome.id, outcome.kind === "worked" ? "Worked" : "Didn’t work"]),
  ];
  assert.deepEqual(relationships.sort(), expectedEdges.sort());
  console.log("PASS startup briefing and graph retain separate current decisions, historical outcomes and replacement lineage");
}

const jsonLabel = "The Juniper recall fixture JSONL parser passed the embedded comma check and preserved the full fruit label.";
const jsonTrailing = "The Juniper recall fixture JSONL parser failed to read a row with a trailing comma.";
const csvLabel = "The Juniper recall fixture CSV parser passed the quoted fruit label check and preserved the embedded comma.";
const csvTrailing = "The Juniper recall fixture CSV parser passed the trailing comma check and returned an empty last field.";

{
  const { classifyMessageClause } = require("@/lib/codexforge/brain/learning/project-learning");
  for (const role of [undefined, "user", "assistant"]) {
    assert.equal(classifyMessageClause("The reader check failed for the quoted embedded tab.", role), "did-not-work");
    assert.equal(classifyMessageClause("The reader check passed for a quoted comma.", role), "worked");
    assert.equal(classifyMessageClause("The tester quoted the reader check that failed for the quoted embedded tab.", role), null);
  }
}

function assertDirectOutcome(records, edges, decision, statement, kind) {
  const reports = records.filter(entry => entry.sourceType === decision.sourceType &&
    entry.sourceId === decision.sourceId && entry.text === statement);
  assert(reports.length, "Missing source report: " + statement);
  for (const report of reports) {
    assert.equal(report.kind, kind, statement);
    assert.equal(report.relatedDecisionId, decision.id, statement);
    const incoming = edges.filter(edge => edge.to === report.id).map(edge => [edge.from, edge.label]);
    assert.deepEqual(incoming, [[decision.id, kind === "worked" ? "Worked" : "Didn’t work"]], statement);
  }
}

function checkJuniperLinks(records) {
  const { summarizeDecisionOutcomes } = require("@/lib/codexforge/brain/learning/decision-outcome-summary");
  const current = records.filter(entry => entry.kind === "decision" && entry.sourceType === "jarvis" &&
    !entry.supersededByDecisionId && !entry.unresolvedDecisionChange && entry.text === "Use CSV for the Juniper recall fixture.");
  assert.equal(current.length, 1, "Expected one current Juniper CSV decision");
  const csv = current[0];
  const json = records.find(entry => entry.id === csv.supersedesDecisionId);
  assert.equal(json?.text, "Use JSONL for the Juniper recall fixture.", "Expected the preceding JSONL decision");
  assert.equal(json.kind, "decision");
  assert.equal(json.supersededByDecisionId, csv.id);
  const edges = projectMemoryGraph(records).edges.filter(edge => edge.id.startsWith("outcome:"));
  assertDirectOutcome(records, edges, csv, csvLabel, "worked");
  assertDirectOutcome(records, edges, csv, csvTrailing, "worked");
  assertDirectOutcome(records, edges, json, jsonLabel, "worked");
  assertDirectOutcome(records, edges, json, jsonTrailing, "did-not-work");
  const summary = summarizeDecisionOutcomes(records).get(csv.id);
  assert.deepEqual([summary.worked, summary.didNotWork, summary.sourceReports], [2, 0, 1],
    "The current Juniper CSV count must include both checks from its one report");
  return { csv, json, edges };
}

function checkFixtureFormatResults() {
  const { extractCodexChatMemory } = require("@/lib/codexforge/brain/learning/project-learning");
  const { reconcileChatDecisions } = require("@/lib/codexforge/brain/learning/chat-decision-history.server");
  const { withDecisionSupersessions } = require("@/lib/codexforge/brain/learning/decision-supersession.server");
  const fixtureId = randomUUID(), taskId = randomUUID();
  const messages = [
    "We decided to use CSV for the Juniper recall fixture.",
    "Use JSONL instead of CSV for the Juniper recall fixture.", jsonLabel, jsonTrailing,
    "Use CSV instead of JSONL for the Juniper recall fixture.", csvLabel + " " + csvTrailing,
  ];
  const at = index => new Date(Date.UTC(2026, 10, 28, 10, index)).toISOString();
  const fixture = extractConversationMemory({ conversationId: fixtureId, title: "Juniper format", turns: messages.map((text, i) => ({
    ordinal: i + 1, turnId: String(i), userMessage: { messageId: String(i), createdAt: at(i), text },
  })) });
  const linkCheck = "The Brain link check failed.";
  const task = extractCodexChatMemory(taskId, [
    { role: "user", id: "request", turnId: "task", at: at(6), text: "Can you add a Juniper CSV fixture and test the Brain links?" },
    { role: "assistant", id: "result", turnId: "task", at: at(7), text: linkCheck },
  ]);
  // An older archive may also contain a comparison without a link to either version.
  const comparison = { ...fixture.at(-1), id: `jarvis:${fixtureId}:comparison:0`, at: at(8),
    kind: "did-not-work", text: "The Juniper recall fixture parser comparison between JSONL and CSV failed.", relatedDecisionId: null };
  const raw = [...fixture, ...task, comparison];
  for (const projection of [reconcileChatDecisions(raw), withDecisionSupersessions([...raw].reverse())]) {
    const records = projection.filter(e => e.sourceId === fixtureId || e.sourceId === taskId);
    const byText = new Map(records.map(e => [e.text, e]));
    const { csv, json, edges } = checkJuniperLinks(records);
    assert.equal(json.supersedesDecisionId, byText.get(messages[0]).id);
    assert.equal(byText.get(comparison.text).relatedDecisionId, null, "A comparison of both formats has no single target");
    assert.equal(edges.length, 5);
    assertDirectOutcome(records, edges, task[0], linkCheck, "did-not-work");
    const block = formatContext(records).split("\n\n").find(section => section.split("\n")[0].endsWith(JSON.stringify(csv.text)));
    assert.match(block, /^  Reported outcomes: 2 passing checks from 1 report\.$/mu,
      "The restored CSV decision counts both checks from the same Jarvis message");
    for (const [statement, prefix] of [[csvLabel, "Worked"], [csvTrailing, "Worked"],
      [jsonLabel, "Earlier version only — Worked"], [jsonTrailing, "Earlier version only — Did not work"]]) {
      assert(block?.split("\n").some(line => line.startsWith("  - " + prefix + " (") && line.endsWith(JSON.stringify(statement))), statement);
    }
    assert(!block.includes(linkCheck));
  }
  console.log("PASS both parser clauses link to the restored CSV decision, JSONL retains its reports, and the Brain check stays with its task");
}

async function checkCommittedFeedWithWriterHeld() {
  const { DatabaseSync } = require("node:sqlite");
  const chat = getJarvisChatRuntimeService();
  let { conversation } = await chat.createConversation({ message: "We decided to use CSV for the Juniper recall fixture." }, randomUUID());
  const id = conversation.conversationId;
  async function act(action) {
    ({ conversation } = await chat.actOnConversation(id, { ...action, expectedRevision: conversation.revision }, randomUUID()));
  }
  for (const message of ["Use JSONL instead of CSV for the Juniper recall fixture.", jsonLabel + " " + jsonTrailing,
    "Use CSV instead of JSONL for the Juniper recall fixture.", csvLabel + " " + csvTrailing,
    "Use XML instead of TOML for orchard shipping manifests."]) {
    await act({ action: "cancel-turn", reason: "Recorded fixture evidence." });
    await act({ action: "append-turn", message, contextMode: "none" });
  }
  async function read() {
    const response = await GET(new Request("http://127.0.0.1/api/codexforge/brain/learning", { headers: { Host: "127.0.0.1" } }));
    assert.equal(response.status, 200);
    const feed = await response.json();
    return feed.result.filter(entry => entry.sourceId === id);
  }
  const committed = await read();
  checkJuniperLinks(committed);
  assert.deepEqual(committed, [...committed].sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id)),
    "The feed must return newest first even when it commits a replacement");
  const orchard = committed.find(entry => entry.kind === "decision" && entry.text.includes("orchard shipping manifests"));
  assert(orchard, "The feed must include the independent choice");
  const writer = new DatabaseSync(path.join(testRoots[2], "startup-writer.sqlite"));
  const { mock } = require("node:test");
  const catalogue = require("@/lib/codexforge/jarvis-chat/jarvis-chat-persistence.server");
  const publisher = require("@/lib/codexforge/brain/learning/project-memory-writer.server");
  const catalogueReads = mock.method(catalogue, "createJarvisChatPersistenceForTesting");
  const writerRequests = mock.method(publisher, "withProjectMemoryWriter");
  try {
    writer.exec("BEGIN IMMEDIATE");
    const feeds = await Promise.all([read(), read(), read()]);
    assert.equal(catalogueReads.mock.callCount(), 1, "Overlapping requests must share the catalogue read");
    assert.equal(writerRequests.mock.callCount(), 0, "Reading committed links must not queue for the writer");
    for (const visible of feeds) {
      checkJuniperLinks(visible);
      assert.deepEqual(visible, committed);
    }
  } finally {
    writerRequests.mock.restore();
    catalogueReads.mock.restore();
    writer.close();
  }
  const laterReport = "The orchard shipping manifest validation passed.";
  assert(!committed.some(entry => entry.text === laterReport));
  await act({ action: "cancel-turn", reason: "Recorded fixture evidence." });
  await act({ action: "append-turn", message: laterReport, contextMode: "none" });
  const fresh = await read();
  assert(fresh.some(entry => entry.text === laterReport && entry.kind === "worked" && entry.relatedDecisionId === orchard.id),
    "A subsequent request must see the new report linked to its own decision");
  checkJuniperLinks(fresh);
  console.log("PASS concurrent feed requests share one read, retain both decision versions while the writer is held, and see later evidence");
}

async function checkRevisionSearch() {
  const { searchDecisionHistory, searchDecisionHistories, selectedDecisionHistory } = require("@/lib/codexforge/brain/learning/project-learning");
  const { summarizeDecisionOutcomes, outcomeReportId } = require("@/lib/codexforge/brain/learning/decision-outcome-summary");
  const chat = getJarvisChatRuntimeService();
  const old = "We decided to use JSONL for the Saffron parcel manifest.";
  const oldPass = "The Saffron JSONL check passed for embedded commas.";
  const oldFail = "The Saffron JSONL check failed on trailing commas.";
  const pass = "The Saffron CSV check passed for trailing commas.";
  const failure = "The Saffron CSV check failed on quoted newlines.";
  async function saveConversation(first, messages) {
    let { conversation } = await chat.createConversation({ message: first }, randomUUID());
    async function act(action) {
      ({ conversation } = await chat.actOnConversation(conversation.conversationId, { ...action, expectedRevision: conversation.revision }, randomUUID()));
    }
    for (const message of messages) {
      await act({ action: "cancel-turn", reason: "Saved local fixture evidence." });
      await act({ action: "append-turn", contextMode: "none", message });
    }
    return conversation;
  }
  const conversation = await saveConversation(old, [oldPass + " " + oldFail, "Use CSV instead of JSONL for the Saffron parcel manifest.",
    pass + " " + failure, "Recap: " + pass + " " + failure]);
  const id = conversation.conversationId;
  const carrierPass = "The Saffron carrier manifest TSV check passed for depot names.";
  const carrier = await saveConversation("We decided to use XML for the Saffron carrier manifest.", [
    "The Saffron carrier manifest XML check failed on depot names.", "Use TSV instead of XML for the Saffron carrier manifest.",
    carrierPass, "Recap: " + carrierPass,
  ]);
  const response = await GET(new Request("http://127.0.0.1/api/codexforge/brain/learning", { headers: { Host: "127.0.0.1" } }));
  assert.equal(response.status, 200);
  const feed = await response.json();
  const [current, earlier, extra] = searchDecisionHistory(feed.result, "For the Saffron parcel manifest, what changed, what passed and what still failed?");
  assert.equal(extra, undefined);
  assert.equal(current.text, "Use CSV for the Saffron parcel manifest.");
  assert.equal(earlier.text, old);
  const broad = "For the Saffron manifest, what changed, what passed and what still failed?";
  for (const rows of [feed.result, [...feed.result].reverse()]) {
    const choices = searchDecisionHistories(rows, broad);
    assert.equal(choices.length, 2);
    assert.deepEqual(searchDecisionHistories(rows, "Saffron manifest"), choices);
    assert.deepEqual(searchDecisionHistory(rows, broad), [], "A shared name needs an explicit selection");
    for (const [sourceId, exact] of [[id, "Saffron parcel manifest"], [carrier.conversationId, "Saffron carrier manifest"]]) {
      const direct = searchDecisionHistory(rows, exact);
      assert.equal(direct.length, 2);
      assert(direct.every(entry => entry.sourceId === sourceId));
      assert.deepEqual(selectedDecisionHistory(choices, direct[0].id), direct);
      assert.deepEqual(searchDecisionHistory(rows, "What changed for the " + exact + "?"), direct);
    }
    assert.deepEqual(selectedDecisionHistory(choices, "absent-decision"), []);
  }
  assert.deepEqual(searchDecisionHistory(feed.result, "What changed for xyzzypqr?"), []);
  const counts = summarizeDecisionOutcomes(feed.result, true);
  for (const [decision, worked, failed, reportTurn] of [[current, pass, failure, 4], [earlier, oldPass, oldFail, 2]]) {
    const summary = counts.get(decision.id);
    assert.deepEqual([summary.worked, summary.didNotWork, summary.sourceReports], [1, 1, 1]);
    assert.equal(summary.latestWorked.text, worked);
    assert.equal(summary.latestDidNotWork.text, failed);
    for (const entry of [summary.latestWorked, summary.latestDidNotWork]) {
      assert.equal(outcomeReportId(entry), "jarvis:" + id + ":" + conversation.turns[reportTurn - 1].userMessage.messageId);
    }
  }
  const recaps = feed.repeats.filter(pair => pair.original.sourceId === id);
  assert.deepEqual(new Set(recaps.map(pair => pair.original.id)), new Set([counts.get(current.id).latestWorked.id, counts.get(current.id).latestDidNotWork.id]));
  assert.deepEqual(new Set(recaps.map(pair => outcomeReportId(pair.repeat))), new Set(["jarvis:" + id + ":" + conversation.turns[4].userMessage.messageId]));
  const [selectedCarrier] = searchDecisionHistory(feed.result, "Saffron carrier manifest");
  const carrierCounts = counts.get(selectedCarrier.id);
  assert.deepEqual([carrierCounts.worked, carrierCounts.didNotWork, carrierCounts.sourceReports], [1, 0, 1]);
  assert.equal(outcomeReportId(carrierCounts.latestWorked), "jarvis:" + carrier.conversationId + ":" + carrier.turns[3].userMessage.messageId);
  assert.deepEqual(feed.repeats.filter(pair => pair.original.id === carrierCounts.latestWorked.id).map(pair => outcomeReportId(pair.repeat)),
    ["jarvis:" + carrier.conversationId + ":" + carrier.turns[4].userMessage.messageId]);
  const { distinctProjectOutcomes } = require("@/lib/codexforge/brain/learning/outcome-identity");
  const newCheck = { ...recaps[0].repeat, id: outcomeReportId(recaps[0].repeat) + ":2",
    text: "The Saffron CSV check passed for UTF-8 parcel names.", kind: "worked" };
  assert(distinctProjectOutcomes([...feed.result, ...recaps.map(pair => pair.repeat), newCheck]).some(entry => entry.id === newCheck.id),
    "A separate observation after the recap must survive");
  console.log("PASS ordinary Brain feed and revision search preserve both versions, original Jarvis turn IDs and zero new checks for the recap");
  console.log("PASS a shared name requires a choice; exact names, selected histories and recap citations resolve to their own conversations");
  const { keepReportCopy, listReportCopies, removeReportCopy, readReportCopy } = require("@/lib/codexforge/brain/learning/report-copies.server");
  const digest = text => require("node:crypto").createHash("sha256").update(text).digest("hex");
  const summary = counts.get(current.id);
  const originalMessage = conversation.turns[3].userMessage.text;
  const copy = await keepReportCopy(summary.latestWorked.id, digest(originalMessage));
  assert.equal(copy.message, originalMessage);
  assert.equal(copy.reportId, outcomeReportId(summary.latestWorked));
  assert.deepEqual(await keepReportCopy(summary.latestDidNotWork.id, digest(originalMessage)), copy);
  const carrierCopy = await keepReportCopy(carrierCounts.latestWorked.id, digest(carrierPass));
  assert.equal(listReportCopies().length, 2);
  assert.deepEqual(new Set(listReportCopies("Saffron").map(item => item.reportId)), new Set([copy.reportId, carrierCopy.reportId]));
  assert.deepEqual(listReportCopies("What failed for Saffron?").map(item => item.reportId), [copy.reportId]);
  assert.deepEqual(listReportCopies("Saffron depot").map(item => item.reportId), [carrierCopy.reportId]);
  assert.deepEqual(listReportCopies("quoted depot"), [], "A search cannot combine words from separate reports");
  const end = await chat.actOnConversation(carrier.conversationId, {
    action: "cancel-turn", reason: "Finished disposable search fixture.", expectedRevision: carrier.revision,
  }, randomUUID());
  await chat.actOnConversation(carrier.conversationId, {
    action: "delete-conversation", confirmationConversationId: carrier.conversationId, expectedRevision: end.conversation.revision,
  }, randomUUID());
  const afterDeletion = await GET(new Request("http://127.0.0.1/api/codexforge/brain/learning", { headers: { Host: "127.0.0.1" } }));
  assert.equal(afterDeletion.status, 200);
  assert(!(await afterDeletion.json()).result.some(entry => entry.kind !== "decision" && entry.sourceId === carrier.conversationId));
  assert.deepEqual(listReportCopies("Saffron depot").map(item => item.reportId), [carrierCopy.reportId]);
  removeReportCopy(copy.reportId, copy.copyId);
  assert.deepEqual(readReportCopy(carrierCopy.reportId), carrierCopy);
  removeReportCopy(carrierCopy.reportId, carrierCopy.copyId);
  assert.equal(listReportCopies().length, 0);
  assert.deepEqual(listReportCopies("Saffron depot"), []);
  console.log("PASS full-text saved-report search survives disappearance of its source outcome and drops a removed copy");
  console.log("PASS two clauses share the selected Jarvis report copy, and removing it preserves the other saved report");
}

const listener = net.createServer(socket => socket.end());
async function main() {
  if (process.argv[2] === "--live-juniper") {
    assert(process.argv[3], "Usage: node scripts/smoke-codexforge-brain-project-learning.cjs --live-juniper <Brain server URL>");
    const url = new URL("/api/codexforge/brain/learning", process.argv[3]);
    const response = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store" });
    assert(response.ok, "Brain learning feed returned HTTP " + response.status);
    const feed = await response.json();
    assert(feed.ok && Array.isArray(feed.result), "Expected the Brain learning feed");
    const { csv } = checkJuniperLinks(feed.result);
    const csvBlock = formatContext(feed.result).split("\n\n").find(section =>
      section.split("\n")[0].endsWith(JSON.stringify(csv.text)));
    assert.match(csvBlock, /^  Reported outcomes: 2 passing checks from 1 report\.$/mu);
    console.log("PASS live Brain graph and startup show two passing CSV checks from one report and keep the JSONL outcomes with their earlier decision");
    return;
  }
  try {
    await new Promise((ok, fail) => listener.once("error", fail).listen(0, "127.0.0.1", ok));
    if (process.argv[2] === "--committed-feed") return await checkCommittedFeedWithWriterHeld();
    if (process.argv[2] === "--revision-search") return await checkRevisionSearch();
    await test();
    await checkCommittedFeedWithWriterHeld();
    await checkRevisionSearch();
    checkChatRevisionStorage();
    checkHistoricalChangeResolution();
    checkPlanningToExecution();
    checkConversationalChoiceRecall();
    checkFixtureFormatResults();
  } finally {
    if (listener.listening) await new Promise(resolve => listener.close(resolve));
    // Only these newly allocated UUID-scoped test roots belong to this invocation.
    if (fs.existsSync(testRoots[1])) await getCreatorRuntimePersistence().cleanupTestRoot();
    fs.rmSync(testRoots[0], { recursive: true, force: true });
    fs.rmSync(testRoots[2], { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
