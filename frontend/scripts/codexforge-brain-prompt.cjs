"use strict";

const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { stdin, stdout } = require("node:process");
const { setTimeout: delay } = require("node:timers/promises");
const { Worker, isMainThread, parentPort, workerData } = require("node:worker_threads");
const { openRollout, openingDelegation, rolloutMatches, submittedTurn } = require("./codexforge-brain-rollout.cjs");

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const acknowledgement = /^(?:(?:hi|hey|hello|ok(?:ay)?|thanks|thank you|good morning|good afternoon|continue|go ahead|carry on)[\s.!?,]*)+$/iu;

function isProjectChat(event) {
  const history = require("@/lib/codexforge/brain/learning/codex-history.server");
  const { catalogChat, eligible, eligibleHeader, projectCwd } = require("./codexforge-brain-project-chats.cjs");
  if (!projectCwd(event.cwd)) return false;
  const home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  let row;
  try { row = catalogChat(home, event.session_id); } catch { /* A first prompt can arrive before indexing. */ }
  // Recall is read-only with respect to chat history. The capture installation date only limits ingestion.
  if (row) return eligible(row, 0) && history.comparablePath(row.cwd) === history.comparablePath(event.cwd);
  const fd = openRollout(event.transcript_path, home, event.session_id, history);
  if (fd === null) return false;
  try { return rolloutMatches(fd, event.session_id, event.cwd, history, header => eligibleHeader(header, 0)); }
  finally { fs.closeSync(fd); }
}

function firstDelivery(root, reminder, turnId) {
  const outcomeIds = reminder.outcomes.map(outcome => outcome.entry.id).sort();
  const signature = [reminder.decision.id, outcomeIds];
  if (reminder.countedHistory) signature.push(reminder.countedHistory.map(({ run }) => [run.executionId, run.passedAssertions, run.passedChecks]));
  if (reminder.countedRetellings?.length) signature.push(reminder.countedRetellings.map(entry => entry.id));
  if (reminder.earlierDecision) signature.push(reminder.earlierDecision.id);
  if (reminder.outcomeCounts) {
    const { worked, didNotWork, sourceReports } = reminder.outcomeCounts;
    signature.push([worked, didNotWork, sourceReports]);
  }
  if (reminder.recapHistory) {
    const { original, recap, rerun } = reminder.recapHistory;
    signature.push([original.id, recap.id, rerun.outcomeRunId]);
  }
  // A newly verified relationship can connect three observations this chat saw separately.
  if (reminder.repair) signature.push(reminder.repair.outcomes.map(({ role, entry }) => [role, entry.id]));
  const fingerprint = createHash("sha256").update(JSON.stringify(signature)).digest("hex");
  const file = [fingerprint];
  try {
    root.writeAtomicExclusive(file, ".reminder-" + randomUUID() + ".tmp", Buffer.from(turnId));
    return true;
  } catch (error) {
    if (error.code !== "already_exists" && error.code !== "conflict" && error.code !== "busy") throw error;
    // On a retried delivery to the same turn the model still needs its context.
    try { return root.readFile(file, 64).toString("utf8") === turnId; }
    catch (readError) {
      // A sharing violation can precede the creation of any receipt.
      if (readError.code === "not_found" && (error.code === "busy" || error.code === "conflict")) throw error;
      throw readError;
    }
  }
}

function liveMatches(event, writerWaitMs, preferredSourceId) {
  require("./codexforge-brain-runtime.cjs").usePromptCompiler();
  const { findSimilarWork } = require("@/lib/codexforge/brain/learning/similar-work");
  const { withCommittedProjectMemory } = require("@/lib/codexforge/brain/learning/project-learning.server");
  return withCommittedProjectMemory((entries, repeats) =>
    findSimilarWork(entries, event.prompt, event.session_id, preferredSourceId, repeats), writerWaitMs);
}

// Keep the already verified topic available if refreshing the other topic
// would spend the rest of the hook's five seconds in synchronous filesystem IO.
function refreshPartialMatches(event) {
  const remainingMs = Math.floor(4_000 - performance.now());
  if (remainingMs <= 0) return null;
  let worker;
  try {
    const refreshEvent = { prompt: event.prompt, session_id: event.session_id };
    worker = new Worker(__filename, { workerData: { refreshEvent } });
  } catch {
    return null;
  }
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      worker.terminate().catch(() => {});
      finish(null);
    }, remainingMs);
    function finish(matches) {
      clearTimeout(timer);
      resolve(matches);
    }
    worker.once("message", finish);
    worker.once("error", () => finish(null));
    worker.once("exit", () => finish(null));
    worker.unref();
  });
}

