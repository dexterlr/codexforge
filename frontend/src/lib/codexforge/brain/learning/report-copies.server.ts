import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { type CreatorNativeRoot } from "../../creator/creator-native-filesystem.server";
import { openBrainDataRoot } from "./brain-storage.server";
import { JarvisChatPolicyError } from "../../jarvis-chat/jarvis-chat-policy";
import { resolveJarvisCreatorRuntimeIdentity } from "../../jarvis-chat/jarvis-creator-runtime-identity.server";
import { openCodexReport } from "./development-chat.server";
import { outcomeReportId } from "./outcome-identity";
import { readProjectMemoryFeed } from "./project-learning.server";
import { canKeepReport, type ReportCopy, type ReportCopyInfo } from "./report-copy";

function directory() {
  const { testSuffix } = resolveJarvisCreatorRuntimeIdentity();
  return [".codexforge", ...(testSuffix ? ["brain-tests", testSuffix] : ["brain"]), "report-copies"];
}
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const missing = (error: unknown) => error instanceof Error && "code" in error && error.code === "not_found";
const filename = (reportId: string) => digest(reportId) + ".json";

function matchingCopy(copy: ReportCopy, expectedDigest: string) {
  if (digest(copy.message) !== expectedDigest) {
    throw new JarvisChatPolicyError(409, "copy_changed", "A different version of this report is already saved. Reopen the saved copy to review it.");
  }
  return copy;
}

function withExisting<T>(absent: T, work: (root: CreatorNativeRoot) => T): T {
  let root;
  try { root = openBrainDataRoot(directory(), "existing"); }
  catch (error) { if (missing(error)) return absent; throw error; }
  try { return work(root); } finally { root.close(); }
}

function read(root: CreatorNativeRoot, file: string) {
  let bytes: Buffer;
  try { bytes = root.readFile([file], 512 * 1024); }
  catch (error) { if (missing(error)) return null; throw error; }
  const copy: ReportCopy = JSON.parse(bytes.toString("utf8"));
  if (typeof copy?.reportId !== "string" || filename(copy.reportId) !== file ||
      typeof copy.message !== "string" || !copy.message || typeof copy.excerpt !== "string" ||
      typeof copy.copyId !== "string" || !Number.isFinite(Date.parse(copy.savedAt)) || !Number.isFinite(Date.parse(copy.reportAt))) {
    throw new Error("Unreadable saved report.");
  }
  return { copy, bytes };
}

export function readReportCopy(reportId: string) {
  return withExisting(null, root => read(root, filename(reportId))?.copy ?? null);
}

function copyInfo({ reportId, copyId, savedAt, reportAt, excerpt }: ReportCopy): ReportCopyInfo {
  return { reportId, copyId, savedAt, reportAt, excerpt };
}

const queryFillers = new Set("a an and are did do for from in is of on our show the was what which with".split(" "));
function searchWords(text: string) {
  return text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

export function listReportCopies(query = ""): ReportCopyInfo[] {
  const search = query.trim();
  if (/^(?:codex-chat|jarvis):/u.test(search)) {
    const copy = readReportCopy(search);
    return copy ? [copyInfo(copy)] : [];
  }
  const terms = [...new Set(searchWords(search).filter(word => !queryFillers.has(word)))];
  if (search && !terms.length) return [];
  return withExisting<ReportCopyInfo[]>([], root => {
    const copies: ReportCopyInfo[] = [];
    for (const file of root.listDirectory([])) {
      if (!/^[a-f0-9]{64}\.json$/u.test(file)) continue;
      const record = read(root, file);
      if (!record) continue;
      if (terms.length) {
        const words = new Set(searchWords(record.copy.message + "\n" + record.copy.excerpt));
        if (!terms.every(term => words.has(term))) continue;
      }
      copies.push(copyInfo(record.copy));
    }
    return copies.sort((a, b) => b.savedAt.localeCompare(a.savedAt) || a.reportId.localeCompare(b.reportId));
  });
}

/** Resolve the selected clause to the actual message on the server, then freeze exactly the text the operator saw. */
export async function keepReportCopy(entryId: string, expectedDigest: string) {
  const feed = await readProjectMemoryFeed();
  const entry = feed.result.find(item => item.id === entryId) ?? feed.repeats?.find(pair => pair.repeat.id === entryId)?.repeat;
  if (!entry || !canKeepReport(entry)) throw new JarvisChatPolicyError(404, "report_missing", "The selected report is unavailable.");
  const reportId = outcomeReportId(entry);
  const previous = readReportCopy(reportId);
  if (previous) return matchingCopy(previous, expectedDigest);
  let message: string | null;
  if (entry.sourceType === "jarvis") {
    const { getJarvisChatRuntimeService } = await import("../../jarvis-chat/jarvis-chat-runtime.server");
    const conversation = await getJarvisChatRuntimeService().getConversation(entry.sourceId);
    message = conversation.turns.find(turn => reportId === ["jarvis", conversation.conversationId, turn.userMessage.messageId].join(":"))?.userMessage.text ?? null;
  } else {
    message = openCodexReport(feed, entry.id);
  }
  if (!message) throw new JarvisChatPolicyError(404, "report_missing", "The original report is unavailable.");
  if (digest(message) !== expectedDigest) throw new JarvisChatPolicyError(409, "report_changed", "The report changed. Reopen its source before saving a copy.");
  const copy: ReportCopy = { reportId, copyId: randomUUID(), reportAt: entry.at, excerpt: entry.text, savedAt: new Date().toISOString(), message };
  const root = openBrainDataRoot(directory(), "persistent");
  const file = filename(reportId);
  try {
    try { root.writeAtomicExclusive([file], ".copy-" + randomUUID() + ".tmp", Buffer.from(JSON.stringify(copy))); }
    catch (error) {
      const winner = read(root, file);
      if (winner) return matchingCopy(winner.copy, expectedDigest);
      throw error;
    }
    return copy;
  } finally { root.close(); }
}

export function removeReportCopy(reportId: string, copyId: string) {
  const root = openBrainDataRoot(directory(), "persistent");
  try {
    const file = filename(reportId);
    const record = read(root, file);
    if (!record) return;
    if (record.copy.copyId !== copyId) throw new JarvisChatPolicyError(409, "copy_changed", "This report has a newer copy. Reopen it before removing it.");
    try { root.compareDeleteExact([file], record.bytes); }
    catch (error) {
      if (missing(error)) return;
      if (error instanceof Error && "code" in error && error.code === "compare_mismatch") {
        throw new JarvisChatPolicyError(409, "copy_changed", "This copy changed. Reopen it before removing it.");
      }
      throw error;
    }
  } finally { root.close(); }
}
