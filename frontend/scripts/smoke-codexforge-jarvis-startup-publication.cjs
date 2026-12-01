"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

async function check(origin) {
  require("./codexforge-brain-runtime.cjs").usePromptCompiler();
  const collection = require("@/app/api/codexforge/jarvis-chat/conversations/route");
  const actions = require("@/app/api/codexforge/jarvis-chat/conversations/[conversationId]/actions/route");
  const { STARTUP_FILE } = require("@/lib/codexforge/brain/learning/startup-context.server");
  const url = origin + "/api/codexforge/jarvis-chat/conversations";
  const startup = () => fs.readFileSync(STARTUP_FILE, "utf8");
  let conversation;

  async function post(body, key = randomUUID()) {
    const headers = { Host: new URL(origin).host, Origin: origin, "Content-Type": "application/json", "Idempotency-Key": key };
    const isAction = Object.hasOwn(body, "action");
    if (isAction) headers["If-Match"] = '"' + body.expectedRevision + '"';
    const request = new Request(isAction ? url + "/" + conversation.conversationId + "/actions" : url,
      { method: "POST", headers, body: JSON.stringify(body) });
    const response = isAction
      ? await actions.POST(request, { params: Promise.resolve({ conversationId: conversation.conversationId }) })
      : await collection.POST(request);
    return { status: response.status, payload: await response.json() };
  }

  async function save(body, key) {
    const { status, payload } = await post(body, key);
    assert.equal(status, body.action ? 200 : 201, JSON.stringify(payload));
    assert.equal(payload.ok, true);
    conversation = payload.result.conversation;
    return payload.result;
  }

  async function append(message) {
    await save({ action: "cancel-turn", reason: "Finished recording this observation.", expectedRevision: conversation.revision });
    await save({ action: "append-turn", contextMode: "none", message, expectedRevision: conversation.revision });
  }

  const jsonDecision = "We decided to use JSONL for the Juniper recall fixture.";
  const jsonPass = "The Juniper recall fixture JSONL parser passed the embedded comma check and preserved the full fruit label.";
  const jsonFail = "The Juniper recall fixture JSONL parser failed to read a row with a trailing comma.";
  const csvDecision = "Use CSV for the Juniper recall fixture.";
  const csvLabel = "The Juniper recall fixture CSV parser passed the quoted fruit label check and preserved the embedded comma.";
  const csvTrailing = "The Juniper recall fixture CSV parser passed the trailing comma check and returned an empty last field.";

  await save({ message: jsonDecision });
  assert(fs.existsSync(STARTUP_FILE), "Create returned before the first briefing existed");
  assert(startup().includes(jsonDecision), "Create returned before the decision was published");
  await append(jsonPass);
  assert(startup().includes(jsonPass), "Append returned before the success was published");

  await save({ action: "cancel-turn", reason: "Finished recording this observation.", expectedRevision: conversation.revision });
  const turnCount = conversation.turns.length;
  const report = { action: "append-turn", contextMode: "none", message: jsonFail, expectedRevision: conversation.revision };
  const key = randomUUID();
  const beforeReport = startup();
  // The publisher rejects an unowned briefing. Restore our fixture, then replay the exact committed append.
  fs.writeFileSync(STARTUP_FILE, "Unmanaged briefing\n");
  const pending = await post(report, key);
  assert.equal(pending.status, 503, JSON.stringify(pending.payload));
  assert.equal(pending.payload.error.code, "briefing_pending");
  assert.equal(startup(), "Unmanaged briefing\n");
  fs.writeFileSync(STARTUP_FILE, beforeReport);
  assert.equal((await save(report, key)).replayed, true);
  assert.equal(conversation.turns.length, turnCount + 1);
  assert(startup().includes(jsonFail), "The retried append returned before the failure was published");

  await append("Use CSV instead of JSONL for the Juniper recall fixture.");
  assert(startup().includes(csvDecision), "The first chat after the switch missed the CSV decision");
  await append(csvLabel + " " + csvTrailing);
  const block = startup().split("\n\n").find(section => section.startsWith("- Current replacement") &&
    section.split("\n")[0].endsWith(JSON.stringify(csvDecision)));
  assert(block, "First briefing after the CSV report missed the current decision");
  assert.match(block, /^  Reported outcomes: 2 passing checks from 1 report\.$/mu);
  for (const [label, text] of [["Worked", csvLabel], ["Worked", csvTrailing],
    ["Earlier version only — Worked", jsonPass], ["Earlier version only — Did not work", jsonFail]]) {
    assert(block.split("\n").some(line => line.startsWith("  - " + label + " (Jarvis,") && line.endsWith(JSON.stringify(text))), text);
  }
  console.log("PASS first briefing after a Jarvis append includes both CSV checks and earlier JSONL results; a pending publication recovers on an exact retry");
}

if (process.argv[2] === "--child") {
  assert.equal(path.dirname(process.cwd()), path.resolve(os.tmpdir()));
  assert(path.basename(process.cwd()).startsWith("codexforge-jarvis-publication-"));
  assert.equal(process.env.CODEX_HOME, path.join(process.cwd(), "home"));
  const listener = net.createServer(socket => socket.end());
  listener.listen(0, "127.0.0.1", async () => {
    try {
      // Only draft and cancel local turns. Catch any unexpected provider transport in this process.
      globalThis.fetch = async () => { throw new Error("Unexpected fetch during startup publication test"); };
      await check("http://127.0.0.1:" + listener.address().port);
    } catch (error) { console.error(error); process.exitCode = 1; }
    finally { listener.close(); }
  });
} else {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "codexforge-jarvis-publication-"));
  try {
    for (const file of ["build/Release/codexforge_creator_filesystem.node", ".codex/config.toml"]) {
      const target = path.join(workspace, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(__dirname, "..", file), target);
    }
    const env = { ...process.env, CODEX_HOME: path.join(workspace, "home"), NODE_ENV: "production" };
    for (const key of Object.keys(env)) if (/^CODEXFORGE_(CREATOR|JARVIS_CHAT)_DETERMINISTIC_TEST_/u.test(key)) delete env[key];
    execFileSync(process.execPath, [__filename, "--child"], { cwd: workspace, env, stdio: "inherit", windowsHide: true });
  } finally {
    assert.equal(path.dirname(workspace), path.resolve(os.tmpdir()));
    fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
}
