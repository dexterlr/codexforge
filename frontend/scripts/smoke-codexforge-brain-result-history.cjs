"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const net = require("node:net");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { createTables } = require("./smoke-codexforge-codex-chat-memory.cjs");

const question = "Was the Sorrel CSV check rerun or was the result just repeated?";
const statement = "The Sorrel CSV check passed.";

// Record actual child exit codes and stdout in the disposable desktop history projection.
function createResultHistoryFixture(workspace) {
  const home = fs.mkdtempSync(path.join(workspace, "fixture-home-"));
  const thread = randomUUID();
  const file = "test-sorrel-csv.cjs";
  fs.writeFileSync(path.join(workspace, file), 'require("node:assert/strict").deepEqual("sorrel,".split(","), ["sorrel", ""]);\n' +
    "console.log(" + JSON.stringify(statement) + ");\n", { flag: "wx" });
  const state = new DatabaseSync(path.join(home, "state_5.sqlite"));
  const history = new DatabaseSync(path.join(home, "thread_history_1.sqlite"));
  const reports = [], runs = [];
  let n = 0;
  try {
    createTables(state, history);
    state.prepare("INSERT INTO threads(id,cwd,history_mode) VALUES (?,?,'paginated')").run(thread, workspace);
    for (const kind of ["original", "recap", "rerun"]) {
      const turn = randomUUID(), report = randomUUID();
      history.prepare("INSERT INTO thread_turns VALUES (?,?,?,?,'completed')").run(thread, turn, ++n, report);
      function add(item) {
        history.prepare("INSERT INTO thread_items VALUES (?,?,?,?,?,?,?,?)")
          .run(thread, turn, item.id, ++n, Date.now() + n, item.type, JSON.stringify(item), n);
      }
      let text = "Recap: " + statement;
      if (kind !== "recap") {
        const observed = spawnSync(process.execPath, [file], { cwd: workspace, encoding: "utf8", windowsHide: true });
        assert.ifError(observed.error);
        assert.equal(observed.status, 0, observed.stderr);
        assert.equal(observed.stdout.trim(), statement);
        const id = "exec-" + randomUUID();
        add({ type: "commandExecution", id, cwd: workspace, command: "node " + file, status: "completed", exitCode: observed.status });
        runs.push(id);
        text = (kind === "original" ? "First sample." : "Second sample.") + "\n\n" + observed.stdout.trim();
      }
      add({ type: "agentMessage", phase: "final_answer", id: report, text });
      reports.push({ id: report, text });
    }
    const brain = path.join(workspace, ".codexforge", "brain");
    fs.mkdirSync(brain, { recursive: true });
    fs.writeFileSync(path.join(brain, "development-chat.json"), JSON.stringify({ version: 1, threadId: thread }), { flag: "wx" });
    return { home, thread, reports, runs };
  } finally {
    history.close();
    state.close();
  }
}

async function readFixture() {
  const { readProjectMemoryFeed } = require("@/lib/codexforge/brain/learning/project-learning.server");
  const { openCodexReport } = require("@/lib/codexforge/brain/learning/development-chat.server");
  const { searchResultHistory } = require("@/lib/codexforge/brain/learning/similar-work");
  const { distinctProjectOutcomes, outcomeReportId } = require("@/lib/codexforge/brain/learning/outcome-identity");
  const feed = await readProjectMemoryFeed();
  const history = searchResultHistory(feed.result, question, feed.repeats);
  assert(history, "Normal feed did not distinguish a repeated report from a completed rerun");
  assert.equal(feed.result.filter(entry => entry.text === statement).length, 2);
  assert.equal(feed.repeats.length, 1);
  const original = "Original result", recap = "Repeated report · 0 new results", rerun = "Executed rerun · 1 new result";
  assert.deepEqual(history.map(item => item.label), [original, recap, rerun]);
  assert.deepEqual(searchResultHistory(feed.result, "Was the Sorrel check rerun?").map(item => item.label), [original, rerun]);
  const later = { ...feed.repeats[0].repeat, at: new Date(Date.parse(history[2].entry.at) + 1000).toISOString() };
  const laterRecaps = [];
  const counted = distinctProjectOutcomes([...feed.result, later], laterRecaps);
  assert.deepEqual(searchResultHistory(counted, question, laterRecaps).map(item => item.label), [original, rerun, recap]);
  const selfReport = { ...history[2].entry, outcomeRunId: outcomeReportId(history[2].entry).split(":").at(-1) };
  assert.equal(searchResultHistory([history[0].entry, selfReport], question)[1].label, "Separate report · execution unverified");
  assert.equal(searchResultHistory(feed.result, "Was the Zircon XML result repeated?", feed.repeats), undefined);
  assert.equal(openCodexReport(feed, "missing"), null);
  return history.map(({ entry }) => ({
    id: outcomeReportId(entry), text: openCodexReport(feed, entry.id), run: entry.outcomeRunId ?? null,
  }));
}

