import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { profileIdPattern, reviewIdPattern } from "../../chatgpt/expert-review";
import { isCompletedChatGPTReview } from "../../chatgpt/review-receipts.server";
import type { CreatorNativeRoot } from "../../creator/creator-native-filesystem.server";
import { JarvisChatPolicyError } from "../../jarvis-chat/jarvis-chat-policy";
import { resolveJarvisCreatorRuntimeIdentity } from "../../jarvis-chat/jarvis-creator-runtime-identity.server";
import { openBrainDataRoot } from "./brain-storage.server";
import type { ProjectMemoryEntry } from "./project-learning";
import { isStartupEvidenceText } from "./startup-evidence";
import type { VerifiedLessonInput, VerifiedLessonResult } from "./verified-lesson";

type SavedLesson = { version: 1; at: string; lesson: VerifiedLessonInput };
const fields = new Set(["profileId", "reviewId", "decision", "evidence", "worked", "failed"]);
const invalid = () => new JarvisChatPolicyError(400, "invalid_lesson",
  "Enter a decision, an evidence or check reference, and what worked or failed. Use one plain line of up to 480 characters for each.");

function lessonText(value: unknown) {
  if (typeof value !== "string" || !isStartupEvidenceText(value.trim())) throw invalid();
  return value.trim();
}

function parseLesson(value: unknown): VerifiedLessonInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  const data = value as Record<string, unknown>;
  if (Object.keys(data).some(key => !fields.has(key)) ||
      typeof data.profileId !== "string" || !profileIdPattern.test(data.profileId) ||
      typeof data.reviewId !== "string" || !reviewIdPattern.test(data.reviewId)) throw invalid();
  const optional = (text: unknown) => text === undefined || (typeof text === "string" && !text.trim()) ? undefined : lessonText(text);
  const worked = optional(data.worked);
  const failed = optional(data.failed);
  if (!worked && !failed) throw invalid();
  return { profileId: data.profileId, reviewId: data.reviewId, decision: lessonText(data.decision),
    evidence: lessonText(data.evidence), ...(worked && { worked }), ...(failed && { failed }) };
}

function directory() {
  const { testSuffix } = resolveJarvisCreatorRuntimeIdentity();
  return [".codexforge", ...(testSuffix ? ["brain-tests", testSuffix] : ["brain"]), "verified-lessons"];
}

function digest(lesson: VerifiedLessonInput) {
  return createHash("sha256").update(JSON.stringify(lesson)).digest("hex");
}

function errorCode(error: unknown) {
  return error instanceof Error && "code" in error ? error.code : undefined;
}

function read(root: CreatorNativeRoot, file: string): SavedLesson {
  const stored = JSON.parse(root.readFile([file], 16_384).toString("utf8"));
  if (stored?.version !== 1 || typeof stored.at !== "string" || !Number.isFinite(Date.parse(stored.at))) {
    throw new Error("Invalid verified lesson record.");
  }
  const lesson = parseLesson(stored.lesson);
  if (digest(lesson) + ".json" !== file) throw new Error("Verified lesson identity mismatch.");
  return { version: 1, at: stored.at, lesson };
}

/** The same receipt and operator-entered facts identify one immutable save across retries and restarts. */
export function saveVerifiedLesson(raw: unknown): VerifiedLessonResult {
  const lesson = parseLesson(raw);
  if (!isCompletedChatGPTReview(lesson.profileId, lesson.reviewId)) {
    throw new JarvisChatPolicyError(404, "review_not_completed", "A completed expert review was not found for this account.");
  }
  const key = digest(lesson);
  const file = key + ".json";
  const lessonId = "verified-lesson:" + key;
  const root = openBrainDataRoot(directory(), "persistent");
  try {
    const record: SavedLesson = { version: 1, at: new Date().toISOString(), lesson };
    try {
      root.writeAtomicExclusive([file], randomUUID() + ".tmp", Buffer.from(JSON.stringify(record)));
    } catch (error) {
      if (!["already_exists", "conflict", "busy"].includes(String(errorCode(error)))) throw error;
      read(root, file);
      return { lessonId, replayed: true };
    }
    return { lessonId, replayed: false };
  } finally { root.close(); }
}

export function readVerifiedLessons(): ProjectMemoryEntry[] {
  let root: CreatorNativeRoot;
  try { root = openBrainDataRoot(directory(), "existing"); }
  catch (error) { if (errorCode(error) === "not_found") return []; throw error; }
  try {
    const entries: ProjectMemoryEntry[] = [];
    for (const file of root.listDirectory([])) {
      if (!/^[a-f0-9]{64}\.json$/u.test(file)) continue;
      const { at, lesson } = read(root, file);
      const id = "verified-lesson:" + file.slice(0, -5);
      const source = { at, sourceType: "brain-review" as const, sourceLabel: "Verified expert review · " + lesson.evidence,
        sourceId: `chatgpt-review:${lesson.profileId}:${lesson.reviewId}`,
        verifiedReview: { profileId: lesson.profileId, reviewId: lesson.reviewId, evidence: lesson.evidence } };
      entries.push({ ...source, id, kind: "decision", text: lesson.decision, relatedDecisionId: null });
      if (lesson.worked) entries.push({ ...source, id: id + ":worked", kind: "worked", text: lesson.worked, relatedDecisionId: id });
      if (lesson.failed) entries.push({ ...source, id: id + ":failed", kind: "did-not-work", text: lesson.failed, relatedDecisionId: id });
    }
    return entries;
  } finally { root.close(); }
}