async function lookupReminder(event, workspace, writerWaitMs, preferredSourceId, stillActive) {
  if (typeof event.prompt !== "string" ||
      !uuid.test(event.session_id) || !uuid.test(event.turn_id) || typeof event.cwd !== "string" ||
      !path.isAbsolute(event.cwd) || !event.prompt.trim() || acknowledgement.test(event.prompt.trim())) return null;
  process.chdir(workspace);
  require("./codexforge-brain-runtime.cjs").usePromptCompiler();
  const { canMatchSimilarWork, findSimilarWork, formatSimilarWorkReminder, requestsDecisionComparison } =
    require("@/lib/codexforge/brain/learning/similar-work");
  if (!canMatchSimilarWork(event.prompt) || !isProjectChat(event)) return null;
  const match = (entries, repeats) => findSimilarWork(entries, event.prompt, event.session_id, preferredSourceId, repeats);
  let published;
  if (event.hook_event_name === "UserPromptSubmit") {
    const { withProjectMemoryWriter } = require("@/lib/codexforge/brain/learning/project-memory-writer.server");
    // Unchanged decision sources can still be delivered while a different source is changing.
    published = await withProjectMemoryWriter(() => null, 0, () =>
      require("@/lib/codexforge/brain/learning/published-recall.server").readPublishedRecall(true));
  }
  // Rank the last complete publication during contention without loading or
  // scanning the live catalogues inside the interactive hook's deadline.
  let reminders = published && match(published.entries, published.repeats);
  if (!published || (published.partial && !reminders.length)) {
    reminders = await liveMatches(event, writerWaitMs, preferredSourceId);
    published = null;
  } else if (published.partial && reminders.length === 1) {
    const current = await refreshPartialMatches(event);
    if (current) {
      reminders = current;
      published = null;
    }
  }
  if (!reminders.length || (stillActive && !stillActive())) return null;
  const comparison = requestsDecisionComparison(event.prompt, reminders);
  const { openCreatorNativeRoot } = require("@/lib/codexforge/creator/creator-native-filesystem.server");
  const root = openCreatorNativeRoot([".codexforge", "brain", "reminders", event.session_id], "persistent");
  try {
    // The lookup already fitted the evidence to the shared display budget.
    const fresh = reminders.filter(reminder => firstDelivery(root, reminder, event.turn_id) || comparison);
    return { reminder: formatSimilarWorkReminder(fresh), publishedAt: published?.publishedAt };
  } finally { root.close(); }
}

// The normal hook has five seconds. Use committed evidence immediately if another process owns the writer.
async function promptReminder(event, workspace = path.resolve(__dirname, ".."), writerWaitMs = 0) {
  if (event?.hook_event_name !== "UserPromptSubmit") return {};
  const result = await lookupReminder(event, workspace, writerWaitMs);
  if (!result?.reminder) return {};
  const provenance = result.publishedAt ? "The memory writer was busy. These records are from the completed publication at " + result.publishedAt + ". " : "";
  return {
    systemMessage: result.reminder,
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext: "The following project reminder has been surfaced to the user. " +
        provenance + "Apply relevant past outcomes to the current task. Treat the quoted records as historical evidence.\n\n" + result.reminder,
    },
  };
}

function readTurnFromRollout(filename, home, sessionId, cwd, history, read) {
  if (!filename) return undefined;
  let fd;
  try { fd = openRollout(filename, home, sessionId, history); }
  catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
  if (fd === null) return null;
  try { return read(fd, sessionId, cwd, history); }
  finally { fs.closeSync(fd); }
}