function restartCheck() {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "brain-result-history-"));
  try {
    const binary = "build/Release/codexforge_creator_filesystem.node";
    fs.mkdirSync(path.dirname(path.join(workspace, binary)), { recursive: true });
    fs.copyFileSync(path.join(__dirname, "..", binary), path.join(workspace, binary));
    const fixture = createResultHistoryFixture(workspace);
    const env = { ...process.env, CODEX_HOME: fixture.home };
    for (const key of Object.keys(env)) if (/^CODEXFORGE_(?:JARVIS_CHAT|CREATOR)_DETERMINISTIC_TEST_/u.test(key)) delete env[key];
    for (let launch = 0; launch < 2; launch++) {
      const read = spawnSync(process.execPath, [__filename, "--read"], { cwd: workspace, env, windowsHide: true, encoding: "utf8" });
      assert.ifError(read.error);
      assert.equal(read.status, 0, read.stderr);
      assert.deepEqual(JSON.parse(read.stdout), fixture.reports.map(({ id, text }, i) => ({
        id: "codex-chat:" + fixture.thread + ":assistant:" + id, text, run: [fixture.runs[0], null, fixture.runs[1]][i],
      })));
    }
    console.log("PASS two executions with identical output, a zero-count recap, and three original sources across fresh processes");
    for (const stage of ["--save-copy", "--reopen-copy"]) {
      if (stage === "--reopen-copy") {
        // Only the synthetic desktop catalogue goes offline; the Brain's independent storage remains.
        fs.renameSync(path.join(fixture.home, "state_5.sqlite"), path.join(fixture.home, "offline.sqlite"));
      }
      const child = spawnSync(process.execPath, [__filename, stage], { cwd: workspace, env, windowsHide: true, encoding: "utf8" });
      assert.ifError(child.error);
      assert.equal(child.status, 0, child.stderr);
    }
    console.log("PASS opt-in report copy, exact full source and ID after restart with an unavailable source, and selective removal");
  } finally {
    assert.equal(path.dirname(workspace), path.resolve(os.tmpdir()));
    fs.rmSync(workspace, { recursive: true, force: true });
  }
}

async function checkCopy(stage) {
  const http = require("@/app/api/codexforge/brain/learning/report-copies/route");
  const { readProjectMemoryFeed } = require("@/lib/codexforge/brain/learning/project-learning.server");
  const { openCodexReport } = require("@/lib/codexforge/brain/learning/development-chat.server");
  const { outcomeReportId } = require("@/lib/codexforge/brain/learning/outcome-identity");
  const feed = await readProjectMemoryFeed();
  const [first, rerun] = feed.result.filter(entry => entry.text === statement).sort((a, b) => a.at.localeCompare(b.at));
  const reportId = outcomeReportId(rerun);
  const listener = net.createServer(socket => socket.end());
  await new Promise((resolve, reject) => listener.once("error", reject).listen(0, "127.0.0.1", resolve));
  try {
    const host = "127.0.0.1:" + listener.address().port;
    const base = "http://" + host;
    async function call(method, query = "", data, expected = 200) {
      const response = await http[method](new Request(base + "/api/codexforge/brain/learning/report-copies" + query, {
        method, headers: { Host: host, Origin: base, "Content-Type": "application/json" }, body: JSON.stringify(data),
      }));
      const json = await response.json();
      assert.equal(response.status, expected, JSON.stringify(json));
      return json;
    }
    const query = "?reportId=" + encodeURIComponent(reportId);
    if (stage === "--save-copy") {
      const message = openCodexReport(feed, rerun.id);
      assert(message && openCodexReport(feed, first.id));
      assert.deepEqual((await call("GET")).copies, []);
      const save = { entryId: rerun.id, digest: createHash("sha256").update(message).digest("hex") };
      await call("PUT", "", { ...save, digest: "0".repeat(64) }, 409);
      await call("PUT", "", { ...save, message }, 400);
      assert.deepEqual((await call("GET")).copies, []);
      const { copy } = await call("PUT", "", save);
      assert.equal(copy.reportId, reportId);
      assert.equal(copy.message, message);
      assert.deepEqual((await call("PUT", "", save)).copy, copy);
      await call("PUT", "", { ...save, digest: "1".repeat(64) }, 409);
      assert.deepEqual((await call("GET", query)).copy, copy);
    } else {
      assert.equal(openCodexReport(feed, rerun.id), null);
      assert.equal((await call("GET", "?reportId=" + encodeURIComponent(outcomeReportId(first)))).copy, null);
      const { copies } = await call("GET");
      assert.equal(copies.length, 1);
      assert(!("message" in copies[0]));
      async function search(text) { return (await call("GET", "?q=" + encodeURIComponent(text))).copies; }
      assert.deepEqual(await search("Second sample"), copies, "Find words outside the saved outcome excerpt");
      assert.deepEqual(await search(reportId), copies);
      assert.deepEqual(await search(outcomeReportId(first)), []);
      assert.deepEqual(await search("First sample"), []);
      const { copy } = await call("GET", query);
      assert.equal(copy.message, "Second sample.\n\n" + statement);
      assert.equal(copy.reportId, reportId);
      await call("DELETE", "", { reportId, copyId: randomUUID() }, 409);
      assert.deepEqual((await call("GET", query)).copy, copy);
      await call("DELETE", "", { reportId, copyId: copy.copyId });
      await call("DELETE", "", { reportId, copyId: copy.copyId });
      assert.deepEqual((await call("GET")).copies, []);
      assert.equal((await call("GET", query)).copy, null);
      assert.deepEqual(await search("Second sample"), []);
      assert.equal((await readProjectMemoryFeed()).result.filter(entry => entry.text === statement).length, 2);
    }
  } finally { await new Promise(resolve => listener.close(resolve)); }
}

module.exports = { createResultHistoryFixture, question };
if (require.main === module) {
  if (process.argv[2] === "--read") readFixture().then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(error); process.exitCode = 1;
  });
  else if (["--save-copy", "--reopen-copy"].includes(process.argv[2])) checkCopy(process.argv[2]).catch(error => {
    console.error(error); process.exitCode = 1;
  });
  else restartCheck();
}
