"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { stdin, stdout } = require("node:process");

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const { openRollout, readRollout, rolloutMatches } = require("./codexforge-brain-rollout.cjs");

function mergeSessionMessages(indexed, transcript) {
  const messages = new Map(indexed.map(message => [message.role + ":" + message.id, message]));
  let changed = false;
  for (const message of transcript) {
    const key = message.role + ":" + message.id;
    const saved = messages.get(key);
    if (!saved) {
      messages.set(key, message);
      changed = true;
    } else if (saved.turnId === message.turnId && saved.text === message.text && message.countedRuns?.length) {
      const known = new Set(saved.countedRuns?.map(run => run.executionId));
      const extra = message.countedRuns.filter(run => !known.has(run.executionId));
      if (extra.length) {
        messages.set(key, { ...saved, countedRuns: [...(saved.countedRuns ?? []), ...extra] });
        changed = true;
      }
    }
  }
  return changed ? [...messages.values()].sort((a, b) => a.at.localeCompare(b.at)) : null;
}

async function main(workspace = path.resolve(__dirname, "..")) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stdin) {
    size += chunk.length;
    if (size > 32 * 1024) throw new Error("Invalid session event.");
    chunks.push(chunk);
  }
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (event?.hook_event_name !== "SessionEnd" || typeof event.session_id !== "string" || !uuid.test(event.session_id) ||
      typeof event.cwd !== "string" || !path.isAbsolute(event.cwd)) return;
  process.chdir(workspace);
  require("./codexforge-brain-runtime.cjs");
  const history = require("@/lib/codexforge/brain/learning/codex-history.server");
  const { resolveJarvisCreatorRuntimeIdentity } = require("@/lib/codexforge/jarvis-chat/jarvis-creator-runtime-identity.server");
  if (resolveJarvisCreatorRuntimeIdentity().testSuffix) return;
  const { boundThreadId } = require("@/lib/codexforge/brain/learning/development-chat.server");
  const { projectCaptureSince } = require("@/lib/codexforge/brain/learning/project-capture-policy.server");
  const { catalogChat, eligible, eligibleHeader, projectCwd } = require("./codexforge-brain-project-chats.cjs");
  const id = event.session_id;
  const linked = boundThreadId() === id;
  const since = linked ? null : projectCaptureSince();
  if (linked ? history.comparablePath(event.cwd) !== history.comparablePath(fs.realpathSync.native(workspace))
    : since === null || !projectCwd(event.cwd)) return;
  const home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const { extractCodexChatMemory } = require("@/lib/codexforge/brain/learning/project-learning");
  const { parseDecisionChange } = require("@/lib/codexforge/brain/learning/decision-change");
  const { BrainCaptureQueued, mergeRetainedChatMemory } = require("@/lib/codexforge/brain/learning/retained-chat-memory.server");
  let hasChange = false;
  function save(source) {
    const entries = extractCodexChatMemory(id, source);
    try { mergeRetainedChatMemory(id, entries); }
    catch (error) { if (error instanceof BrainCaptureQueued) return; throw error; }
    hasChange ||= entries.some(entry => entry.kind === "decision" && entry.sourceLabel === "User message" &&
      parseDecisionChange(entry.text));
  }
  function stillEnabled() {
    return linked ? boundThreadId() === id : projectCaptureSince() === since;
  }
  let start = 0;
  let catalogVerified = linked;
  if (!linked) {
    let row;
    try { row = catalogChat(home, id); } catch { /* The verified rollout may be the last surviving source. */ }
    if (row) {
      if (!eligible(row, since) || history.comparablePath(row.cwd) !== history.comparablePath(event.cwd)) return;
      catalogVerified = true;
      start = row.started;
    }
  }
  let messages;
  if (catalogVerified) {
    try { messages = history.readCodexHistory(home, id, event.cwd)?.filter(message => Date.parse(message.at) >= start); }
    catch { /* Catalogs may be closing. */ }
  }
  if (!stillEnabled()) return;
  if (messages) save(messages);
  let transcript;
  try {
    const fd = openRollout(event.transcript_path, home, id, history);
    if (fd !== null) {
      try {
        const verified = catalogVerified || rolloutMatches(fd, id, event.cwd, history, header => {
          if (!eligibleHeader(header, since)) return false;
          start = Date.parse(header.payload.timestamp);
          return true;
        });
        if (verified) transcript = readRollout(fd, id, event.cwd, history)?.filter(message => Date.parse(message.at) >= start);
      } finally { fs.closeSync(fd); }
    }
  } catch { /* A verified SQLite snapshot can still be used independently. */ }
  if (!catalogVerified && !transcript) return;
  if (!messages && !transcript) throw new Error("No readable source for the project chat.");
  if (transcript && stillEnabled()) {
    const combined = mergeSessionMessages(messages ?? [], transcript);
    if (combined) save(combined);
  }
  if (hasChange && stillEnabled() && fs.existsSync(path.join(workspace, ".codex", "config.toml"))) {
    // Persist evidence first. Give a closing chat a short opportunity to publish even if the worker is stopped.
    const { publishProjectStartupContext } = require("@/lib/codexforge/brain/learning/startup-context.server");
    await publishProjectStartupContext(100);
  }
}

module.exports = { main, mergeSessionMessages };
if (require.main === module) {
  main().then(() => stdout.write("{}\n")).catch(() => {
    console.error("CodexForge could not finish saving the project chat at session end.");
    process.exitCode = 1;
  });
}
