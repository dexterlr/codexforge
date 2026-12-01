import "server-only";
import { existsSync } from "node:fs";
import path from "node:path";
import { dailyBriefStorageDirectory, readDailyBriefById } from "./daily-brief.server";
import { isNewsBriefId, type DailyBrief } from "./daily-brief-types";
import { REPLAY_FIXTURE_VERSION, REPLAY_METHOD_VERSION, replayHypothesis, type ReplayRule } from "./hypothesis-replay";
import { MAX_THESIS_LENGTH, type SavedHypothesis } from "./hypothesis-types";

type RecordRow = { hypothesis: string; result: string | null };
type Database = {
  exec(sql: string): void;
  prepare(sql: string): {
    all(...args: string[]): RecordRow[];
    get(...args: string[]): RecordRow | undefined;
    run(...args: string[]): unknown;
  };
  close(): void;
};

export class HypothesisRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

type Save = {
  action: "save";
  id: string;
  thesis: string;
  sourceUrl: string | null;
  rule: ReplayRule;
  parentId: string | null;
};
type Action = Save | { action: "replay"; id: string };

function parseAction(value: unknown): Action {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new HypothesisRequestError(400, "Invalid research request.");
  const data = value as Record<string, unknown>;
  if (!isNewsBriefId(data.id)) throw new HypothesisRequestError(400, "Invalid hypothesis reference.");
  if (data.action === "replay" && Object.keys(data).length === 2) return { action: "replay", id: data.id };
  if (data.action !== "save" || Object.keys(data).some(key => !["action", "id", "thesis", "rule", "sourceUrl", "parentId"].includes(key))) {
    throw new HypothesisRequestError(400, "Unknown research action or fields.");
  }
  const thesis = typeof data.thesis === "string" ? data.thesis.trim() : "";
  if (!thesis || thesis.length > MAX_THESIS_LENGTH) throw new HypothesisRequestError(400, "Enter a hypothesis of 1 to 2,000 characters.");
  if (data.rule !== "momentum" && data.rule !== "pullback") throw new HypothesisRequestError(400, "Select an available replay rule.");
  if (data.sourceUrl !== null && typeof data.sourceUrl !== "string") throw new HypothesisRequestError(400, "Choose a source from the saved brief.");
  const parentId = data.parentId ?? null;
  if (parentId !== null && (!isNewsBriefId(parentId) || parentId === data.id)) throw new HypothesisRequestError(400, "Invalid original hypothesis reference.");
  return { action: "save", id: data.id, thesis, sourceUrl: data.sourceUrl, rule: data.rule, parentId };
}

function requireBrief(briefId: string, directory: string): DailyBrief {
  const brief = readDailyBriefById(briefId, directory);
  if (!brief) throw new HypothesisRequestError(404, "Saved brief not found.");
  return brief;
}

function withHypotheses<T>(file: string, readOnly: boolean, work: (db: Database) => T): T {
  const sqlite = process.getBuiltinModule?.("node:sqlite") as
    { DatabaseSync: new (file: string, options: { readOnly: boolean }) => Database } | undefined;
  if (!sqlite) throw new HypothesisRequestError(503, "Saved research requires the desktop Node runtime with SQLite.");
  const db = new sqlite.DatabaseSync(file, { readOnly });
  try {
    db.exec("PRAGMA busy_timeout=5000");
    if (readOnly) return work(db);
    db.exec("BEGIN IMMEDIATE");
    db.exec("CREATE TABLE IF NOT EXISTS hypotheses (id TEXT PRIMARY KEY, brief_id TEXT NOT NULL, hypothesis TEXT NOT NULL, result TEXT)");
    db.exec("CREATE INDEX IF NOT EXISTS hypotheses_by_brief ON hypotheses (brief_id)");
    const output = work(db);
    db.exec("COMMIT");
    return output;
  } finally {
    // Closing a connection also rolls back any uncommitted transaction.
    db.close();
  }
}

