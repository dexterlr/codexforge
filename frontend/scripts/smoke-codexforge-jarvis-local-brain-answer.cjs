/* eslint-disable @typescript-eslint/no-require-imports */
// Run with playwright-core and Edge against a local dev server. The browser sees only synthetic API responses.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { chromium } = require("playwright-core");
require("./codexforge-brain-runtime.cjs");
const { decisionAnswer, decisionChoices, decisionSubject, resultAnswer } = require("@/lib/codexforge/jarvis-chat/components/local-brain-answer");

const chat = "e".repeat(24);
const at = "2026-01-01T00:00:00.000Z";
function record(message, clause, text, kind = "decision", owner = null) {
  return { id: `codex-chat:${chat}:assistant:${message}:${clause}`, text, kind, relatedDecisionId: owner,
    sourceId: chat, sourceType: "codex-chat", sourceLabel: "Assistant report", at };
}
const old = record("before", 0, "Use JSONL for the Verbena parcel manifest.");
const current = record("current", 0, "Use CSV for the Verbena parcel manifest.");
current.supersedesDecisionId = old.id;
old.supersededByDecisionId = current.id;
const carrier = record("carrier", 0, "Use TSV for the Verbena carrier manifest.");
const trailing = record("csv-report", 0, "The trailing comma produced an empty last field.", "worked", current.id);
const quoted = record("csv-report", 1, "The quoted fruit label preserved the embedded comma.", "worked", current.id);
const oldFail = record("jsonl-report", 0, "The JSONL parser rejected the trailing comma.", "did-not-work", old.id);
const carrierFail = record("carrier-report", 0, "The carrier check failed for depot names.", "did-not-work", carrier.id);
const recap = record("recap", 0, trailing.text, "worked", current.id);
const original = record("poplar-a", 0, "The Poplar checksum check passed.", "worked");
const repeated = { ...record("poplar-b", 0, original.text, "worked"), at: "2026-01-01T00:01:00.000Z" };
const rerun = { ...record("poplar-c", 0, original.text, "worked"), at: "2026-01-01T00:02:00.000Z", outcomeRunId: "exec-poplar-2" };
const feed = { ok: true, developmentChatStatus: "connected",
  result: [old, current, carrier, trailing, quoted, oldFail, carrierFail, original, rerun],
  repeats: [{ original: trailing, repeat: recap }, { original, repeat: repeated }] };
const reportId = trailing.id.slice(0, -2);

test("long local excerpts stay bounded with complete, deduplicated source IDs", () => {
  const long = Array.from({ length: 40 }, (_, n) => record("long-report-" + n, 0,
    "Check " + n + " " + "recorded detail ".repeat(25), n % 2 ? "worked" : "did-not-work", current.id));
  const answer = decisionAnswer([current, old], [...feed.result, ...long], feed.repeats);
  assert(answer.length <= 1200);
  assert(answer.includes("22 passing checks and 20 failing checks"));
  assert(answer.includes("Current failed"));
  const ids = [...answer.matchAll(/^\[\d+\] (.+)$/gm)].map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  const candidates = decisionChoices(feed.result, "", decisionSubject("What did we decide about the Verbena manifest?"));
  assert.deepEqual(new Set(candidates.map(([choice]) => choice.id)), new Set([current.id, carrier.id]));
  const timeline = resultAnswer([{ label: "Original result", entry: original },
    { label: "Executed rerun · 1 new result", entry: rerun },
    ...Array.from({ length: 5 }, (_, n) => ({ label: "Repeated report · 0 new results", entry: record("recap-" + n, 0, original.text, "worked") }))]);
  assert(timeline.includes("5 repeated reports (0 new results) and 1 verified rerun."));
  assert(timeline.includes(rerun.outcomeRunId));
});