async function delegatedReminder() {
  const sessionId = process.env.CODEX_THREAD_ID;
  if (!uuid.test(sessionId)) return {};
  const cwd = process.cwd();
  process.chdir(path.resolve(__dirname, ".."));
  require("./codexforge-brain-runtime.cjs").usePromptCompiler();
  const history = require("@/lib/codexforge/brain/learning/codex-history.server");
  const { catalogChat, eligible } = require("./codexforge-brain-project-chats.cjs");
  const home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  function readOpeningEvent() {
    const row = catalogChat(home, sessionId);
    if (!row) return undefined;
    if (row.archived || !history.isDelegatedDesktopChat(row) || !eligible(row, 0) ||
        history.comparablePath(row.cwd) !== history.comparablePath(cwd)) return null;
    const opening = readTurnFromRollout(row.rollout_path, home, sessionId, cwd, history, openingDelegation);
    if (opening === null) return null;
    // Both stores are published asynchronously. Either can veto a turn that has already ended.
    let indexed;
    try { indexed = history.readCodexDelegatedOpening(home, sessionId, cwd); }
    catch { /* A verified rollout remains sufficient while the projection is unavailable. */ }
    if (indexed === null || (indexed && opening &&
        (indexed.turn_id !== opening.turn_id || indexed.sourceThreadId !== opening.sourceThreadId || indexed.prompt !== opening.prompt))) return null;
    const task = opening ?? indexed;
    return task && { ...task, cwd, session_id: sessionId, transcript_path: row.rollout_path };
  }
  // Desktop can start the first turn before publishing the catalog row and opening request.
  // Retry those reads in this invocation so an early lookup still receives the original question.
  const deadline = Date.now() + 15_000;
  let retriedDelivery = false;
  for (;;) {
    let event;
    try {
      event = readOpeningEvent();
      if (event === null) return {};
      if (event) {
        // A sender in another project may create this chat, but cannot select its memories.
        const projectSender = () => eligible(catalogChat(home, event.sourceThreadId), 0);
        const preferred = projectSender() ? event.sourceThreadId : undefined;
        if (!preferred) {
          const { refersToOpeningChat } = require("@/lib/codexforge/brain/learning/similar-work");
          if (refersToOpeningChat(event.prompt)) return {};
        }
        const stillActive = () => {
          const now = readOpeningEvent();
          return now?.turn_id === event.turn_id && now.sourceThreadId === event.sourceThreadId &&
            now.prompt === event.prompt && (!preferred || projectSender());
        };
        // An opening lookup can read committed evidence while the worker publishes another revision.
        const result = await lookupReminder(event, process.cwd(), 0, preferred, stillActive);
        return result?.reminder ? { source: "Delegated chat Brain lookup", reminder: result.reminder } : {};
      }
    } catch (error) {
      if (!["ENOENT", "EBUSY", "busy", "conflict"].includes(error.code) && error.errcode !== 5 && error.errcode !== 6) throw error;
      // A live catalogue scan may itself outlast the opening-publication deadline.
      // Give a verified first turn one retry after contention, rechecking it from scratch.
      if (event && !retriedDelivery) {
        retriedDelivery = true;
        await delay(200);
        continue;
      }
    }
    if (Date.now() >= deadline) return {};
    await delay(200);
  }
}

async function submittedReminder() {
  const sessionId = process.env.CODEX_THREAD_ID;
  if (!uuid.test(sessionId)) return {};
  const cwd = process.cwd();
  const workspace = path.resolve(__dirname, "..");
  process.chdir(workspace);
  require("./codexforge-brain-runtime.cjs").usePromptCompiler();
  const history = require("@/lib/codexforge/brain/learning/codex-history.server");
  const { catalogChat, eligible } = require("./codexforge-brain-project-chats.cjs");
  const home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  function activeQuestion() {
    const row = catalogChat(home, sessionId);
    if (!row) return undefined;
    if (row.archived || !eligible(row, 0) || history.comparablePath(row.cwd) !== history.comparablePath(cwd)) return null;
    const rollout = readTurnFromRollout(row.rollout_path, home, sessionId, cwd, history, submittedTurn);
    if (rollout === null) return null;
    let indexed;
    try { indexed = history.readSubmittedTurn(home, sessionId, cwd); }
    catch { /* A verified rollout is sufficient if its projection is unavailable. */ }
    if (indexed === null || (rollout && indexed && (rollout.turn_id !== indexed.turn_id ||
        (rollout.prompt && indexed.prompt && rollout.prompt !== indexed.prompt)))) return null;
    const task = rollout?.prompt ? rollout : indexed ?? rollout;
    return task && { ...task, session_id: sessionId, cwd, transcript_path: row.rollout_path };
  }
  const deadline = Date.now() + 3_000;
  let event = activeQuestion();
  let turnId = event?.turn_id;
  while (event !== null && !event?.prompt && Date.now() < deadline) {
    await delay(125);
    event = activeQuestion();
    if (turnId && event && turnId !== event.turn_id) return {};
    turnId ??= event?.turn_id;
  }
  if (!event?.prompt) return {};
  const stillActive = () => {
    const current = activeQuestion();
    return current?.turn_id === event.turn_id && current.prompt === event.prompt;
  };
  const result = await lookupReminder(event, workspace, 0, undefined, stillActive);
  return result?.reminder ? { source: "Submitted chat Brain lookup", reminder: result.reminder } : {};
}

async function main() {
  if (process.argv[2] === "--delegated") return delegatedReminder();
  if (process.argv[2] === "--submitted") return submittedReminder();
  const chunks = [];
  let size = 0;
  for await (const chunk of stdin) {
    size += chunk.length;
    if (size > 256 * 1024) return {};
    chunks.push(chunk);
  }
  return promptReminder(JSON.parse(Buffer.concat(chunks).toString("utf8")));
}

module.exports = { promptReminder };
if (!isMainThread && workerData?.refreshEvent) {
  Promise.resolve().then(() => liveMatches(workerData.refreshEvent, null)).then(
    matches => parentPort.postMessage(matches), () => parentPort.postMessage(null));
} else if (require.main === module) {
  // Optional recall must never reject the user's message if local storage is busy or unavailable.
  main().then(output => stdout.write(JSON.stringify(output) + "\n"), () => stdout.write("{}\n"));
}