function decode(row: RecordRow): SavedHypothesis {
  const saved = JSON.parse(row.hypothesis) as SavedHypothesis;
  return {
    ...saved,
    fixtureVersion: typeof saved.fixtureVersion === "string" ? saved.fixtureVersion : null,
    methodVersion: typeof saved.methodVersion === "string" ? saved.methodVersion : null,
    result: row.result === null ? null : JSON.parse(row.result),
  };
}

export function listHypotheses(briefId: string, directory = dailyBriefStorageDirectory()): SavedHypothesis[] {
  requireBrief(briefId, directory);
  const file = path.join(directory, "hypotheses.sqlite");
  if (!existsSync(file)) return [];
  return withHypotheses(file, true, db => {
    // Another process may still be committing the first save in a new database.
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hypotheses'").get()) return [];
    return db.prepare("SELECT hypothesis, result FROM hypotheses WHERE brief_id=? ORDER BY rowid DESC").all(briefId).map(decode);
  });
}

function save(db: Database, brief: DailyBrief, draft: Save, existing: SavedHypothesis | null): SavedHypothesis {
  if (existing) {
    if (existing.thesis !== draft.thesis || existing.sourceUrl !== draft.sourceUrl || existing.rule !== draft.rule || existing.parentId !== draft.parentId) {
      throw new HypothesisRequestError(409, "This reference was already saved with different content. Save edits as a new revision.");
    }
    return existing;
  }
  const source = brief.headlines.find(item => item.url === draft.sourceUrl);
  if (!source && (draft.sourceUrl !== null || brief.headlines.length > 0)) {
    throw new HypothesisRequestError(400, "Choose an original headline from this saved brief.");
  }
  if (draft.parentId && !db.prepare("SELECT 1 FROM hypotheses WHERE brief_id=? AND id=?").get(brief.id, draft.parentId)) {
    throw new HypothesisRequestError(404, "The original hypothesis was not found in this brief.");
  }
  const item = {
    id: draft.id, parentId: draft.parentId, briefId: brief.id, briefDate: brief.date, capturedAt: brief.capturedAt,
    savedAt: new Date().toISOString(), thesis: draft.thesis, sourceUrl: source?.url ?? null, sourceTitle: source?.title ?? null, rule: draft.rule,
    fixtureVersion: REPLAY_FIXTURE_VERSION, methodVersion: REPLAY_METHOD_VERSION,
  };
  db.prepare("INSERT INTO hypotheses (id, brief_id, hypothesis) VALUES (?,?,?)").run(item.id, brief.id, JSON.stringify(item));
  return { ...item, result: null };
}

export function applyHypothesisAction(briefId: string, value: unknown, directory = dailyBriefStorageDirectory()): SavedHypothesis {
  const action = parseAction(value);
  const brief = requireBrief(briefId, directory);
  return withHypotheses(path.join(directory, "hypotheses.sqlite"), false, db => {
    const row = db.prepare("SELECT hypothesis, result FROM hypotheses WHERE id=?").get(action.id);
    const existing = row ? decode(row) : null;
    if (existing && existing.briefId !== brief.id) throw new HypothesisRequestError(404, "Hypothesis not found in this brief.");
    if (action.action === "save") return save(db, brief, action, existing);
    if (!existing) throw new HypothesisRequestError(404, "Hypothesis not found in this brief.");
    if (existing.result) return existing;
    if (existing.fixtureVersion !== REPLAY_FIXTURE_VERSION || existing.methodVersion !== REPLAY_METHOD_VERSION) {
      throw new HypothesisRequestError(409,
        "This draft has missing or unsupported replay versions. Save a new revision to use the current fixture and method.");
    }
    const result = replayHypothesis(existing.briefDate, existing.rule);
    db.prepare("UPDATE hypotheses SET result=? WHERE id=? AND brief_id=?").run(JSON.stringify(result), existing.id, brief.id);
    return { ...existing, result };
  });
}
