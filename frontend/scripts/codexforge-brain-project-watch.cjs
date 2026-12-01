"use strict";

const os = require("node:os");
const path = require("node:path");
const history = require("@/lib/codexforge/brain/learning/codex-history.server");
const { extractCodexChatMemory } = require("@/lib/codexforge/brain/learning/project-learning");
const { mergeRetainedChatMemory } = require("@/lib/codexforge/brain/learning/retained-chat-memory.server");
const { projectCaptureSince } = require("@/lib/codexforge/brain/learning/project-capture-policy.server");
const { listProjectChats, catalogChat, eligible, projectionPositions } = require("./codexforge-brain-project-chats.cjs");
const { createRolloutGuard } = require("./codexforge-brain-rollout-watch.cjs");

const home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
const observed = new Map();
let generation;

/** Reconcile catalog admissions and guarded rollouts on WAL notifications, with an interval backstop. */
function observeProjectChats(linkedId) {
  const since = projectCaptureSince();
  if (generation !== since) {
    for (const { guard } of observed.values()) guard.close();
    observed.clear();
    generation = since;
  }
  const result = { active: 0, guarded: 0, saved: false };
  if (since === null) return result;
  const rows = listProjectChats(home, since).filter(row => row.id !== linkedId);
  const positions = projectionPositions(home, rows);
  const now = Date.now();
  const present = new Set();
  for (const row of rows) {
    present.add(row.id);
    let state = observed.get(row.id);
    if (state && (state.cwd !== row.cwd || state.started !== row.started)) {
      state.guard.close();
      observed.delete(row.id);
      state = undefined;
    }
    if (!state) {
      state = { cwd: row.cwd, started: row.started, revision: null, checkedAt: 0, savedTail: false };
      state.guard = createRolloutGuard(row.id, row.cwd, () => projectCaptureSince() === since,
        () => { state.savedTail = true; }, row.started);
      observed.set(row.id, state);
    }
    if (!row.archived) result.active++;
    try {
      if (state.guard.poll(() => row.archived ? null : row.rollout_path)) result.guarded++;
      if (state.savedTail) { state.savedTail = false; result.saved = true; }
      const position = positions.get(row.id);
      if (position !== undefined && position === state.position && now - state.checkedAt < 60_000) continue;
      const revision = history.codexHistoryRevision(home, row.id, row.cwd);
      if (revision !== null && revision !== state.revision) {
        const messages = history.readCodexHistory(home, row.id, row.cwd);
        if (!messages || !eligible(catalogChat(home, row.id), since) || projectCaptureSince() !== since) continue;
        const fresh = messages.filter(message => Date.parse(message.at) >= row.started);
        mergeRetainedChatMemory(row.id, extractCodexChatMemory(row.id, fresh));
        state.revision = revision;
        result.saved = true;
      }
      state.position = position;
      state.checkedAt = now;
    } catch { /* Retry this chat independently if its history or archive is busy. */ }
  }

  for (const [id, state] of observed) {
    if (present.has(id)) continue;
    // Re-check the missing ID: a reclassified or moved chat must disconnect without reading its tail.
    const current = catalogChat(home, id);
    if (!current && state.guard.hasPending()) state.guard.poll(() => null);
    else if (current) state.guard.close();
    if (state.savedTail) { state.savedTail = false; result.saved = true; }
    if (current || !state.guard.hasPending()) observed.delete(id);
  }
  return result;
}

module.exports = { observeProjectChats };
