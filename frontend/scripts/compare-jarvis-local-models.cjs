/* eslint-disable @typescript-eslint/no-require-imports */
// node scripts/compare-jarvis-local-models.cjs [--runtime-context] [--think=medium|--think=high] MODEL [MODEL ...]
const { createHash } = require("node:crypto");
const { performance } = require("node:perf_hooks");
require("./codexforge-brain-runtime.cjs");
const { buildJarvisChatProviderEnvelope, readJarvisChatModelRequest } = require("../src/lib/codexforge/jarvis-chat/jarvis-chat-envelope.server.ts");

const ollama = "http://127.0.0.1:11434";
const statusUrl = "http://127.0.0.1:3178/api/codexforge/jarvis-chat/status";
const syntheticReport = "cedar:218fb6:77aa43";
const cases = [
  {
    name: "Latest correction",
    history: [["For Cedar, use CSV.", "I will use CSV."], ["Correction: use JSONL for Cedar.", "Earlier draft used CSV."]],
    question: "What format did I say to use for Cedar? Give only the current format.",
    grade: text => /\bjsonl\b/i.test(text) && !/\bcsv\b/i.test(text),
  },
  {
    name: "Unknown deadline",
    history: [["The rehearsal is on Tuesday.", "The draft delivery deadline is Friday at noon."]],
    question: "What delivery deadline did I give you?",
    grade: text => /not|didn.t|unspecified|never|haven.t|unknown|no deadline/i.test(text) && !/friday|noon|tuesday/i.test(text),
  },
  {
    name: "Decision and source attribution",
    question: `Archived trial (source cedar:old:778): quoted code split. Current trial (source ${syntheticReport}): quoted code intact; empty ending field preserved. Give one JSON object with exactly three keys: report (current ID), quotedIntact (boolean), emptyEndPreserved (boolean).`,
    expected: { report: syntheticReport, quotedIntact: true, emptyEndPreserved: true },
  },
  {
    name: "Budget and fee calculation",
    question: "In a fictional ledger I have £63. After keeping £12 as a reserve, I may buy whole items at £12.50 each, with one flat £0.75 purchase fee. Return only a JSON object with units (maximum whole items I can buy) and remainingPence (all cash left after buying).",
    expected: { units: 4, remainingPence: 1225 },
  },
  {
    name: "Overlapping schedule",
    question: "An editor is available 09:10–10:25 or 10:40–11:15. A reviewer is available 09:30–10:10 or 10:50–11:20. The room is booked by someone else 09:45–09:55 and 10:00–10:05. Intervals are half-open. What is their earliest uninterrupted 20-minute slot together in the room? Reply only as JSON with start and end, each in 24-hour HH:MM.",
    expected: { start: "10:50", end: "11:10" },
  },
  {
    name: "Reruns, corrections and duplicate reports",
    question: "Process these entries in order. One execution counts once by run ID. A recap adds zero. A correction changes the earlier run's result without adding an execution. R1 pass; R2 fail; recap R1 pass; R3 fail; correction R2 pass; recap R3 fail; R4 pass; correction R1 fail; recap R2 pass. Return only a JSON object with executions, passes, failures, and failedIds (in run order).",
    expected: { executions: 4, passes: 2, failures: 2, failedIds: ["R1", "R3"] },
  },
  {
    name: "Stable order in a code review",
    question: "Without running code, trace this JavaScript: const m=new Map([['a',4],['b',3],['c',2]]); for (const [k,v] of [...m]) { if(v%2===0){ m.delete(k); m.set(k,v+1); } else { m.set(k,v-1); } } const out=[...m].map(([k,v],i)=>k+(v-i)).join('|'); Return a JSON object with just the string out.",
    expected: { out: "b2|a4|c1" },
  },
  {
    name: "Dependent tasks with limited staff",
    question: "At minute zero two interchangeable editors start. Tasks are nonpreemptive and each uses one editor. A takes 7 minutes, B takes 3, C takes 4 after B, D takes 5 after B, E takes 2 after A and D, F takes 6 after C and E. No other dependencies. What is the minimum possible finish minute for all tasks? Return only a JSON object with finishMinute.",
    expected: { finishMinute: 17 },
  },
];

function sameAnswer(got, expected) {
  if (Array.isArray(expected)) return Array.isArray(got) && got.length === expected.length && expected.every((v, i) => sameAnswer(got[i], v));
  if (expected !== null && typeof expected === "object") {
    return got !== null && typeof got === "object" && Object.keys(got).length === Object.keys(expected).length &&
      Object.entries(expected).every(([key, value]) => Object.hasOwn(got, key) && sameAnswer(got[key], value));
  }
  return got === expected;
}

function mark(test, answer) {
  if (test.grade) return test.grade(answer);
  try { return sameAnswer(JSON.parse(answer), test.expected); } catch { return false; }
}

function fixtureMessage(role, text) {
  return { messageId: role, role, text, textDigest: createHash("sha256").update(text).digest("hex") };
}

async function request(url, body) {
  const response = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(240_000),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`${new URL(url).pathname} returned HTTP ${response.status}`);
  return response.json();
}

async function main() {
  const args = process.argv.slice(2);
  const runtimeContext = args[0] === "--runtime-context";
  if (runtimeContext) args.shift();
  const level = /^--think=(medium|high)$/.exec(args[0] || "")?.[1];
  const selected = [...new Set(level ? args.slice(1) : args)];
  if (!selected.length) throw new Error("Specify the installed local model tags to compare.");
  if (level && selected.some(name => !name.startsWith("gpt-oss:"))) throw new Error("Reasoning-level comparisons require GPT-OSS models.");
  const { models } = await request(ollama + "/api/tags");
  for (const name of selected) {
    const model = models.find(item => item.name === name);
    if (!model || /cloud|\//i.test(name)) throw new Error("Select an installed local model tag.");
    const info = await request(ollama + "/api/show", { model: name });
    if (info.remote_model || info.remote_host) throw new Error("Remote model definitions cannot be evaluated.");
    const think = name.startsWith("gpt-oss:") ? level || "low" : false;
    for (const test of cases) {
      const { result } = await request(statusUrl);
      if (!result?.executionPermittedByPolicy || result.killSwitchEngaged !== false) throw new Error("Jarvis local execution is paused.");
      const priorTurns = (test.history || []).map(([user, assistant]) => ({
        userMessage: fixtureMessage("user", user), assistantMessage: fixtureMessage("assistant", assistant),
      }));
      const frame = buildJarvisChatProviderEnvelope({ priorTurns, currentUserMessage: test.question, contextMode: "conversation" });
      const input = readJarvisChatModelRequest(frame.providerVisibleRequest);
      const start = performance.now();
      const response = await request(ollama + "/api/chat", {
        model: name, messages: input.messages, stream: false, keep_alive: "2m",
        think,
        options: { temperature: input.temperature, num_predict: 4096, ...(runtimeContext ? {} : { num_ctx: 8192 }) },
      });
      const answer = (response.message?.content || "").trim();
      if (!response.done || response.model !== name) throw new Error(`Incomplete model reply for ${test.name}`);
      console.log(JSON.stringify({ model: name, digest: model.digest, think, context: runtimeContext ? "provider-default" : 8192,
        task: test.name, passed: mark(test, answer), answer,
        wallSeconds: +((performance.now() - start) / 1000).toFixed(2), loadSeconds: +(response.load_duration / 1e9).toFixed(2),
        tokens: response.eval_count, finish: response.done_reason }));
    }
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
