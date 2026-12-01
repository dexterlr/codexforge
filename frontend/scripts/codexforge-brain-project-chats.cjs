"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { comparablePath, databaseFile } = require("@/lib/codexforge/brain/learning/codex-history.server");
const { CODEXFORGE_PROJECT_ROOT } = require("@/lib/codexforge/server-safe-paths");

function userChat(source, threadSource, agentPath) {
  if (agentPath || (threadSource != null && !["user", "agent_created_thread", "chatgpt_handoff"].includes(threadSource))) return false;
  return source === "cli" || source === "vscode" || (source === "exec" && threadSource === "user");
}

function projectCwd(cwd) {
  if (typeof cwd !== "string" || !path.isAbsolute(cwd)) return false;
  const root = comparablePath(fs.realpathSync.native(CODEXFORGE_PROJECT_ROOT));
  const leaf = comparablePath(cwd);
  const relative = path.relative(root, leaf);
  if (!relative) return true;
  if (path.isAbsolute(relative) || relative.split(path.sep).some(part =>
    ["..", ".git", ".codex", ".codexforge", "node_modules", ".next"].includes(part))) return false;
  try {
    if (comparablePath(fs.realpathSync.native(cwd)) !== leaf) return false;
    for (let dir = leaf; dir !== root; dir = path.dirname(dir)) {
      if (fs.existsSync(path.join(dir, ".git")) || fs.existsSync(path.join(dir, ".codex", "config.toml"))) return false;
    }
    return true;
  } catch { return false; }
}

function eligible(row, since) {
  return since !== null && row && row.history_mode === "paginated" &&
    Number.isSafeInteger(row.started) && row.started >= since &&
    userChat(row.source, row.thread_source, row.agent_path) && projectCwd(row.cwd);
}

const columns = "id, cwd, history_mode, source, thread_source, agent_path, rollout_path, archived, COALESCE(created_at_ms, created_at * 1000) AS started";

function withCatalog(home, read) {
  if (!path.isAbsolute(home) || comparablePath(fs.realpathSync.native(home)) !== comparablePath(home)) {
    throw new Error("Unexpected Codex home.");
  }
  const db = new DatabaseSync(databaseFile(home, "state_5.sqlite"), { readOnly: true });
  try {
    db.exec("PRAGMA query_only = ON; PRAGMA trusted_schema = OFF;");
    return read(db);
  } finally { db.close(); }
}

function listProjectChats(home, since) {
  return withCatalog(home, db => db.prepare("SELECT " + columns + " FROM threads WHERE created_at >= ? AND history_mode='paginated' AND source IN ('cli','vscode','exec')")
    .all(Math.floor(since / 1000)).filter(row => eligible(row, since)));
}

function catalogChat(home, id) {
  return withCatalog(home, db => db.prepare("SELECT " + columns + " FROM threads WHERE id=?").get(id));
}

// Project chats share the history WAL. A write for one should not rescan every other chat's messages.
function projectionPositions(home, rows) {
  const positions = new Map();
  if (!rows.length) return positions;
  let db;
  try {
    db = new DatabaseSync(databaseFile(home, "thread_history_1.sqlite"), { readOnly: true });
    db.exec("PRAGMA query_only = ON; PRAGMA trusted_schema = OFF; BEGIN;");
    const read = db.prepare("SELECT next_rollout_byte_offset, next_rollout_ordinal FROM thread_history_projection_state WHERE thread_id=?");
    for (const { id } of rows) {
      const row = read.get(id);
      if (row) positions.set(id, row.next_rollout_byte_offset + "/" + row.next_rollout_ordinal);
    }
  } catch { /* If the projection is unavailable, use the message revision directly. */ }
  finally { db?.close(); }
  return positions;
}

function eligibleHeader(header, since) {
  const payload = header?.type === "session_meta" && header.payload;
  return payload && eligible({ ...payload, started: Date.parse(payload.timestamp) }, since);
}

module.exports = { listProjectChats, catalogChat, eligible, eligibleHeader, projectCwd, projectionPositions };