test("composer answers locally, selects sources and keeps the draft under manual control", async t => {
  const origin = new URL(process.env.JARVIS_LOCAL_TEST_ORIGIN || "http://127.0.0.1:3178").origin;
  assert.equal(new URL(origin).hostname, "127.0.0.1");
  const runtime = { providerKey: "ollama-local", modelKey: "ollama-local::gpt-oss:20b", runtimeModel: "gpt-oss:20b",
    dataBoundary: "local-machine", maximumOutputTokens: 4096, costClass: "local-no-provider-token-charge",
    approvalMode: "manual-approval-then-separate-execution", streaming: "unavailable", memory: "current-conversation-or-none",
    killSwitchEngaged: false, executionPermittedByPolicy: true, providerAvailability: "not-checked" };
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: "block" });
  const seenReports = [], unexpected = [];
  await context.route("**/*", route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin === origin && req.method() === "GET") {
      if (url.pathname === "/api/codexforge/brain/learning" && url.searchParams.has("report")) {
        const id = url.searchParams.get("report");
        const entry = feed.result.find(item => item.id === id);
        seenReports.push(id);
        return route.fulfill({ json: { ok: !!entry, message: entry?.text } });
      }
      if (url.pathname === "/api/codexforge/brain/learning") return route.fulfill({ json: feed });
      if (url.pathname.endsWith("/learning/report-copies")) return route.fulfill({ json: { ok: true, copy: null } });
      if (url.pathname === "/api/codexforge/jarvis-chat/conversations") return route.fulfill({ json: { ok: true, result: [] } });
      if (url.pathname === "/api/codexforge/jarvis-chat/status") return route.fulfill({ json: { ok: true, result: runtime } });
      if (url.pathname === "/jarvis" || url.pathname.startsWith("/_next/") || url.pathname === "/favicon.ico") return route.continue();
    }
    unexpected.push(req.method() + " " + url.pathname);
    return route.abort();
  });
  const page = await context.newPage();
  await page.goto(origin + "/jarvis", { waitUntil: "domcontentloaded" });
  const draft = page.getByLabel("Message Jarvis", { exact: true });
  const section = page.getByRole("region", { name: "Related Brain memory" });
  const answer = section.locator("h4").filter({ hasText: "Local Brain answer" }).locator("+ p");
  const specific = "What did we decide about the Verbena parcel manifest?";
  await draft.fill(specific);
  await answer.waitFor();
  const text = await answer.innerText();
  assert(text.includes(current.text) && text.includes(trailing.text) && text.includes(quoted.text));
  assert(text.includes("2 passing checks from 1 report") && text.includes("0 additional checks"));
  assert(text.includes("Earlier failed") && text.includes(oldFail.text) && !text.includes(carrierFail.text));
  assert.equal(text.split(reportId).length - 1, 1);
  assert.equal(await draft.inputValue(), specific);
  await section.getByText("Review full history and sources").click();
  const row = section.getByRole("listitem").filter({ hasText: quoted.text }).first();
  await row.getByRole("button", { name: /Read source/ }).click();
  await row.getByText("Report ID · " + reportId, { exact: true }).waitFor();
  assert.deepEqual(seenReports, [quoted.id]);

  const ambiguous = "Decision history for the Verbena manifest";
  await draft.fill(ambiguous);
  const select = section.getByRole("combobox", { name: "Which decision did you mean?" });
  await select.waitFor();
  assert.equal(await select.inputValue(), "");
  assert.equal(await answer.count(), 0);
  await select.selectOption(current.id);
  await section.getByRole("button", { name: "Add to draft" }).click();
  assert((await draft.inputValue()).includes(reportId));
  await select.selectOption(carrier.id);
  assert((await answer.innerText()).includes(carrierFail.text));
  await section.getByRole("button", { name: "Replace in draft" }).click();
  const attached = await draft.inputValue();
  assert(attached.startsWith(ambiguous) && attached.includes(carrierFail.text) && !attached.includes(reportId));
  assert.equal(attached.split("[Brain memory]").length, 2);
  assert.equal(await select.inputValue(), carrier.id);
  await draft.fill("Decision history for the unknown moon manifest");
  await page.getByText(/No saved decision matched/).waitFor();
  assert.equal(await answer.count(), 0);
  await draft.fill("Result history for the unknown moon checksum check");
  await page.getByText(/No single result history matched/).waitFor();
  assert.equal(await answer.count(), 0);
  await draft.fill("Was the Poplar checksum check rerun or was the result just repeated?");
  await answer.waitFor();
  const timeline = await answer.innerText();
  assert(timeline.includes("Repeated report · 0 new results") && timeline.includes("Executed rerun · 1 new result"));
  assert(timeline.includes(rerun.outcomeRunId));
  assert(await page.getByRole("button", { name: "Send for review", exact: true }).isEnabled());
  assert.deepEqual(unexpected, [], "No external, provider, submission or write requests");
});
