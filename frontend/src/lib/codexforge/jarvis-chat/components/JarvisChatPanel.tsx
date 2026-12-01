"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { GmailMessageSource } from "../../work-email/work-email-types";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { REVIEW_QUESTION_LIMIT } from "@/lib/codexforge/chatgpt/expert-review";
import { EXPERT_REVIEW_PATH, storeExpertReviewQuestion } from "@/lib/codexforge/chatgpt/review-handoff";
import { WebsiteCreatorPanel } from "@/lib/codexforge/creator/components";
import { SavedNewsBriefReply } from "./SavedNewsBriefReply";
import { JarvisAnswerProvenance } from "./JarvisAnswerProvenance";
import { JarvisBrainRoutingSetting } from "./JarvisBrainRoutingSetting";
import { JarvisMemorySuggestions } from "./JarvisMemorySuggestions";
import { JarvisWorkReminder, remindersForJarvisTurns } from "./JarvisWorkReminder";
import { useProjectMemory } from "../../brain/learning/use-project-memory";
import { JarvisWorkConversation } from "./JarvisWorkConversation";
import { JARVIS_CHAT_MAX_TURNS as MAX_TURNS, normalizeJarvisChatUserMessage } from "../jarvis-chat-policy";
import {
  fetchCreatorProject,
  listCreatorProjectSummaries,
} from "@/lib/codexforge/creator/creator-api-client";
import type { CreatorProjectSummary } from "@/lib/codexforge/creator/creator-types";
import { CREATOR_MODEL_ENVELOPE } from "@/lib/codexforge/creator/creator-policy";
import {
  listJarvisCreatorHandoffs,
  prepareJarvisCreatorHandoff,
  reviewJarvisCreatorHandoff,
  resumeJarvisCreatorHandoff,
} from "@/lib/codexforge/jarvis-creator-handoff/jarvis-creator-handoff-api-client";
import type {
  JarvisCreatorHandoffOperation,
  JarvisCreatorHandoffPrepareInput,
  JarvisCreatorHandoffProjectProjection,
  JarvisCreatorHandoffResumeReview,
  JarvisCreatorHandoffSummary,
} from "@/lib/codexforge/jarvis-creator-handoff/jarvis-creator-handoff-types";
import {
  actOnJarvisChatConversation,
  buildJarvisChatMutationSignature,
  createJarvisChatConversation,
  fetchJarvisChatConversation,
  fetchJarvisChatRuntimeStatus,
  JarvisChatApiError,
  listJarvisChatConversations,
  reconcileJarvisChatRetainedMutations,
} from "../jarvis-chat-api-client";
import { filterJarvisChatConversationSummaries } from "../jarvis-chat-history";
import type {
  JarvisChatActionResult,
  JarvisChatContextMode,
  JarvisChatConversation,
  JarvisChatConversationState,
  JarvisChatConversationSummary,
  JarvisChatRuntimeStatus,
  JarvisChatTurn,
  JarvisChatTurnState,
} from "../jarvis-chat-types";
import { useJarvisBrainRouting } from "./useJarvisBrainRouting";
import styles from "./JarvisChatPanel.module.css";

const MAX_MESSAGE_CHARACTERS = 2_000;
const MAX_TITLE_CHARACTERS = 80;
const DELETE_CONFIRMATION = "DELETE";
const DRAFT_STARTERS = [
  { label: "Plan my week", text: "Help me plan my week. Start by asking what I need to get done." },
  { label: "Draft an update", text: "Help me draft a short project update. Ask me for the details first." },
] as const;

const GLOBAL_BUSY_REASON_ID = "jarvis-chat-global-busy-reason";
const COMPOSER_REASON_ID = "jarvis-chat-composer-disabled-reason";
const SEND_REASON_ID = "jarvis-chat-send-disabled-reason";
const LOCAL_CHOICE_HELP_ID = "jarvis-chat-local-choice-help";
const EXPERT_REVIEW_HELP_ID = "jarvis-chat-expert-review-help";
const EXECUTE_REASON_ID = "jarvis-chat-execute-disabled-reason";
const RECOVERY_REASON_ID = "jarvis-chat-recovery-disabled-reason";
const STOP_REASON_ID = "jarvis-chat-stop-disabled-reason";
const RENAME_REASON_ID = "jarvis-chat-rename-disabled-reason";
const DELETE_REASON_ID = "jarvis-chat-delete-disabled-reason";
const CREATOR_HANDOFF_BUSY_REASON_ID = "jarvis-creator-handoff-busy-reason";

const TERMINAL_STATES = new Set<JarvisChatConversationState>([
  "ready",
  "stopped",
  "rejected",
  "failed",
  "canceled",
]);

const STATE_LABELS: Readonly<Record<JarvisChatConversationState, string>> = {
  binding: "Preparing reply",
  awaiting_approval: "Awaiting approval",
  approved: "Approved",
  executing: "Writing reply",
  stopping: "Stop requested",
  ready: "Reply ready",
  stopped: "Stopped",
  rejected: "Rejected",
  failed: "Failed",
  canceled: "Canceled",
  deleting: "Deleting",
};

const TURN_STATE_LABELS: Readonly<Record<JarvisChatTurnState, string>> = {
  binding: "Queued and binding",
  awaiting_approval: "Awaiting approval",
  approved: "Approved - awaiting execution",
  executing: "Generating",
  stopping: "Stop requested",
  succeeded: "Completed",
  stopped: "Stopped",
  rejected: "Rejected",
  failed: "Failed",
  canceled: "Canceled",
};

type PrimaryAction =
  | "create"
  | "append-turn"
  | "approve-turn"
  | "execute-turn"
  | "cancel-turn"
  | "recover-turn"
  | "rename-conversation"
  | "delete-conversation";

type BusyOperation = Readonly<{
  action: PrimaryAction;
  conversationId: string | null;
  signature: string;
}>;

export type JarvisChatDraftHandoff = Readonly<{
  id: number;
  text: string;
}>;

export type JarvisWorkReplyActivity = Readonly<{
  record: JarvisChatConversation;
  pending: boolean;
  error: string | null;
}>;

type JarvisChatPanelProps = Readonly<{
  draftHandoff?: JarvisChatDraftHandoff | null;
}> & (
  | { workConversationId?: undefined; onNewWorkChat?: never; workReply?: never; onWorkReply?: never; renderWorkTools?: never; getWorkEmailSource?: never }
  | {
      workConversationId: string;
      onNewWorkChat: () => void;
      workReply: JarvisWorkReplyActivity | null;
      onWorkReply: (conversation: JarvisChatConversation) => void;
      getWorkEmailSource?: (text: string) => GmailMessageSource | undefined;
      renderWorkTools?: (composer: {
        draft: string;
        hasDraft: boolean;
        unavailable: boolean;
        onPrepare: (text: string) => void;
      }) => ReactNode;
    }
);

type ResultAction = PrimaryAction | "stop-turn";
type ChatFocus = Readonly<{
  origin: Element | null;
  target: "next-action" | "status" | "rename" | "error";
}>;

type ChatDraft = Readonly<{ text: string; contextMode: JarvisChatContextMode; keepLocal: boolean }>;
const EMPTY_DRAFT: ChatDraft = { text: "", contextMode: "none", keepLocal: false };

type CreatorReviewSource = Readonly<{
  conversationId: string;
  conversationRevision: number;
  turnId: string;
  messageId: string;
  messageDigest: string;
  messageText: string;
}>;

function latestTurn(conversation: JarvisChatConversation | null): JarvisChatTurn | null {
  return conversation?.turns.at(-1) ?? null;
}

function formatTimestamp(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Unknown time";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function readableAction(action: PrimaryAction): string {
  switch (action) {
    case "create":
      return "Creating the chat";
    case "append-turn":
      return "Submitting the message";
    case "approve-turn":
      return "Recording approval";
    case "execute-turn":
      return "Running one local response";
    case "cancel-turn":
      return "Canceling the turn";
    case "recover-turn":
      return "Recovering the interrupted action";
    case "rename-conversation":
      return "Renaming the chat";
    case "delete-conversation":
      return "Deleting the chat";
  }
}

function safeErrorMessage(error: unknown): string {
  if (error instanceof JarvisChatApiError) return error.message;
  return "Jarvis could not complete that local chat action. Refresh local chats to see what was saved.";
}

function sortCreatorCanonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortCreatorCanonicalJson);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right, "en"))
        .map(([key, child]) => [key, sortCreatorCanonicalJson(child)])
    );
  }
  return value;
}

async function hashCreatorCanonicalJsonInBrowser(value: unknown): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error(
      "This browser cannot verify the selected Website Creator run-binding evidence. The revision handoff was not prepared."
    );
  }
  const serialized = JSON.stringify(sortCreatorCanonicalJson(value));
  if (typeof serialized !== "string") {
    throw new Error("The selected Website Creator evidence could not be serialized safely.");
  }
  const digest = await subtle.digest("SHA-256", new TextEncoder().encode(serialized));
  return Array.from(
    new Uint8Array(digest),
    (entry) => entry.toString(16).padStart(2, "0")
  ).join("");
}

function stateExplanation(conversation: JarvisChatConversation): string {
  const turn = latestTurn(conversation);
  switch (conversation.state) {
    case "binding":
      if (turn?.newsBriefId === null) return "Jarvis is collecting the market news brief.";
      return turn?.brainRouting ? "Brain is choosing how to answer." : "Jarvis is preparing the request for your review.";
    case "awaiting_approval":
      return "Review the request, then approve it.";
    case "approved":
      return "Approval is recorded for this request.";
    case "executing":
      return turn?.brainRouting ? "Jarvis is preparing your reply." : "Jarvis is writing one local reply. It appears here when it’s ready.";
    case "stopping":
      return "Stop was requested. The provider request may finish, but its output will not be added to this chat.";
    case "ready":
      return "Your reply is saved in this conversation.";
    case "stopped":
      return "The response was stopped and no late provider output will be added.";
    case "rejected":
      return turn?.safeFailureMessage ?? "The provider output was rejected and was not added to the conversation.";
    case "failed":
      return turn?.safeFailureMessage ?? "The local response attempt failed safely. No automatic retry occurred.";
    case "canceled":
      return "This turn was canceled before provider execution.";
    case "deleting":
      return "Confirmed local deletion is being completed.";
  }
}

function turnExplanation(turn: JarvisChatTurn): string {
  if (turn.newsBriefId === null) return "Jarvis is collecting the market news brief.";
  switch (turn.state) {
    case "binding":
      return "The exact local run is being prepared. Nothing has been approved or executed.";
    case "awaiting_approval":
      return "This exact local run is waiting for manual approval.";
    case "approved":
      return "This exact local run is approved but has not been executed.";
    case "executing":
      return "One bounded local response attempt is running.";
    case "stopping":
      return "Stop was requested; late provider output will not be added.";
    case "succeeded":
      return "The bounded response completed.";
    case "stopped":
      return "This response was stopped without adding late output.";
    case "rejected":
      return turn.safeFailureMessage ?? "Provider output was rejected and not added.";
    case "failed":
      return turn.safeFailureMessage ?? "The local attempt failed safely without automatic retry.";
    case "canceled":
      return "This turn was canceled before provider execution.";
  }
}

function conversationSummaryFromRecord(
  conversation: JarvisChatConversation
): JarvisChatConversationSummary {
  const lastTurn = latestTurn(conversation)!;
  const preview = lastTurn.assistantMessage?.text ?? lastTurn.userMessage.text;
  return {
    conversationId: conversation.conversationId,
    title: conversation.title,
    state: conversation.state,
    revision: conversation.revision,
    turnCount: conversation.turns.length,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    lastMessagePreview: preview.slice(0, 120),
  };
}

function mergeSummary(
  current: readonly JarvisChatConversationSummary[],
  conversation: JarvisChatConversation
): readonly JarvisChatConversationSummary[] {
  const replacement = conversationSummaryFromRecord(conversation);
  return [
    replacement,
    ...current.filter((entry) => entry.conversationId !== conversation.conversationId),
  ].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

function mutationNotice(
  action: ResultAction,
  result: JarvisChatActionResult,
  fallback: string
): string {
  if ("deleted" in result) return fallback;
  if (action === "create" || action === "append-turn") {
    const turn = latestTurn(result.conversation);
    if (turn?.newsBriefId) return "Market news brief saved to this chat.";
    if (turn?.brainRouting && result.conversation.state === "ready") return "Reply saved to this chat.";
    if (turn?.brainRouting && (result.conversation.state === "failed" || result.conversation.state === "rejected")) {
      return turn.safeFailureMessage ?? "Jarvis could not complete this reply.";
    }
    if (turn?.brainRouting && (result.conversation.state === "binding" || result.conversation.state === "executing")) {
      return "Jarvis is preparing your reply.";
    }
  }
  if (action === "execute-turn") {
    switch (result.conversation.state) {
      case "ready":
        return "Reply saved to this chat.";
      case "stopping":
        return "Stop is recorded. The in-flight local request may finish, but its output will not be added.";
      case "stopped":
        return "The local response was stopped. No late provider output was added.";
      case "rejected":
        return "The provider output was rejected and was not added to this conversation.";
      case "failed":
        return result.conversation.turns.at(-1)?.safeFailureMessage ?? "The local reply failed. Automatic retries are off.";
      case "canceled":
        return "The turn was canceled before provider execution.";
      case "binding":
        return "The exact local run is still being bound. Refresh or recover if this state persists.";
      case "awaiting_approval":
        return "The exact local run is awaiting manual approval.";
      case "approved":
        return "The exact local run remains approved and still requires explicit execution.";
      case "executing":
        return "One bounded local response attempt is still running.";
      case "deleting":
        return "Confirmed conversation deletion is still being finalized.";
      default:
        return "The local response lifecycle was not reported as complete.";
    }
  }
  if (action === "stop-turn") {
    return result.conversation.state === "stopped"
      ? "The local response was stopped. No late provider output was added."
      : "Stop requested. An in-flight local request may continue, but its output will not be added.";
  }
  return fallback;
}

export function JarvisChatPanel({ draftHandoff = null, workConversationId, onNewWorkChat, workReply, onWorkReply, renderWorkTools, getWorkEmailSource }: JarvisChatPanelProps = {}) {
  const router = useRouter();
  const routing = useJarvisBrainRouting(workConversationId === undefined);
  const brainPolicy = routing.policy;
  const brainModeReady = routing.sendReady;
  const creatorReviewTitleId = useId();
  const creatorReviewDescriptionId = useId();
  const creatorReviewReasonId = useId();
  const creatorReviewSectionId = useId();
  const creatorRevisionTargetId = useId();
  const creatorRecoverySectionId = useId();
  const creatorRecoveryReasonId = useId();
  const [summaries, setSummaries] = useState<readonly JarvisChatConversationSummary[]>([]);
  const [historyQuery, setHistoryQuery] = useState("");
  const [loadedConversation, setConversation] = useState<JarvisChatConversation | null>(null);
  const currentWorkReply = workReply && workReply.record.conversationId === workConversationId ? workReply : null;
  const conversation = loadedConversation && currentWorkReply && currentWorkReply.record.revision > loadedConversation.revision
    ? currentWorkReply.record : loadedConversation;
  const memory = useProjectMemory();
  const remindersByTurn = useMemo(() => remindersForJarvisTurns(conversation, memory.entries), [conversation, memory.entries]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [runtime, setRuntime] = useState<JarvisChatRuntimeStatus | null>(null);
  const [drafts, setDrafts] = useState<ReadonlyMap<string | null, ChatDraft>>(() => new Map());
  const { text: draft, contextMode, keepLocal } = drafts.get(selectedId) ?? EMPTY_DRAFT;
  const [initialLoading, setInitialLoading] = useState(true);
  const [historyLoadFailed, setHistoryLoadFailed] = useState(false);
  const [loadingConversationId, setLoadingConversationId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [primaryBusy, setPrimaryBusy] = useState<BusyOperation | null>(null);
  const [stopBusy, setStopBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expertReviewUnavailable, setExpertReviewUnavailable] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirmation, setDeleteConfirmation] = useState("");
  const [composerFocusRequest, setComposerFocusRequest] = useState(0);
  const [copyFeedback, setCopyFeedback] = useState<Readonly<{
    messageId: string;
    status: "copied" | "failed";
  }> | null>(null);
  const [creatorReviewSource, setCreatorReviewSource] = useState<CreatorReviewSource | null>(null);
  const [creatorOperation, setCreatorOperation] = useState<JarvisCreatorHandoffOperation>("create");
  const [creatorProjectTitle, setCreatorProjectTitle] = useState("");
  const [creatorDescription, setCreatorDescription] = useState("");
  const [creatorProjectSummaries, setCreatorProjectSummaries] = useState<readonly CreatorProjectSummary[]>([]);
  const [creatorRevisionProjectId, setCreatorRevisionProjectId] = useState("");
  const [creatorAcknowledged, setCreatorAcknowledged] = useState(false);
  const [creatorHandoffBusy, setCreatorHandoffBusy] = useState(false);
  const [creatorHandoffHistoryBusy, setCreatorHandoffHistoryBusy] = useState(false);
  const [creatorHandoffError, setCreatorHandoffError] = useState<string | null>(null);
  const [creatorHandoffNotice, setCreatorHandoffNotice] = useState<string | null>(null);
  const [creatorHandoffs, setCreatorHandoffs] = useState<readonly JarvisCreatorHandoffSummary[]>([]);
  const [activeCreatorProjection, setActiveCreatorProjection] = useState<JarvisCreatorHandoffProjectProjection | null>(null);
  const [activeCreatorProjectId, setActiveCreatorProjectId] = useState<string | null>(null);
  const [creatorRecoveryReview, setCreatorRecoveryReview] = useState<JarvisCreatorHandoffResumeReview | null>(null);
  const [creatorResumeAcknowledged, setCreatorResumeAcknowledged] = useState(false);
  const [creatorRecoveryAction, setCreatorRecoveryAction] = useState<"review" | "resume" | null>(null);

  const selectedIdRef = useRef<string | null>(null);
  const loadSequenceRef = useRef(0);
  const primaryBusyRef = useRef(false);
  const stopBusyRef = useRef(false);
  const refreshingRef = useRef(false);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const historyRef = useRef<HTMLDetailsElement | null>(null);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const turnActionRef = useRef<HTMLButtonElement | null>(null);
  const chatErrorRef = useRef<HTMLDivElement | null>(null);
  const renameButtonRef = useRef<HTMLButtonElement | null>(null);
  const deleteButtonRef = useRef<HTMLButtonElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const deleteInputRef = useRef<HTMLInputElement | null>(null);
  const chatFocusRef = useRef<ChatFocus | null>(null);
  const copyFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lifecycleStatusRef = useRef<HTMLHeadingElement | null>(null);
  const appliedDraftHandoffRef = useRef<number | null>(null);
  const creatorReviewTitleRef = useRef<HTMLInputElement | null>(null);
  const creatorHandoffStatusRef = useRef<HTMLParagraphElement | null>(null);
  const creatorHandoffOpenerRef = useRef<HTMLButtonElement | null>(null);
  const creatorRecoveryHeadingRef = useRef<HTMLHeadingElement | null>(null);

  // The null key is the unfinished New chat composer. Each saved chat uses its own ID.
  const updateDraft = useCallback((chatId: string | null, changes: Partial<ChatDraft>) => {
    setDrafts((current) => {
      const updated = { ...(current.get(chatId) ?? EMPTY_DRAFT), ...changes };
      const isEmpty = updated.text === "" && updated.contextMode === "none" && !updated.keepLocal;
      if (isEmpty && !current.has(chatId)) return current;

      const next = new Map(current);
      if (isEmpty) next.delete(chatId);
      else next.set(chatId, updated);
      return next;
    });
  }, []);

  const setDraft = useCallback((text: string) => {
    updateDraft(selectedId, { text });
    setExpertReviewUnavailable(false);
  }, [selectedId, updateDraft]);

  const selectId = useCallback((id: string | null) => {
    selectedIdRef.current = id;
    setSelectedId(id);
    setExpertReviewUnavailable(false);
    if (workConversationId !== undefined) return;
    const url = new URL(window.location.href);
    if (url.searchParams.has("conversation") && url.searchParams.get("conversation") !== id) {
      if (id === null) url.searchParams.delete("conversation");
      else url.searchParams.set("conversation", id);
      window.history.replaceState(null, "", url);
    }
  }, [workConversationId]);

  const refreshSummaries = useCallback(async () => {
    const sequence = loadSequenceRef.current;
    const activeId = selectedIdRef.current;
    const next = workConversationId === undefined ? await listJarvisChatConversations() : [];
    if (sequence !== loadSequenceRef.current || activeId !== selectedIdRef.current) {
      return { reconciliationCount: 0 };
    }
    if (!activeId) {
      setSummaries(next);
      return { reconciliationCount: 0 };
    }
    const activeSummary = next.find((entry) => entry.conversationId === activeId);
    if (workConversationId === undefined && (!activeSummary || activeSummary.state === "deleting")) {
      loadSequenceRef.current += 1;
      selectId(null);
      setConversation(null);
      setRenameOpen(false);
      setDeleteOpen(false);
      setSummaries(next);
      return { reconciliationCount: 0 };
    }
    const refreshed = await fetchJarvisChatConversation(activeId);
    const reconciliation = await reconcileJarvisChatRetainedMutations(refreshed);
    if (sequence !== loadSequenceRef.current || activeId !== selectedIdRef.current) {
      return { reconciliationCount: 0 };
    }
    setSummaries(mergeSummary(next, refreshed));
    setConversation(refreshed);
    setRenameValue(refreshed.title);
    return { reconciliationCount: reconciliation.retiredCount };
  }, [selectId, workConversationId]);

  const loadConversation = useCallback(async (id: string) => {
    if (primaryBusyRef.current || stopBusyRef.current || refreshingRef.current) return;
    const origin = document.activeElement;
    const sequence = loadSequenceRef.current + 1;
    loadSequenceRef.current = sequence;
    selectId(id);
    setLoadingConversationId(id);
    setConversation(null);
    setError(null);
    setNotice(null);
    setRenameOpen(false);
    setDeleteOpen(false);
    try {
      const next = await fetchJarvisChatConversation(id);
      const reconciliation = await reconcileJarvisChatRetainedMutations(next);
      if (loadSequenceRef.current === sequence && selectedIdRef.current === id) {
        setConversation(next);
        setRenameValue(next.title);
        setSummaries((current) => mergeSummary(current, next));
        chatFocusRef.current = { origin, target: "status" };
        if (reconciliation.retiredCount > 0) {
          setNotice(`Verified and reconciled ${reconciliation.retiredCount} retained local response ${reconciliation.retiredCount === 1 ? "record" : "records"} from exact durable evidence.`);
        }
      }
    } catch (caught) {
      if (loadSequenceRef.current === sequence && selectedIdRef.current === id) {
        setConversation(null);
        setError(safeErrorMessage(caught));
        chatFocusRef.current = { origin, target: "error" };
      }
    } finally {
      if (loadSequenceRef.current === sequence) setLoadingConversationId(null);
    }
  }, [selectId]);

  const initialize = useCallback(async (preserveSelection = false) => {
    const sequence = loadSequenceRef.current + 1;
    const linkedId = workConversationId ?? (preserveSelection
      ? selectedIdRef.current
      : new URLSearchParams(window.location.search).get("conversation"));
    loadSequenceRef.current = sequence;
    if (linkedId !== null) selectId(linkedId);
    setInitialLoading(true);
    setHistoryLoadFailed(false);
    setConversation(null);
    setError(null);
    try {
      const [historyResult, runtimeResult] = await Promise.allSettled([
        workConversationId === undefined ? listJarvisChatConversations() : [],
        fetchJarvisChatRuntimeStatus(),
      ]);
      if (loadSequenceRef.current !== sequence) return;
      if (runtimeResult.status === "fulfilled") setRuntime(runtimeResult.value);
      else {
        setRuntime(null);
        setError(safeErrorMessage(runtimeResult.reason));
      }
      if (historyResult.status === "rejected") {
        setHistoryLoadFailed(true);
        throw historyResult.reason;
      }
      const nextSummaries = historyResult.value;
      setSummaries(nextSummaries);
      const conversationId = workConversationId ?? (preserveSelection && linkedId === null
        ? undefined
        : nextSummaries.find((entry) =>
          entry.state !== "deleting" && (linkedId === null || entry.conversationId === linkedId)
        )?.conversationId);
      if (linkedId !== null && !conversationId) {
        setError("This conversation is unavailable. Choose another conversation from local history or start a new chat.");
        return;
      }
      if (conversationId) {
        selectId(conversationId);
        setLoadingConversationId(conversationId);
        const nextConversation = await fetchJarvisChatConversation(conversationId);
        if (loadSequenceRef.current !== sequence) return;
        if (nextConversation.state === "deleting") {
          setError("This conversation is being deleted. Choose another conversation from local history or start a new chat.");
          return;
        }
        const reconciliation = await reconcileJarvisChatRetainedMutations(nextConversation);
        if (loadSequenceRef.current === sequence && selectedIdRef.current === conversationId) {
          setSummaries(mergeSummary(nextSummaries, nextConversation));
          setConversation(nextConversation);
          setRenameValue(nextConversation.title);
          if (reconciliation.retiredCount > 0) {
            setNotice(`Verified and reconciled ${reconciliation.retiredCount} retained local response ${reconciliation.retiredCount === 1 ? "record" : "records"} from exact durable evidence.`);
          }
        }
      } else {
        selectId(null);
        setConversation(null);
      }
    } catch (caught) {
      if (loadSequenceRef.current === sequence) setError(safeErrorMessage(caught));
    } finally {
      if (loadSequenceRef.current === sequence) {
        setLoadingConversationId(null);
        setInitialLoading(false);
      }
    }
  }, [selectId, workConversationId]);

  useEffect(() => {
    void initialize();
  }, [initialize]);

  useEffect(() => {
    if (historyRef.current && window.matchMedia("(min-width: 821px)").matches) {
      historyRef.current.open = true;
    }
  }, []);

  useEffect(() => {
    if (primaryBusy || stopBusy || loadingConversationId || refreshing || !chatFocusRef.current) return;
    const { origin, target } = chatFocusRef.current;
    chatFocusRef.current = null;
    if (document.activeElement !== origin && document.activeElement !== document.body) return;

    const nextAction = turnActionRef.current;
    const composer = composerRef.current;
    const status = lifecycleStatusRef.current;
    if (target === "next-action" && nextAction && !nextAction.disabled) nextAction.focus();
    else if (target === "next-action" && composer && !composer.disabled) composer.focus();
    else if (target === "rename" && renameButtonRef.current) renameButtonRef.current.focus();
    else if (target === "error" && chatErrorRef.current) chatErrorRef.current.focus();
    else status?.focus();
  }, [loadingConversationId, primaryBusy, refreshing, stopBusy]);

  useEffect(() => {
    if (renameOpen) renameInputRef.current?.focus();
    if (deleteOpen) deleteInputRef.current?.focus();
  }, [renameOpen, deleteOpen]);

  useEffect(() => {
    if (composerFocusRequest === 0) return;
    const frame = globalThis.requestAnimationFrame(() => composerRef.current?.focus());
    return () => globalThis.cancelAnimationFrame(frame);
  }, [composerFocusRequest]);

  useEffect(() => () => {
    if (copyFeedbackTimerRef.current) clearTimeout(copyFeedbackTimerRef.current);
  }, []);

  useEffect(() => {
    if (!draftHandoff || appliedDraftHandoffRef.current === draftHandoff.id) return;
    appliedDraftHandoffRef.current = draftHandoff.id;
    if (
      draftHandoff.text.length === 0 ||
      draftHandoff.text.length > MAX_MESSAGE_CHARACTERS
    ) {
      setError("The advanced-tool prompt was empty or exceeded the 2,000-character composer limit, so it was not loaded.");
      return;
    }
    if (draft.length > 0 && draft !== draftHandoff.text) {
      setError("The composer already contains an unsent draft. Clear it before loading the advanced-tool prompt; your existing text was preserved.");
      globalThis.requestAnimationFrame(() => composerRef.current?.focus());
      return;
    }
    setDraft(draftHandoff.text);
    setError(null);
    setNotice("A visible advanced-tool prompt was loaded into the composer. Review it before sending; nothing was sent automatically.");
    globalThis.requestAnimationFrame(() => composerRef.current?.focus());
  }, [draft, draftHandoff, setDraft]);

  useEffect(() => {
    if (workConversationId !== undefined) return;
    const conversationId = conversation?.conversationId ?? null;
    setCreatorReviewSource(null);
    setCreatorHandoffError(null);
    setCreatorHandoffNotice(null);
    setActiveCreatorProjection(null);
    setCreatorRecoveryReview(null);
    setCreatorResumeAcknowledged(false);
    setCreatorRecoveryAction(null);
    setCreatorProjectSummaries([]);
    setCreatorRevisionProjectId("");
    if (!conversationId) {
      setCreatorHandoffs([]);
      setActiveCreatorProjectId(null);
      setCreatorHandoffHistoryBusy(false);
      return;
    }
    let active = true;
    setCreatorHandoffHistoryBusy(true);
    listJarvisCreatorHandoffs(conversationId)
      .then((next) => {
        if (!active) return;
        setCreatorHandoffs(next);
        const latestPrepared = next.find(
          (handoff) => handoff.status === "prepared" && handoff.resultingProjectStatus !== null
        );
        setActiveCreatorProjectId((current) =>
          current && next.some(
            (handoff) => handoff.projectId === current && handoff.status === "prepared"
          )
            ? current
            : latestPrepared?.projectId ?? null
        );
      })
      .catch((caught: unknown) => {
        if (!active) return;
        setCreatorHandoffs([]);
        setActiveCreatorProjectId(null);
        setCreatorHandoffError(
          caught instanceof Error
            ? caught.message
            : "Creator handoff history could not be restored. The selected chat remains unchanged."
        );
      })
      .finally(() => {
        if (active) setCreatorHandoffHistoryBusy(false);
      });
    return () => {
      active = false;
    };
  }, [conversation?.conversationId, workConversationId]);

  useEffect(() => {
    if (!creatorReviewSource || creatorOperation !== "revise") return;
    let active = true;
    listCreatorProjectSummaries(256)
      .then((next) => {
        if (active) setCreatorProjectSummaries(next);
      })
      .catch((caught: unknown) => {
        if (active) {
          setCreatorProjectSummaries([]);
          setCreatorHandoffError(
            caught instanceof Error
              ? caught.message
              : "Eligible Website Creator projects could not be loaded. No revision target was selected."
          );
        }
      });
    return () => {
      active = false;
    };
  }, [creatorOperation, creatorReviewSource]);

  const refreshWorkspace = useCallback(async (focusOnCompletion = false) => {
    if (primaryBusyRef.current || stopBusyRef.current || refreshingRef.current || initialLoading) return;
    const origin = document.activeElement;
    refreshingRef.current = true;
    setRefreshing(true);
    setError(null);
    setNotice(null);
    try {
      const [historyResult, runtimeResult] = await Promise.allSettled([
        refreshSummaries(),
        fetchJarvisChatRuntimeStatus(),
      ]);
      setRuntime(runtimeResult.status === "fulfilled" ? runtimeResult.value : null);
      if (historyResult.status === "rejected") throw historyResult.reason;
      setHistoryLoadFailed(false);
      if (runtimeResult.status === "rejected") throw runtimeResult.reason;
      const result = historyResult.value;
      setNotice(result.reconciliationCount > 0
        ? `Local history refreshed and ${result.reconciliationCount} retained response ${result.reconciliationCount === 1 ? "record was" : "records were"} reconciled from exact durable evidence.`
        : "Local chats refreshed.");
      if (focusOnCompletion) chatFocusRef.current = { origin, target: "next-action" };
    } catch (caught) {
      setError(safeErrorMessage(caught));
      if (focusOnCompletion) chatFocusRef.current = { origin, target: "error" };
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  }, [initialLoading, refreshSummaries]);

  const applyMutationResult = useCallback(
    async (
      result: JarvisChatActionResult,
      action: ResultAction,
      successMessage: string,
      options: Readonly<{ forceSelect?: boolean }> = {}
    ) => {
      const evidenceMessage = "deleted" in result
        ? ` Deletion audit ${result.deletionAuditId}; tombstone digest ${result.tombstoneDigest.slice(0, 12)}...; completed ${formatTimestamp(result.deletedAt)}. Any separately retained bounded Private Alpha run/audit and committed Website Creator handoff/project evidence remains unchanged.`
        : "";
      if ("deleted" in result) {
        updateDraft(result.conversationId, EMPTY_DRAFT);
        setSummaries((current) =>
          current.filter((entry) => entry.conversationId !== result.conversationId)
        );
        if (selectedIdRef.current === result.conversationId) {
          selectId(null);
          setConversation(null);
        }
      } else {
        const next = result.conversation;
        setSummaries((current) => mergeSummary(current, next));
        if (options.forceSelect) selectId(next.conversationId);
        if (options.forceSelect || selectedIdRef.current === next.conversationId) {
          setConversation((current) =>
            current?.conversationId === next.conversationId && current.revision > next.revision
              ? current
              : next
          );
          setRenameValue(next.title);
        }
      }
      const exactSuccessMessage = mutationNotice(action, result, successMessage);
      const completionNotice = result.replayed
        ? `${exactSuccessMessage} The exact request was safely replayed.${evidenceMessage}`
        : `${exactSuccessMessage}${evidenceMessage}`;
      setNotice(completionNotice);
      try {
        await refreshSummaries();
      } catch {
        setNotice(`${completionNotice} Conversation history will refresh on the next load.`);
      }
    },
    [refreshSummaries, selectId, updateDraft]
  );

  const performPrimary = useCallback(
    async (
      operation: BusyOperation,
      request: () => Promise<JarvisChatActionResult>,
      successMessage: string,
      options: Readonly<{ forceSelect?: boolean }> = {}
    ) => {
      if (primaryBusyRef.current || stopBusyRef.current || refreshingRef.current) return false;
      const origin = document.activeElement;
      const resultFocus: ChatFocus = {
        origin,
        target: operation.action === "rename-conversation" ? "rename" : "next-action",
      };
      primaryBusyRef.current = true;
      setPrimaryBusy(operation);
      setError(null);
      setNotice(null);
      try {
        const result = await request();
        await applyMutationResult(result, operation.action, successMessage, options);
        if (workConversationId === undefined) chatFocusRef.current ??= resultFocus;
        return result;
      } catch (caught) {
        if (operation.conversationId && selectedIdRef.current === operation.conversationId) {
          try {
            const refreshed = await fetchJarvisChatConversation(operation.conversationId);
            const reconciliation = await reconcileJarvisChatRetainedMutations(refreshed);
            if (selectedIdRef.current !== operation.conversationId) return false;
            setConversation(refreshed);
            setSummaries((current) => mergeSummary(current, refreshed));
            if (reconciliation.retiredSignatures.includes(operation.signature)) {
              setError(null);
              setNotice(`${mutationNotice(operation.action, { conversation: refreshed, replayed: true, responseStatus: 200 }, successMessage)} The original response was recovered from exact durable local evidence.`);
              if (workConversationId === undefined) chatFocusRef.current ??= resultFocus;
              return { conversation: refreshed, replayed: true, responseStatus: 200 } as const;
            }
          } catch {
            // Preserve the bounded API error; Refresh remains available.
          }
        }
        setError(safeErrorMessage(caught));
        if (workConversationId === undefined) chatFocusRef.current = { origin, target: "error" };
        return false;
      } finally {
        primaryBusyRef.current = false;
        setPrimaryBusy(null);
      }
    },
    [applyMutationResult, workConversationId]
  );

  const recoverDeletingSummary = useCallback(
    (summary: JarvisChatConversationSummary) => {
      if (summary.state !== "deleting") return;
      const input = {
        action: "recover-turn",
        expectedRevision: summary.revision,
      } as const;
      void performPrimary(
        {
          action: "recover-turn",
          conversationId: summary.conversationId,
          signature: buildJarvisChatMutationSignature(summary.conversationId, input),
        },
        () => actOnJarvisChatConversation(summary.conversationId, input),
        "Interrupted confirmed deletion completed from its exact durable intent."
      );
    },
    [performPrimary]
  );

  const activeExecutionId = primaryBusy?.action === "execute-turn" ? primaryBusy.conversationId :
    workConversationId !== undefined && (currentWorkReply?.pending || conversation?.state === "executing" || conversation?.state === "stopping")
      ? workConversationId : null;

  useEffect(() => {
    if (!activeExecutionId) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      try {
        const next = await fetchJarvisChatConversation(activeExecutionId);
        if (disposed) return;
        setSummaries((current) => mergeSummary(current, next));
        if (selectedIdRef.current === next.conversationId) {
          setConversation((current) =>
            current?.conversationId === next.conversationId && current.revision > next.revision
              ? current
              : next
          );
        }
      } catch {
        // The original execution request owns user-visible error handling.
      }
      if (!disposed) timer = setTimeout(poll, 650);
    };
    timer = setTimeout(poll, 350);
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
    };
  }, [activeExecutionId]);

  const currentTurn = latestTurn(conversation);
  const currentTurnId = currentTurn?.turnId;
  const latestResponseId = currentTurn?.assistantMessage?.messageId;
  useEffect(() => {
    const transcript = transcriptRef.current;
    if (transcript) transcript.scrollTop = transcript.scrollHeight;
  }, [currentTurnId, latestResponseId]);

  const globalBusy = primaryBusy !== null || stopBusy || Boolean(workReply?.pending);
  const synchronizing = loadingConversationId !== null || refreshing;
  const mutationLocked = initialLoading || globalBusy || synchronizing || creatorHandoffBusy;
  const creatorReviewControlsLockReasonId = creatorHandoffBusy
    ? CREATOR_HANDOFF_BUSY_REASON_ID
    : mutationLocked
      ? GLOBAL_BUSY_REASON_ID
      : null;
  const lockedActivity = primaryBusy
    ? readableAction(primaryBusy.action).toLowerCase()
    : creatorHandoffBusy
      ? "the exact Website Creator handoff finishes"
    : stopBusy
      ? "the stop request finishes"
      : synchronizing
        ? "the selected local conversation is synchronized"
        : "local conversation history loads";
  const appendable = conversation === null || (
    TERMINAL_STATES.has(conversation.state) &&
    conversation.pendingOperation === null &&
    conversation.turns.length < MAX_TURNS
  );
  let composerBlockedReason: string | null = null;
  if (initialLoading || synchronizing) composerBlockedReason = "You can write a message once the chat finishes loading.";
  else if (primaryBusy?.action === "execute-turn" || conversation?.state === "executing") composerBlockedReason = "You can write another message after the local response finishes running.";
  else if (globalBusy) composerBlockedReason = "You can write a message after the current action finishes.";
  else if (creatorHandoffBusy) composerBlockedReason = "You can write a message after the Website Creator handoff finishes.";
  else if (selectedId !== null && conversation === null) composerBlockedReason = "Refresh the selected chat or start a new one to write a message.";
  else if (conversation && conversation.turns.length >= MAX_TURNS) composerBlockedReason = `This chat has reached ${MAX_TURNS} turns. Start a new chat to continue.`;
  else if (conversation?.pendingOperation) composerBlockedReason = "Recover the interrupted action before sending another message.";
  else if (!appendable) composerBlockedReason = "Finish or cancel the current turn before sending another message.";
  const draftIsEmpty = draft.trim().length === 0;
  const sendWithBrain = keepLocal || brainModeReady;
  const showLocalChoice = keepLocal || Boolean(brainPolicy?.available && brainPolicy.enabled);
  const sendDisabled = composerBlockedReason !== null || draftIsEmpty || routing.saving;
  const sendReason = routing.saving ? "Wait for the ChatGPT setting to finish saving."
    : sendWithBrain ? "Write a message before sending." : "Write a message to send it for review.";
  const expertReviewTooLong = draft.length > REVIEW_QUESTION_LIMIT;
  const expertReviewDisabled = sendDisabled || expertReviewTooLong;
  const exactRunBinding = currentTurn?.runBinding ?? null;
  const runtimeLoading = initialLoading || refreshing;
  const runtimeUnavailableLabel = runtimeLoading ? "Loading…" : "Unavailable";
  const newTurnModel = runtime?.runtimeModel ?? runtimeUnavailableLabel;
  const executionReason = runtime === null
    ? "Execution is unavailable until the local runtime boundary has loaded."
    : runtime.killSwitchEngaged
      ? "Execution is unavailable because the local safety kill switch is engaged."
      : !runtime.executionPermittedByPolicy
        ? "Execution is unavailable under the current local execution policy."
        : mutationLocked
          ? `Execution is unavailable while ${lockedActivity}.`
          : null;
  const eligibleRevisionProjects = creatorProjectSummaries.filter(
    (item) =>
      item.status === "ready" &&
      item.latestArtifactRevision !== null &&
      item.latestManifestDigest !== null &&
      item.latestAggregateDigest !== null &&
      item.latestValidationDigest !== null &&
      item.explicitRevisionCount < 2
  );
  const selectedRevisionProject = creatorRevisionProjectId
    ? eligibleRevisionProjects.find((item) => item.projectId === creatorRevisionProjectId) ?? null
    : null;
  const creatorSourceStillExact = Boolean(
    creatorReviewSource &&
    conversation &&
    creatorReviewSource.conversationId === conversation.conversationId &&
    creatorReviewSource.conversationRevision === conversation.revision &&
    conversation.turns.some(
      (turn) =>
        turn.turnId === creatorReviewSource.turnId &&
        turn.userMessage.messageId === creatorReviewSource.messageId &&
        turn.userMessage.textDigest === creatorReviewSource.messageDigest &&
        turn.userMessage.text === creatorReviewSource.messageText
    )
  );
  const creatorReviewDisabledReason = creatorHandoffBusy
    ? "The reviewed creator handoff is frozen while the exact server request finishes."
    : mutationLocked
      ? `Creator handoff is unavailable while ${lockedActivity}.`
      : !creatorSourceStillExact
        ? "The source chat changed after this review opened. Close it and select the exact user message again."
        : creatorOperation === "revise" && !selectedRevisionProject
          ? "Choose one eligible Website Creator project and review its exact current validated artifact revision."
          : !creatorProjectTitle.trim()
            ? "Enter a project title before preparing the creator plan."
            : creatorProjectTitle.trim().length > MAX_TITLE_CHARACTERS
              ? `Project titles are limited to ${MAX_TITLE_CHARACTERS} characters.`
              : !creatorDescription.trim()
                ? "Enter a visible creator brief before preparing the plan."
                : creatorDescription.trim().length > MAX_MESSAGE_CHARACTERS
                  ? `Creator briefs are limited to ${MAX_MESSAGE_CHARACTERS} characters.`
                  : !creatorAcknowledged
                    ? "Confirm that you reviewed this exact visible brief and understand that approval and execution remain separate."
                    : null;
  const creatorRecoveryDisabledReason = creatorHandoffBusy
    ? creatorRecoveryAction === "review"
      ? "The exact persisted Website Creator request is being revealed for review."
      : "The exact acknowledged Website Creator handoff is being resumed."
    : !creatorRecoveryReview
      ? "Review the exact persisted Website Creator request before resuming it."
      : !creatorRecoveryReview.resumable
        ? creatorRecoveryReview.status === "prepared"
          ? "This handoff is already prepared; open its Creator controls instead."
          : "This handoff failed safely and cannot be resumed."
        : !creatorResumeAcknowledged
          ? "Confirm that you reviewed the exact persisted request before resuming its plan preparation."
          : null;

  const openCreatorReview = (
    turn: JarvisChatTurn,
    opener: HTMLButtonElement
  ) => {
    if (!conversation || mutationLocked || creatorHandoffBusy) return;
    creatorHandoffOpenerRef.current = opener;
    setCreatorReviewSource({
      conversationId: conversation.conversationId,
      conversationRevision: conversation.revision,
      turnId: turn.turnId,
      messageId: turn.userMessage.messageId,
      messageDigest: turn.userMessage.textDigest,
      messageText: turn.userMessage.text,
    });
    setCreatorOperation("create");
    setCreatorProjectTitle(conversation.title.slice(0, MAX_TITLE_CHARACTERS));
    setCreatorDescription(turn.userMessage.text);
    setCreatorRevisionProjectId("");
    setCreatorAcknowledged(false);
    setCreatorHandoffError(null);
    setCreatorHandoffNotice(null);
    globalThis.requestAnimationFrame(() => creatorReviewTitleRef.current?.focus());
  };

  const closeCreatorReview = () => {
    if (creatorHandoffBusy) return;
    setCreatorReviewSource(null);
    setCreatorRevisionProjectId("");
    setCreatorAcknowledged(false);
    globalThis.requestAnimationFrame(() => creatorHandoffOpenerRef.current?.focus());
  };

  const changeCreatorOperation = (operation: JarvisCreatorHandoffOperation) => {
    if (creatorHandoffBusy) return;
    setCreatorOperation(operation);
    setCreatorRevisionProjectId("");
    setCreatorAcknowledged(false);
    if (operation === "create") {
      setCreatorProjectTitle(conversation?.title.slice(0, MAX_TITLE_CHARACTERS) ?? "");
    } else {
      setCreatorProjectTitle("");
    }
  };

  const selectRevisionProject = (projectId: string) => {
    setCreatorRevisionProjectId(projectId);
    const selected = eligibleRevisionProjects.find((item) => item.projectId === projectId);
    setCreatorProjectTitle(selected?.projectTitle ?? "");
    setCreatorAcknowledged(false);
  };

  const submitCreatorHandoff = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const source = creatorReviewSource;
    const activeConversation = conversation;
    const target = selectedRevisionProject;
    if (
      !source ||
      !activeConversation ||
      creatorReviewDisabledReason !== null ||
      creatorHandoffBusy
    ) return;
    const projectTitle = creatorProjectTitle.trim();
    const description = creatorDescription.trim();
    setCreatorHandoffBusy(true);
    setCreatorHandoffError(null);
    setCreatorHandoffNotice(null);
    try {
      const common = {
        conversationId: source.conversationId,
        expectedConversationRevision: source.conversationRevision,
        sourceTurnId: source.turnId,
        sourceMessageId: source.messageId,
        sourceMessageDigest: source.messageDigest,
        creatorKind: "website-browser-app" as const,
        projectTitle,
        description,
        acknowledgement: true as const,
      };
      let input: JarvisCreatorHandoffPrepareInput;
      if (creatorOperation === "create") {
        input = { ...common, operation: "create" };
      } else {
        if (!target) {
          throw new Error("Choose the exact validated Website Creator project again.");
        }
        const exactProject = await fetchCreatorProject(target.projectId);
        const exactManifest = exactProject.exportManifest;
        const exactMaterialization = exactProject.materializations.find(
          (item) => item.artifactRevision === target.latestArtifactRevision
        );
        const exactRunBindingsDigest = await hashCreatorCanonicalJsonInBrowser(
          exactProject.runBindings
        );
        if (
          exactProject.identity.projectId !== target.projectId ||
          exactProject.identity.projectTitle !== projectTitle ||
          exactProject.identity.creatorKind !== "website-browser-app" ||
          exactProject.status !== "ready" ||
          exactProject.stateRevision !== target.stateRevision ||
          exactProject.validation?.valid !== true ||
          !exactManifest ||
          exactManifest.artifactRevision !== target.latestArtifactRevision ||
          exactManifest.manifestDigest !== target.latestManifestDigest ||
          exactManifest.aggregateDigest !== target.latestAggregateDigest ||
          exactManifest.validationDigest !== target.latestValidationDigest ||
          !exactMaterialization ||
          exactMaterialization.aggregateDigest !== target.latestAggregateDigest ||
          exactMaterialization.validationDigest !== target.latestValidationDigest ||
          exactRunBindingsDigest !== target.sourceRunBindingsDigest ||
          exactProject.runBindings.length !== target.sourceRunBindingCount ||
          exactProject.revisionRequests.length !== target.explicitRevisionCount ||
          exactProject.revisionRequests.length >= 2
        ) {
          throw new Error(
            "The selected Website Creator project changed after review. No revision handoff was prepared; choose its exact current validated artifact again."
          );
        }
        input = {
          ...common,
          operation: "revise",
          sourceProjectId: exactProject.identity.projectId,
          sourceProjectStatus: "ready",
          sourceProjectStateRevision: exactProject.stateRevision,
          sourceArtifactRevision: exactManifest.artifactRevision,
          sourceManifestDigest: exactManifest.manifestDigest,
          sourceAggregateDigest: exactMaterialization.aggregateDigest,
          sourceValidationDigest: exactMaterialization.validationDigest,
          sourceRunBindingsDigest: exactRunBindingsDigest,
          sourceRunBindingCount: exactProject.runBindings.length,
          sourceExplicitRevisionCount: exactProject.revisionRequests.length,
        };
      }
      const result = await prepareJarvisCreatorHandoff(input);
      setActiveCreatorProjection(result.project);
      setActiveCreatorProjectId(result.project.projectId);
      setCreatorReviewSource(null);
      setCreatorAcknowledged(false);
      setCreatorHandoffNotice(
        result.replayed
          ? "The exact reviewed Website Creator handoff was safely replayed. No project, approval, or provider run was duplicated."
          : creatorOperation === "create"
            ? "The exact reviewed brief prepared a server-owned creator plan. No provider run exists; review and approve the plan separately below."
            : "The exact reviewed brief prepared a revision plan for the selected validated artifact. No provider run exists; review and approve the revision plan separately below."
      );
      try {
        setCreatorHandoffs(await listJarvisCreatorHandoffs(source.conversationId));
      } catch (caught) {
        setCreatorHandoffError(
          caught instanceof Error
            ? `The Creator plan was prepared, but its conversation history could not be refreshed: ${caught.message}`
            : "The Creator plan was prepared, but its conversation history could not be refreshed."
        );
      }
      globalThis.requestAnimationFrame(() => creatorHandoffStatusRef.current?.focus());
    } catch (caught) {
      setCreatorHandoffError(
        caught instanceof Error
          ? caught.message
          : "The Website Creator handoff failed safely. No approval or execution occurred."
      );
    } finally {
      setCreatorHandoffBusy(false);
    }
  };

  const reviewPreparingCreatorHandoff = async (
    handoff: JarvisCreatorHandoffSummary
  ) => {
    const conversationId = conversation?.conversationId;
    if (
      !conversationId ||
      handoff.conversationId !== conversationId ||
      handoff.status !== "preparing" ||
      mutationLocked
    ) return;
    setCreatorHandoffBusy(true);
    setCreatorRecoveryAction("review");
    setCreatorRecoveryReview(null);
    setCreatorResumeAcknowledged(false);
    setCreatorHandoffError(null);
    setCreatorHandoffNotice(null);
    try {
      const review = await reviewJarvisCreatorHandoff({
        conversationId,
        handoffId: handoff.handoffId,
        expectedHandoffRecordDigest: handoff.recordDigest,
      });
      setActiveCreatorProjection(null);
      setActiveCreatorProjectId(null);
      setCreatorRecoveryReview(review);
      setCreatorHandoffNotice(
        review.resumable
          ? "The exact persisted request is visible below. Review it and separately acknowledge Resume; no project, provider run, approval, or execution occurred."
          : review.status === "prepared"
            ? "This handoff completed before review. Refresh its history and open the prepared Creator controls."
            : "This handoff failed safely and cannot be resumed. No approval or execution occurred."
      );
      if (!review.resumable) {
        try {
          setCreatorHandoffs(await listJarvisCreatorHandoffs(conversationId));
        } catch (caught) {
          setCreatorHandoffError(
            caught instanceof Error
              ? `The exact request was reviewed, but its history could not be refreshed: ${caught.message}`
              : "The exact request was reviewed, but its history could not be refreshed."
          );
        }
      }
      globalThis.requestAnimationFrame(() => creatorRecoveryHeadingRef.current?.focus());
    } catch (caught) {
      setCreatorHandoffError(
        caught instanceof Error
          ? caught.message
          : "The exact persisted Website Creator request could not be reviewed safely."
      );
    } finally {
      setCreatorRecoveryAction(null);
      setCreatorHandoffBusy(false);
    }
  };

  const resumePreparingCreatorHandoff = async () => {
    const conversationId = conversation?.conversationId;
    const review = creatorRecoveryReview;
    if (
      !conversationId ||
      !review ||
      !review.resumable ||
      !creatorResumeAcknowledged ||
      creatorHandoffBusy
    ) return;
    setCreatorHandoffBusy(true);
    setCreatorRecoveryAction("resume");
    setCreatorHandoffError(null);
    setCreatorHandoffNotice(null);
    try {
      const result = await resumeJarvisCreatorHandoff({
        conversationId,
        handoffId: review.handoffId,
        expectedHandoffRecordDigest: review.recordDigest,
        reviewedRequestDigest: review.reviewedRequest.handoffRequestDigest,
      });
      setActiveCreatorProjection(result.project);
      setActiveCreatorProjectId(result.project.projectId);
      setCreatorRecoveryReview(null);
      setCreatorResumeAcknowledged(false);
      setCreatorHandoffNotice(
        result.replayed
          ? "The exact acknowledged Website Creator resume was safely replayed. No project, approval, or provider run was duplicated."
          : "The exact acknowledged handoff resumed and prepared its Creator plan. Review and approval remain separate; no provider ran."
      );
      try {
        setCreatorHandoffs(await listJarvisCreatorHandoffs(conversationId));
      } catch (caught) {
        setCreatorHandoffError(
          caught instanceof Error
            ? `The Creator plan was prepared, but its history could not be refreshed: ${caught.message}`
            : "The Creator plan was prepared, but its history could not be refreshed."
        );
      }
      globalThis.requestAnimationFrame(() => creatorHandoffStatusRef.current?.focus());
    } catch (caught) {
      setCreatorHandoffError(
        caught instanceof Error
          ? caught.message
          : "The Website Creator resume was not confirmed. The exact reviewed evidence remains available for a safe explicit retry."
      );
    } finally {
      setCreatorRecoveryAction(null);
      setCreatorHandoffBusy(false);
    }
  };

  const startNewChat = () => {
    if (primaryBusyRef.current || stopBusyRef.current || refreshingRef.current || initialLoading) return;
    loadSequenceRef.current += 1;
    selectId(null);
    setConversation(null);
    setLoadingConversationId(null);
    setError(null);
    setNotice(null);
    setRenameOpen(false);
    setDeleteOpen(false);
    setCopyFeedback(null);
    setComposerFocusRequest((current) => current + 1);
  };

  const copyAssistantResponse = async (messageId: string, text: string) => {
    try {
      if (!globalThis.navigator?.clipboard) throw new Error("Clipboard access is unavailable.");
      await globalThis.navigator.clipboard.writeText(text);
      setCopyFeedback({ messageId, status: "copied" });
    } catch {
      setCopyFeedback({ messageId, status: "failed" });
    }
    if (copyFeedbackTimerRef.current) clearTimeout(copyFeedbackTimerRef.current);
    copyFeedbackTimerRef.current = setTimeout(() => setCopyFeedback(null), 3_000);
  };

  const continueWithConversationContext = () => {
    if (composerBlockedReason !== null) return;
    updateDraft(selectedId, { contextMode: "conversation" });
    setComposerFocusRequest((current) => current + 1);
  };

  const submitMessage = async (selectedContext: JarvisChatContextMode = contextMode) => {
    const message = draft.trim();
    if (sendDisabled || !message) return;
    const brainRequest = keepLocal
      ? { brainMode: "local-only" as const }
      : brainModeReady ? { brainMode: "on" as const } : {};
    let completed: JarvisChatActionResult | false;
    if (!conversation) {
      const input = { message, ...brainRequest };
      completed = await performPrimary(
        {
          action: "create",
          conversationId: null,
          signature: buildJarvisChatMutationSignature(null, input),
        },
        () => createJarvisChatConversation(input),
        "Message ready for review.",
        { forceSelect: true }
      );
    } else {
      const expectedRevision = conversation.revision;
      const conversationId = conversation.conversationId;
      const gmailSource = getWorkEmailSource?.(message);
      const input = {
        action: "append-turn",
        expectedRevision,
        message,
        contextMode: selectedContext,
        ...brainRequest,
        ...(gmailSource && { gmailSource }),
      } as const;
      completed = await performPrimary(
        {
          action: "append-turn",
          conversationId,
          signature: buildJarvisChatMutationSignature(conversationId, input),
        },
        () => actOnJarvisChatConversation(conversationId, input),
        selectedContext === "conversation"
          ? "Message ready for review with conversation context."
          : "Message ready for review."
      );
      if (completed && "conversation" in completed && onWorkReply) {
        const next = completed.conversation;
        const turn = next.turns.at(-1);
        const ordinal = conversation.turns.length + 1;
        if (next.conversationId !== conversationId || next.revision <= expectedRevision ||
            next.turns.length !== ordinal || next.turns.at(-2)?.turnId !== conversation.currentTurnId ||
            !turn || turn.turnId !== next.currentTurnId || turn.ordinal !== ordinal ||
            turn.contextMode !== selectedContext || turn.userMessage.text !== normalizeJarvisChatUserMessage(message)) {
          setError("This conversation changed while your message was being saved. Refresh to see the latest turn.");
        } else if (next.state === "awaiting_approval" || next.state === "approved") {
          onWorkReply(next);
        }
      }
    }
    if (completed) updateDraft(selectedId, EMPTY_DRAFT);
    if (brainModeReady) routing.reload();
  };

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (!sendDisabled) void submitMessage();
  };

  const openExpertReview = () => {
    if (expertReviewDisabled) return;
    if (!storeExpertReviewQuestion(draft)) {
      setExpertReviewUnavailable(true);
      return;
    }
    setExpertReviewUnavailable(false);
    router.push(EXPERT_REVIEW_PATH);
  };

  const performConversationAction = (
    action: Exclude<PrimaryAction, "create" | "append-turn" | "stop-turn">,
    buildInput: (active: JarvisChatConversation) => Parameters<typeof actOnJarvisChatConversation>[1],
    successMessage: string
  ) => {
    if (!conversation) return Promise.resolve(false);
    const active = conversation;
    const input = buildInput(active);
    return performPrimary(
      {
        action,
        conversationId: active.conversationId,
        signature: buildJarvisChatMutationSignature(active.conversationId, input),
      },
      () => actOnJarvisChatConversation(active.conversationId, input),
      successMessage
    );
  };

  const stopExecution = async () => {
    if (!conversation || stopBusyRef.current || refreshingRef.current || conversation.state !== "executing") return;
    const active = conversation;
    const origin = document.activeElement;
    stopBusyRef.current = true;
    setStopBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await actOnJarvisChatConversation(active.conversationId, {
        action: "stop-turn",
        expectedRevision: active.revision,
      });
      await applyMutationResult(
        result,
        "stop-turn",
        "Stop requested. An in-flight local request may continue, but its output will not be added."
      );
      if (workConversationId === undefined) chatFocusRef.current = { origin, target: "next-action" };
    } catch (caught) {
      setError(safeErrorMessage(caught));
      if (workConversationId === undefined) chatFocusRef.current = { origin, target: "error" };
    } finally {
      stopBusyRef.current = false;
      setStopBusy(false);
    }
  };

  const runBoundAction = (action: "approve-turn" | "execute-turn") => {
    if (!exactRunBinding || mutationLocked || (action === "execute-turn" && executionReason)) return;
    void performConversationAction(action, (active) => ({
      action,
      expectedRevision: active.revision,
      approvalScopeHash: exactRunBinding.approvalScopeHash,
      acknowledgement: true,
    }), action === "approve-turn"
      ? "Approved. Choose Execute one response when you’re ready."
      : "One bounded local response attempt completed.");
  };

  const cancelTurn = () => {
    if (mutationLocked) return;
    void performConversationAction("cancel-turn", (active) => ({
      action: "cancel-turn",
      expectedRevision: active.revision,
      reason: "Canceled by the local operator before execution.",
    }), conversation?.state === "approved"
      ? "Approved turn canceled before provider execution."
      : "Turn canceled before provider execution.");
  };

  const recoverTurn = () => {
    if (mutationLocked || !conversation?.pendingOperation) return;
    void performConversationAction("recover-turn", (active) => ({
      action: "recover-turn",
      expectedRevision: active.revision,
    }), "Interrupted local action reconciled from durable evidence.");
  };

  const saveRename = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!conversation) return;
    const title = renameValue.trim();
    const active = conversation;
    if (!title || title === active.title || title.length > MAX_TITLE_CHARACTERS) return;
    void performConversationAction(
      "rename-conversation",
      () => ({
        action: "rename-conversation",
        expectedRevision: active.revision,
        title,
      }),
      "Chat renamed locally."
    ).then((completed) => {
      if (completed) setRenameOpen(false);
    });
  };

  const confirmDelete = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!conversation || deleteConfirmation !== DELETE_CONFIRMATION) return;
    const active = conversation;
    void performConversationAction(
      "delete-conversation",
      () => ({
        action: "delete-conversation",
        expectedRevision: active.revision,
        confirmationConversationId: active.conversationId,
      }),
      "Local conversation deleted."
    ).then((completed) => {
      if (completed) {
        setDeleteOpen(false);
        setDeleteConfirmation("");
      }
    });
  };

  const renameInvalidReason = mutationLocked
    ? `Rename is unavailable while ${lockedActivity}.`
    : !renameValue.trim()
      ? "Enter a title before saving the rename."
      : renameValue.trim() === conversation?.title
        ? "Change the title before saving the rename."
        : renameValue.trim().length > MAX_TITLE_CHARACTERS
          ? `Chat titles are limited to ${MAX_TITLE_CHARACTERS} characters.`
          : null;
  const deletionReason = mutationLocked
    ? `Deletion is unavailable while ${lockedActivity}.`
    : deleteConfirmation !== DELETE_CONFIRMATION
      ? `Type ${DELETE_CONFIRMATION} exactly to confirm this local chat deletion.`
      : null;
  const navigationLocked = mutationLocked;
  const filteredSummaries = useMemo(
    () => filterJarvisChatConversationSummaries(summaries, historyQuery),
    [historyQuery, summaries]
  );
  const selectedSummary = selectedId
    ? summaries.find((entry) => entry.conversationId === selectedId) ?? null
    : null;
  const hasTurnControls = conversation && (
    conversation.state === "awaiting_approval" || conversation.state === "approved" ||
    conversation.state === "executing" || conversation.pendingOperation !== null
  );
  const isLoadingChat = initialLoading || loadingConversationId !== null;
  const chatLoadFailed = !conversation && (selectedId !== null || historyLoadFailed) && Boolean(error);
  const activeCreatorHandoff = activeCreatorProjectId
    ? creatorHandoffs.find(
      (item) => item.projectId === activeCreatorProjectId && item.status === "prepared"
    ) ?? null
    : null;
  const activeCreatorProjectConfirmed = Boolean(
    activeCreatorHandoff ||
    (activeCreatorProjectId && activeCreatorProjection?.projectId === activeCreatorProjectId)
  );

  if (workConversationId !== undefined) {
    return (
      <>
        {renderWorkTools?.({
          draft,
          hasDraft: draft.length > 0,
          unavailable: !conversation || mutationLocked || Boolean(composerBlockedReason || activeExecutionId),
          onPrepare: (text) => {
            setDraft(text);
            globalThis.requestAnimationFrame(() => composerRef.current?.focus());
          },
        })}
        <JarvisWorkConversation
          conversation={conversation}
          remindersByTurn={remindersByTurn}
          draft={draft}
          onDraft={setDraft}
          onSend={() => {
            if (!conversation || mutationLocked) return;
            if (conversation.state === "awaiting_approval" || conversation.state === "approved") {
              onWorkReply(conversation);
            } else {
              void submitMessage("conversation");
            }
          }}
          composerRef={composerRef}
          loading={initialLoading || loadingConversationId !== null}
          runtimeModel={runtime?.runtimeModel ?? null}
          runtimeLoading={runtimeLoading}
          busy={mutationLocked}
          generating={Boolean(activeExecutionId)}
          canStop={conversation?.state === "executing" && !stopBusy && !synchronizing && !initialLoading}
          canRecover={Boolean(conversation?.pendingOperation) && !mutationLocked}
          composerBlockedReason={composerBlockedReason}
          executionReason={executionReason}
          status={workReply?.pending && !currentWorkReply ? "Jarvis is replying in another chat." : null}
          error={error ?? (currentWorkReply?.record.currentTurnId === conversation?.currentTurnId ? currentWorkReply?.error ?? null : null)}
          onRefresh={() => void (conversation ? refreshWorkspace() : initialize())}
          onCancel={cancelTurn}
          onStop={() => void stopExecution()}
          onRecover={recoverTurn}
          onNew={onNewWorkChat}
        />
      </>
    );
  }

  return (
    <section
      id="jarvis-task-workspace"
      className={styles.panel}
      aria-labelledby="jarvis-chat-panel-title"
      tabIndex={-1}
      data-codexforge-jarvis-chat="canonical-local-first"
    >
      <header className={styles.panelHeader}>
        <div>
          <h2 id="jarvis-chat-panel-title" className={styles.panelTitle}>
            Conversations
          </h2>
        </div>
        <button
          type="button"
          className={styles.primaryButton}
          disabled={navigationLocked}
          aria-describedby={navigationLocked ? GLOBAL_BUSY_REASON_ID : undefined}
          onClick={startNewChat}
        >
          New chat
        </button>
      </header>

      {mutationLocked ? (
        <p id={GLOBAL_BUSY_REASON_ID} className={styles.busyNotice} role="status">
          {initialLoading
            ? "Loading local chats…"
            : synchronizing
            ? "Loading the latest chat…"
            : creatorHandoffBusy
              ? "Preparing the Website Creator handoff…"
            : stopBusy ? "Requesting stop…" : `${primaryBusy ? readableAction(primaryBusy.action) : "Updating chat"}…`}
        </p>
      ) : null}
      {creatorHandoffBusy ? (
        <p id={CREATOR_HANDOFF_BUSY_REASON_ID} className={styles.disabledReason}>
          The selected user message and reviewed creator request are frozen while the exact handoff finishes. Chat, source, and creator review controls are temporarily unavailable.
        </p>
      ) : null}

      {error ? (
        <div className={styles.errorNotice} ref={chatErrorRef} tabIndex={-1}>
          <span role="alert">{error}</span>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={mutationLocked}
            aria-describedby={mutationLocked ? GLOBAL_BUSY_REASON_ID : undefined}
            onClick={() => {
              if (runtime === null || historyLoadFailed) void initialize(true);
              else if (selectedId && !conversation) void loadConversation(selectedId);
              else void refreshWorkspace(true);
            }}
          >
            Refresh local chats
          </button>
        </div>
      ) : null}
      <div className={styles.noticeRegion} role="status">
        {notice ? <p className={styles.successNotice}>{notice}</p> : null}
      </div>

      <div className={styles.workspace}>
        <aside className={styles.sidebar} aria-labelledby="jarvis-chat-history-title">
          <details ref={historyRef} className={styles.historyDetails}>
            <summary id="jarvis-chat-history-title">Local history <span className={styles.historyCount} aria-hidden="true">{summaries.length || null}</span></summary>
            <div className={styles.historyBody} aria-busy={initialLoading}>
                <div className={styles.sidebarHeader}>
                  <button
                    type="button"
                    className={styles.textButton}
                    disabled={navigationLocked}
                    aria-describedby={navigationLocked ? GLOBAL_BUSY_REASON_ID : undefined}
                    onClick={() => void (runtime === null || historyLoadFailed ? initialize(true) : refreshWorkspace())}
                  >
                    Refresh
                  </button>
                </div>
                {summaries.length > 0 ? (
                  <div className={styles.historySearch}>
                    <label htmlFor="jarvis-chat-history-search">Find a local chat</label>
                    <input
                      id="jarvis-chat-history-search"
                      className={styles.input}
                      type="search"
                      value={historyQuery}
                      placeholder="Search title or latest message"
                      onChange={(event) => setHistoryQuery(event.target.value)}
                    />
                    <p className={styles.historySearchStatus} role="status">
                      {historyQuery.trim()
                        ? `${filteredSummaries.length} of ${summaries.length} local chats match.`
                        : `${summaries.length} local ${summaries.length === 1 ? "chat" : "chats"}.`}
                    </p>
                  </div>
                ) : null}
                {initialLoading ? (
                  <p className={styles.emptyText}>Loading saved chats…</p>
                ) : historyLoadFailed && summaries.length === 0 ? (
                  <p className={styles.emptyText}>Local history could not load. Use Refresh to try again.</p>
                ) : summaries.length === 0 ? (
                  <p className={styles.emptyText}>No local chats yet. Write a message to begin.</p>
                ) : filteredSummaries.length === 0 ? (
                  <p className={styles.emptyText}>No local chats match this search. Clear the search to see every conversation.</p>
                ) : (
                  <ol className={styles.historyList}>
                    {filteredSummaries.map((summary) => (
                      <li key={summary.conversationId}>
                        <button
                          type="button"
                          className={styles.historyButton}
                          aria-current={selectedId === summary.conversationId ? "page" : undefined}
                          disabled={navigationLocked}
                          aria-describedby={navigationLocked ? GLOBAL_BUSY_REASON_ID : undefined}
                          onClick={() => summary.state === "deleting"
                            ? recoverDeletingSummary(summary)
                            : void loadConversation(summary.conversationId)}
                        >
                          <span className={styles.historyTitle}>{summary.title}</span>
                          <span className={styles.historyPreview}>{summary.lastMessagePreview}</span>
                          <span className={styles.historyMeta}>
                            {drafts.get(summary.conversationId)?.text.trim() ? "Draft · " : ""}
                            {summary.state === "deleting"
                              ? "Deletion recovery required - activate to finish"
                              : `${STATE_LABELS[summary.state]} - ${summary.turnCount}/${MAX_TURNS} turns`}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
            </div>
          </details>
        </aside>

        <div className={styles.chatColumn}>
          <section
            id="jarvis-result-output"
            className={styles.transcriptSection}
            aria-labelledby="jarvis-chat-lifecycle-title"
          >
            <header id="jarvis-current-run" className={styles.transcriptHeader}>
              <div className={styles.lifecycleHeader}>
                <h3
                  id="jarvis-chat-lifecycle-title"
                  ref={lifecycleStatusRef}
                  className={styles.sectionTitle}
                  tabIndex={-1}
                  aria-describedby={conversation ? `jarvis-chat-current-status${conversation.state === "approved" && executionReason && exactRunBinding ? ` ${EXECUTE_REASON_ID}` : ""}` : undefined}
                >
                  {conversation?.title ?? selectedSummary?.title ?? (isLoadingChat ? "Local conversation" : chatLoadFailed ? "Chat unavailable" : "New chat")}
                </h3>
                {conversation ? (
                  <span className={styles.stateBadge} data-state={conversation.state}>
                    {STATE_LABELS[conversation.state]}
                  </span>
                ) : null}
              </div>
              {conversation ? (
                <p id="jarvis-chat-current-status" className={styles.lifecycleExplanation}>
                  {stateExplanation(conversation)}
                </p>
              ) : null}
            </header>
            {isLoadingChat ? (
              <p className={styles.emptyText}>Loading messages…</p>
            ) : chatLoadFailed ? (
              <p className={styles.emptyText}>Refresh local chats or choose another conversation from Local history.</p>
            ) : !conversation ? (
              <div className={styles.welcomeCard}>
                <p>Write a message, review the request, then approve and run it on this device.</p>
                {draftIsEmpty && !composerBlockedReason ? (
                  <div className={styles.draftStarters} aria-label="Example drafts" role="group">
                    {DRAFT_STARTERS.map((starter) => (
                      <button key={starter.label} type="button" className={styles.secondaryButton} onClick={() => {
                        setDraft(starter.text);
                        setComposerFocusRequest((current) => current + 1);
                      }}>
                        {starter.label}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : (
              <div ref={transcriptRef} className={styles.transcript} role="log" aria-live="polite" aria-label="Messages" aria-relevant="additions" tabIndex={0}>
                {conversation.turns.map((turn) => (
                  <div key={turn.turnId} className={styles.turnGroup}>
                    <article className={`${styles.message} ${styles.userMessage}`}>
                      <header><strong>You</strong><time dateTime={turn.userMessage.createdAt}>{formatTimestamp(turn.userMessage.createdAt)}</time></header>
                      <p>{turn.userMessage.text}</p>
                      <button
                        type="button"
                        className={styles.messageAction}
                        disabled={mutationLocked || creatorHandoffBusy}
                        aria-expanded={creatorReviewSource?.messageId === turn.userMessage.messageId}
                        aria-controls={
                          creatorReviewSource?.messageId === turn.userMessage.messageId
                            ? creatorReviewSectionId
                            : undefined
                        }
                        aria-describedby={
                          mutationLocked
                            ? GLOBAL_BUSY_REASON_ID
                            : creatorHandoffBusy
                              ? CREATOR_HANDOFF_BUSY_REASON_ID
                              : undefined
                        }
                        onClick={(event) => openCreatorReview(turn, event.currentTarget)}
                      >
                        Continue this user message in Website Creator
                      </button>
                    </article>
                    <JarvisWorkReminder reminders={remindersByTurn.get(turn.turnId)} />
                    {turn.assistantMessage ? (
                      <article className={`${styles.message} ${styles.assistantMessage}`}>
                        <header><strong>Jarvis</strong><time dateTime={turn.assistantMessage.createdAt}>{formatTimestamp(turn.assistantMessage.createdAt)}</time></header>
                        {turn.newsBriefId ? <SavedNewsBriefReply text={turn.assistantMessage.text} briefId={turn.newsBriefId} /> : <p>{turn.assistantMessage.text}</p>}
                        {turn.brainRouting?.decision && <JarvisAnswerProvenance
                          decision={turn.brainRouting.decision}
                          origin={turn.brainRouting.resultOrigin}
                          localModel={turn.runBinding?.runtimeModel}
                        />}
                        <div className={styles.messageActions}>
                          {!turn.newsBriefId && !turn.brainRouting?.decision && <span className={styles.contextProvenance}>
                            Reply model · {turn.runBinding?.runtimeModel ?? "Not recorded"}
                          </span>}
                          {!turn.newsBriefId && (!turn.brainRouting?.decision || turn.runBinding) && <span className={styles.contextProvenance}>
                            Response context: {turn.contextMode === "conversation" ? "bounded earlier messages from this chat" : "no earlier messages"}
                          </span>}
                        </div>
                        <div className={styles.messageActions}>
                          <button
                            type="button"
                            className={styles.messageAction}
                            aria-label={`${copyFeedback?.messageId === turn.assistantMessage.messageId && copyFeedback.status === "copied" ? "Copied response" : "Copy response"} from turn ${turn.ordinal}`}
                            onClick={() => void copyAssistantResponse(
                              turn.assistantMessage!.messageId,
                              turn.assistantMessage!.text
                            )}
                          >
                            {copyFeedback?.messageId === turn.assistantMessage.messageId && copyFeedback.status === "copied"
                              ? "Copied"
                              : "Copy response"}
                          </button>
                          <button
                            type="button"
                            className={styles.messageAction}
                            disabled={composerBlockedReason !== null}
                            aria-describedby={composerBlockedReason ? COMPOSER_REASON_ID : "jarvis-chat-context-help"}
                            onClick={continueWithConversationContext}
                          >
                            Continue with chat context
                          </button>
                          {copyFeedback?.messageId === turn.assistantMessage.messageId ? (
                            <span className={styles.messageActionStatus} role="status">
                              {copyFeedback.status === "copied"
                                ? "Response copied to the clipboard."
                                : "Copy was unavailable. Select the response text to copy it manually."}
                            </span>
                          ) : null}
                        </div>
                      </article>
                    ) : turn.turnId !== currentTurnId || (turn.brainRouting?.decision && !hasTurnControls) ? (
                      <div className={styles.pendingMessage} data-turn-state={turn.state}>
                        <strong>Jarvis - {TURN_STATE_LABELS[turn.state]}</strong>
                        <span>{turnExplanation(turn)}</span>
                        {turn.runBinding && <span>Run model · {turn.runBinding.runtimeModel}</span>}
                        {turn.brainRouting?.decision && <JarvisAnswerProvenance
                          decision={turn.brainRouting.decision}
                          origin={turn.brainRouting.resultOrigin}
                          localModel={turn.runBinding?.runtimeModel}
                        />}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </section>

          {hasTurnControls ? (
            <section
              id="jarvis-plan-approval"
              className={styles.actionSection}
              aria-labelledby="jarvis-chat-action-title"
            >
              <div className={styles.sectionHeader}>
                <div>
                  <h3 id="jarvis-chat-action-title" className={styles.sectionTitle}>Current request</h3>
                </div>
              </div>

              {!currentTurn?.assistantMessage && currentTurn?.brainRouting?.decision && <JarvisAnswerProvenance
                decision={currentTurn.brainRouting.decision}
                origin={currentTurn.brainRouting.resultOrigin}
                localModel={currentTurn.runBinding?.runtimeModel}
              />}

              {conversation?.state === "awaiting_approval" && exactRunBinding ? (
                <div className={styles.approvalCard}>
                  <p>
                    This request uses <strong>{exactRunBinding.runtimeModel}</strong> through Ollama on this device, with up to {exactRunBinding.maximumOutputTokens.toLocaleString()} output tokens. After approval, you choose when to run it.
                  </p>
                  <details className={styles.requestDetails}>
                    <summary>See exactly what the model will receive</summary>
                    <div className={styles.requestDetailsBody}>
                      <p>
                        Context selection: <strong>{currentTurn?.contextMode === "conversation" ? "bounded messages from this conversation" : "no earlier messages"}</strong>. Selected messages: {currentTurn?.envelope.contextMessages.length ?? 0}. Omitted earlier messages: {currentTurn?.envelope.omittedEarlierMessageCount ?? 0}.
                      </p>
                      <pre className={styles.requestPreview} tabIndex={0} aria-label="Exact model request">{currentTurn?.envelope.providerVisibleRequest}</pre>
                      <p className={styles.requestIdentity}>Run {exactRunBinding.sourceRunId} - approval scope {exactRunBinding.approvalScopeHash}</p>
                    </div>
                  </details>
                  <div className={styles.buttonRow}>
                    <button
                      ref={turnActionRef}
                      type="button"
                      className={styles.primaryButton}
                      disabled={mutationLocked}
                      aria-describedby={mutationLocked ? GLOBAL_BUSY_REASON_ID : undefined}
                      onClick={() => runBoundAction("approve-turn")}
                    >
                      Approve this run
                    </button>
                    <button
                      type="button"
                      className={styles.dangerButton}
                      disabled={mutationLocked}
                      aria-describedby={mutationLocked ? GLOBAL_BUSY_REASON_ID : undefined}
                      onClick={cancelTurn}
                    >
                      Cancel turn
                    </button>
                  </div>
                </div>
              ) : null}

              {conversation?.state === "approved" && exactRunBinding ? (
                <div className={styles.approvalCard}>
                  <p>Approved model · <strong>{exactRunBinding.runtimeModel}</strong> · up to {exactRunBinding.maximumOutputTokens.toLocaleString()} output tokens</p>
                  <p>
                    Execution starts one local attempt. Automatic retries are off.
                  </p>
                  <div className={styles.buttonRow}>
                    <button
                      ref={turnActionRef}
                      type="button"
                      className={styles.primaryButton}
                      disabled={executionReason !== null}
                      aria-describedby={executionReason ? EXECUTE_REASON_ID : undefined}
                      onClick={() => runBoundAction("execute-turn")}
                    >
                      Execute one response
                    </button>
                    <button
                      type="button"
                      className={styles.dangerButton}
                      disabled={mutationLocked}
                      aria-describedby={mutationLocked ? GLOBAL_BUSY_REASON_ID : undefined}
                      onClick={cancelTurn}
                    >
                      Cancel without executing
                    </button>
                  </div>
                  {executionReason ? <p id={EXECUTE_REASON_ID} className={styles.disabledReason}>{executionReason}</p> : null}
                </div>
              ) : null}

              {conversation?.state === "executing" ? (
                <div className={styles.stopCard}>
                  {exactRunBinding && <p>Run model · <strong>{exactRunBinding.runtimeModel}</strong></p>}
                  <p>Stop keeps the reply out of this chat. The local model may finish processing.</p>
                  <button
                    ref={turnActionRef}
                    type="button"
                    className={styles.dangerButton}
                    disabled={stopBusy || synchronizing || initialLoading}
                    aria-describedby={stopBusy ? STOP_REASON_ID : (synchronizing || initialLoading) ? GLOBAL_BUSY_REASON_ID : undefined}
                    onClick={() => void stopExecution()}
                  >
                    Stop response
                  </button>
                  {stopBusy ? <p id={STOP_REASON_ID} className={styles.disabledReason}>Stop is temporarily unavailable while the current stop request finishes.</p> : null}
                </div>
              ) : null}

              {conversation?.pendingOperation ? (
                <div className={styles.recoveryCard}>
                  <p>
                    {globalBusy
                      ? "Jarvis is saving this action. Recovery is available if it remains incomplete."
                      : "Jarvis saved an interrupted action. Recover it to check the saved state and continue from there."}
                  </p>
                  <button
                    ref={!exactRunBinding || (conversation.state !== "awaiting_approval" && conversation.state !== "approved" && conversation.state !== "executing") ? turnActionRef : undefined}
                    type="button"
                    className={styles.secondaryButton}
                    disabled={mutationLocked}
                    aria-describedby={globalBusy ? RECOVERY_REASON_ID : mutationLocked ? GLOBAL_BUSY_REASON_ID : undefined}
                    onClick={recoverTurn}
                  >
                    Recover interrupted action
                  </button>
                  {globalBusy ? (
                    <p id={RECOVERY_REASON_ID} className={styles.disabledReason}>
                      This recovery action is unavailable while the current Jarvis chat operation finishes.
                    </p>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

          <form className={styles.composer} onSubmit={(event) => { event.preventDefault(); void submitMessage(); }}>
            <label htmlFor="jarvis-chat-composer" className={styles.composerLabel}>
              Message Jarvis
            </label>
            <textarea
              ref={composerRef}
              id="jarvis-chat-composer"
              className={styles.textarea}
              value={draft}
              maxLength={MAX_MESSAGE_CHARACTERS}
              rows={3}
              disabled={composerBlockedReason !== null}
              aria-describedby={composerBlockedReason
                ? `${COMPOSER_REASON_ID} jarvis-chat-composer-help`
                : `jarvis-chat-composer-help${conversation ? " jarvis-chat-context-help" : ""}`}
              placeholder="Ask a question or describe what you need"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={handleComposerKeyDown}
            />
            {conversation ? (
              <div className={styles.contextRow}>
                <label htmlFor="jarvis-chat-context">Conversation context</label>
                <select
                  id="jarvis-chat-context"
                  className={styles.select}
                  value={contextMode}
                  disabled={composerBlockedReason !== null}
                  aria-describedby={composerBlockedReason ? COMPOSER_REASON_ID : "jarvis-chat-context-help"}
                  onChange={(event) => updateDraft(selectedId, { contextMode: event.target.value as JarvisChatContextMode })}
                >
                  <option value="none">This message only</option>
                  <option value="conversation">Include recent messages from this chat</option>
                </select>
                <p id="jarvis-chat-context-help" className={styles.fieldHelp}>
                  {contextMode === "conversation"
                    ? "The request will include a limited selection of messages from this chat. You can review the exact request before approval."
                    : "Only your current message will be included."}
                </p>
              </div>
            ) : null}
            {!composerBlockedReason && draft.trim().length >= 3 ? (
              <JarvisMemorySuggestions
                key={conversation?.conversationId ?? "new-chat"}
                memory={memory}
                draft={draft}
                onUse={(nextDraft) => {
                  setDraft(nextDraft);
                  composerRef.current?.focus();
                }}
              />
            ) : null}
            {showLocalChoice && (
              <div className={styles.localChoice}>
                <label className={styles.localChoiceLabel}>
                  <input
                    type="checkbox"
                    checked={keepLocal}
                    disabled={composerBlockedReason !== null}
                    aria-describedby={composerBlockedReason ? `${LOCAL_CHOICE_HELP_ID} ${COMPOSER_REASON_ID}` : LOCAL_CHOICE_HELP_ID}
                    onChange={(event) => updateDraft(selectedId, { keepLocal: event.currentTarget.checked })}
                  />
                  Keep this message local
                </label>
                <p id={LOCAL_CHOICE_HELP_ID} className={styles.fieldHelp}>
                  Brain skips ChatGPT for this message. Your account setting stays the same.
                </p>
              </div>
            )}
            <div className={styles.composerFooter}>
              <p id="jarvis-chat-composer-help" className={styles.fieldHelp}>
                {sendWithBrain ? "Enter sends. " : "Enter sends for review. "}Shift+Enter adds a line. {draft.length}/{MAX_MESSAGE_CHARACTERS} characters.
                {draft.length > 0 ? " Draft kept while this Jarvis page stays open." : ""}
              </p>
              <button
                type="submit"
                className={styles.primaryButton}
                disabled={sendDisabled}
                aria-describedby={sendDisabled ? (composerBlockedReason ? COMPOSER_REASON_ID : SEND_REASON_ID) : keepLocal ? LOCAL_CHOICE_HELP_ID : undefined}
              >
                {sendWithBrain ? "Send" : "Send for review"}
              </button>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={expertReviewDisabled}
                aria-describedby={composerBlockedReason ? COMPOSER_REASON_ID : draftIsEmpty ? SEND_REASON_ID : EXPERT_REVIEW_HELP_ID}
                onClick={openExpertReview}
              >
                Open in expert review
              </button>
            </div>
            <p className={styles.fieldHelp}>{sendWithBrain ? "Local reply model" : "Model for new messages"} · {newTurnModel}</p>
            {!composerBlockedReason && !draftIsEmpty ? (
              <p id={EXPERT_REVIEW_HELP_ID} className={styles.fieldHelp}>
                {expertReviewTooLong
                  ? `Expert review accepts up to ${REVIEW_QUESTION_LIMIT} characters. Shorten your draft to open it there.`
                  : "Expert review opens with the text of this draft. Choose what to send there."}
              </p>
            ) : null}
            {expertReviewUnavailable && !draftIsEmpty ? (
              <p className={styles.errorNotice} role="alert">
                This tab couldn’t pass your draft to Expert review. Your text is still here.
              </p>
            ) : null}
            {composerBlockedReason ? <p id={COMPOSER_REASON_ID} className={styles.disabledReason}>{composerBlockedReason}</p> : null}
            {sendDisabled && !composerBlockedReason ? <p id={SEND_REASON_ID} className={styles.fieldHelp}>{sendReason}</p> : null}
          </form>

          <JarvisBrainRoutingSetting
            key={brainPolicy?.profileId ?? "no-active-account"}
            accountLabel={routing.accountLabel}
            accountDetailsUnavailable={Boolean(brainPolicy?.profileId && !routing.accountLabel)}
            available={brainPolicy?.available ?? false}
            mode={routing.loading ? "loading" : !brainPolicy ? "unavailable" :
              brainPolicy.available && brainPolicy.enabled ? "automatic" : "local-only"}
            allowance={brainPolicy?.available
              ? `${brainPolicy.remainingToday} of ${brainPolicy.dailyLimit} consultations left today. ${
                brainPolicy.enabled && brainPolicy.remainingToday === 0 ? "Replies stay local until the midnight UTC reset." : "Resets at midnight UTC."
              }`
              : null}
            dailyLimit={brainPolicy?.available ? brainPolicy.dailyLimit : undefined}
            saving={routing.saving}
            error={routing.error}
            onChange={(allow) => void routing.update(allow)}
            onDailyLimitChange={brainPolicy ? (limit) => void routing.update(brainPolicy.enabled, limit) : undefined}
            onRetry={routing.reload}
          />

          {conversation && TERMINAL_STATES.has(conversation.state) && !conversation.pendingOperation ? (
            <section className={styles.manageSection} aria-labelledby="jarvis-chat-manage-title">
              <div className={styles.sectionHeader}>
                <div>
                  <h3 id="jarvis-chat-manage-title" className={styles.sectionTitle}>Manage chat</h3>
                </div>
                <div className={styles.buttonRow}>
                  <button
                    ref={renameButtonRef}
                    type="button"
                    className={styles.secondaryButton}
                    disabled={mutationLocked}
                    aria-describedby={mutationLocked ? GLOBAL_BUSY_REASON_ID : undefined}
                    aria-expanded={renameOpen}
                    aria-controls={renameOpen ? "jarvis-chat-rename-form" : undefined}
                    onClick={() => { setRenameOpen((open) => !open); setDeleteOpen(false); setRenameValue(conversation.title); }}
                  >
                    Rename
                  </button>
                  <button
                    ref={deleteButtonRef}
                    type="button"
                    className={styles.secondaryButton}
                    disabled={mutationLocked}
                    aria-describedby={mutationLocked ? GLOBAL_BUSY_REASON_ID : undefined}
                    aria-expanded={deleteOpen}
                    aria-controls={deleteOpen ? "jarvis-chat-delete-form" : undefined}
                    onClick={() => { setDeleteOpen((open) => !open); setRenameOpen(false); setDeleteConfirmation(""); }}
                  >
                    Delete chat...
                  </button>
                </div>
              </div>
              {renameOpen ? (
                <form id="jarvis-chat-rename-form" className={styles.manageForm} onSubmit={saveRename}>
                  <label htmlFor="jarvis-chat-rename">New chat title</label>
                  <input
                    ref={renameInputRef}
                    id="jarvis-chat-rename"
                    className={styles.input}
                    value={renameValue}
                    maxLength={MAX_TITLE_CHARACTERS}
                    disabled={mutationLocked}
                    aria-describedby={mutationLocked ? RENAME_REASON_ID : "jarvis-chat-rename-help"}
                    onChange={(event) => setRenameValue(event.target.value)}
                  />
                  <p id="jarvis-chat-rename-help" className={styles.fieldHelp}>Use a local title of up to {MAX_TITLE_CHARACTERS} characters.</p>
                  <div className={styles.buttonRow}>
                    <button type="submit" className={styles.primaryButton} disabled={renameInvalidReason !== null}
                      aria-describedby={renameInvalidReason ? RENAME_REASON_ID : undefined}>
                      Save title
                    </button>
                    <button type="button" className={styles.secondaryButton} disabled={mutationLocked}
                      aria-describedby={mutationLocked ? GLOBAL_BUSY_REASON_ID : undefined}
                      onClick={() => { setRenameOpen(false); renameButtonRef.current?.focus(); }}>
                      Cancel rename
                    </button>
                  </div>
                  {renameInvalidReason ? <p id={RENAME_REASON_ID} className={styles.disabledReason}>{renameInvalidReason}</p> : null}
                </form>
              ) : null}
              {deleteOpen ? (
                <form id="jarvis-chat-delete-form" className={styles.deleteForm} onSubmit={confirmDelete}>
                  <p>
                    This removes the saved conversation. Any separate run, audit, or Website Creator records are kept.
                  </p>
                  <label htmlFor="jarvis-chat-delete-confirmation">Type {DELETE_CONFIRMATION} to confirm</label>
                  <input
                    ref={deleteInputRef}
                    id="jarvis-chat-delete-confirmation"
                    className={styles.input}
                    value={deleteConfirmation}
                    autoComplete="off"
                    disabled={mutationLocked}
                    aria-describedby={mutationLocked ? DELETE_REASON_ID : "jarvis-chat-delete-help"}
                    onChange={(event) => setDeleteConfirmation(event.target.value)}
                  />
                  <p id="jarvis-chat-delete-help" className={styles.fieldHelp}>Deletion cannot be undone from the Jarvis chat interface.</p>
                  <div className={styles.buttonRow}>
                    <button type="submit" className={styles.dangerButton} disabled={deletionReason !== null}
                      aria-describedby={deletionReason ? DELETE_REASON_ID : undefined}>
                      Delete local chat history
                    </button>
                    <button type="button" className={styles.secondaryButton} disabled={mutationLocked}
                      aria-describedby={mutationLocked ? GLOBAL_BUSY_REASON_ID : undefined}
                      onClick={() => { setDeleteOpen(false); deleteButtonRef.current?.focus(); }}>
                      Cancel deletion
                    </button>
                  </div>
                  {deletionReason ? <p id={DELETE_REASON_ID} className={styles.disabledReason}>{deletionReason}</p> : null}
                </form>
              ) : null}
            </section>
          ) : null}

          <details
            id="jarvis-activity-audit"
            className={styles.advancedDetails}
          >
            <summary>Run and audit details</summary>
            <div className={styles.advancedBody}>
              <p>
                Review the identifiers and recent activity for this local chat.
              </p>
              {conversation && currentTurn ? (
                <>
                  <dl className={styles.advancedGrid}>
                    <div><dt>Conversation</dt><dd>{conversation.conversationId}</dd></div>
                    <div><dt>Revision</dt><dd>{conversation.revision}</dd></div>
                    <div><dt>Turns</dt><dd>{conversation.turns.length} of {MAX_TURNS}</dd></div>
                    <div><dt>Turn</dt><dd>{currentTurn.turnId}</dd></div>
                    <div><dt>Run</dt><dd>{currentTurn.runBinding?.sourceRunId ?? "Not bound"}</dd></div>
                    <div><dt>Recorded model</dt><dd>{currentTurn.runBinding?.runtimeModel ?? "Not recorded"}</dd></div>
                    <div><dt>Request bytes</dt><dd>{currentTurn.envelope.utf8Bytes}</dd></div>
                    <div><dt>Selected context messages</dt><dd>{currentTurn.envelope.contextMessages.length}</dd></div>
                    <div><dt>Omitted earlier messages</dt><dd>{currentTurn.envelope.omittedEarlierMessageCount}</dd></div>
                  </dl>
                  <ol className={styles.auditList} aria-label="Recent chat audit events">
                    {conversation.auditEvents.slice(-8).map((event) => (
                      <li key={event.auditId}>
                        <strong>{event.eventType.replaceAll("_", " ")}</strong>
                        <span>{event.summary}</span>
                        <small>{formatTimestamp(event.timestamp)} - {event.auditId}</small>
                      </li>
                    ))}
                  </ol>
                </>
              ) : <p>No conversation audit is selected.</p>}
            </div>
          </details>
          {creatorReviewSource ? (
            <section
              id={creatorReviewSectionId}
              className={styles.handoffReview}
              aria-labelledby={`${creatorReviewSectionId}-title`}
            >
              <div className={styles.sectionHeader}>
                <div>
                  <p className={styles.eyebrow}>Exact visible handoff</p>
                  <h3 id={`${creatorReviewSectionId}-title`} className={styles.sectionTitle}>
                    Review before Website Creator receives anything
                  </h3>
                </div>
                <span className={styles.stateBadge}>No provider run</span>
              </div>
              <p className={styles.handoffBoundaryCopy}>
                Only the exact user message shown below is the source. Earlier chat context, assistant output, memory, and unsent drafts are excluded. Submitting prepares a server-owned plan; approval and execution remain separate.
              </p>
              <dl className={styles.handoffEnvelope} aria-label="Website Creator execution boundary">
                <div><dt>Provider</dt><dd>{CREATOR_MODEL_ENVELOPE.providerKey} ({CREATOR_MODEL_ENVELOPE.providerLabel})</dd></div>
                <div><dt>Model</dt><dd>{CREATOR_MODEL_ENVELOPE.modelKey} / {CREATOR_MODEL_ENVELOPE.runtimeModel}</dd></div>
                <div><dt>Data</dt><dd>{CREATOR_MODEL_ENVELOPE.providerLocality}</dd></div>
                <div><dt>Output limit</dt><dd>{CREATOR_MODEL_ENVELOPE.maximumOutputTokens} tokens</dd></div>
                <div><dt>Provider charge</dt><dd>USD {CREATOR_MODEL_ENVELOPE.estimatedProviderTokenChargeUsd}; local resources {CREATOR_MODEL_ENVELOPE.localResourceCost}</dd></div>
                <div><dt>Retry / fallback / substitution</dt><dd>{CREATOR_MODEL_ENVELOPE.retry} / {CREATOR_MODEL_ENVELOPE.fallback} / {CREATOR_MODEL_ENVELOPE.substitution}</dd></div>
              </dl>
              <blockquote className={styles.handoffSource}>
                <strong>Selected user message</strong>
                <p>{creatorReviewSource.messageText}</p>
                <small>
                  Message {creatorReviewSource.messageId} · digest {creatorReviewSource.messageDigest.slice(0, 16)}...
                </small>
              </blockquote>
              <form className={styles.handoffForm} onSubmit={submitCreatorHandoff}>
                <fieldset
                  disabled={mutationLocked}
                  aria-describedby={creatorReviewControlsLockReasonId ?? undefined}
                >
                  <legend>Website Creator workflow</legend>
                  <label>
                    <input
                      type="radio"
                      name="jarvis-creator-operation"
                      value="create"
                      checked={creatorOperation === "create"}
                      disabled={mutationLocked}
                      aria-describedby={creatorReviewControlsLockReasonId ?? undefined}
                      onChange={() => changeCreatorOperation("create")}
                    />
                    Create a new Website Creator project
                  </label>
                  <label>
                    <input
                      type="radio"
                      name="jarvis-creator-operation"
                      value="revise"
                      checked={creatorOperation === "revise"}
                      disabled={mutationLocked}
                      aria-describedby={creatorReviewControlsLockReasonId ?? undefined}
                      onChange={() => changeCreatorOperation("revise")}
                    />
                    Revise an existing validated Website Creator project
                  </label>
                </fieldset>

                {creatorOperation === "revise" ? (
                  <div className={styles.handoffField}>
                    <label htmlFor={creatorRevisionTargetId}>Exact Website Creator project</label>
                    <select
                      id={creatorRevisionTargetId}
                      className={styles.select}
                      value={creatorRevisionProjectId}
                      disabled={mutationLocked}
                      aria-describedby={`${creatorRevisionTargetId}-help${creatorReviewControlsLockReasonId ? ` ${creatorReviewControlsLockReasonId}` : ""}`}
                      onChange={(event) => selectRevisionProject(event.target.value)}
                      required
                    >
                      <option value="">Choose one validated project</option>
                      {eligibleRevisionProjects.map((item) => (
                        <option key={item.projectId} value={item.projectId}>
                          {item.projectTitle} · artifact r{item.latestArtifactRevision} · revisions {item.explicitRevisionCount}/2
                        </option>
                      ))}
                    </select>
                    <p id={`${creatorRevisionTargetId}-help`} className={styles.fieldHelp}>
                      {creatorReviewControlsLockReasonId
                        ? "The exact revision target is frozen while the current Jarvis or Website Creator operation finishes."
                        : selectedRevisionProject
                        ? `Selected exact current validated artifact revision ${selectedRevisionProject.latestArtifactRevision}; project state revision ${selectedRevisionProject.stateRevision}; explicit revisions used ${selectedRevisionProject.explicitRevisionCount}/2. No target was inferred.`
                        : eligibleRevisionProjects.length
                          ? "Select the exact project whose current validated artifact should be revised."
                          : "No eligible project with a current validated artifact is available."}
                    </p>
                  </div>
                ) : null}

                <div className={styles.handoffField}>
                  <label htmlFor={creatorReviewTitleId}>Project title</label>
                  <input
                    ref={creatorReviewTitleRef}
                    id={creatorReviewTitleId}
                    className={styles.input}
                    value={creatorProjectTitle}
                    maxLength={MAX_TITLE_CHARACTERS}
                    disabled={mutationLocked || creatorOperation === "revise"}
                    aria-describedby={`${creatorReviewTitleId}-help${creatorReviewControlsLockReasonId ? ` ${creatorReviewControlsLockReasonId}` : ""}`}
                    onChange={(event) => {
                      setCreatorProjectTitle(event.target.value);
                      setCreatorAcknowledged(false);
                    }}
                    required
                  />
                  <p id={`${creatorReviewTitleId}-help`} className={styles.fieldHelp}>
                    {creatorReviewControlsLockReasonId
                      ? "The reviewed project title is frozen while the current Jarvis or Website Creator operation finishes."
                      : creatorOperation === "revise"
                      ? "The title is locked to the explicitly selected existing project."
                      : `${creatorProjectTitle.length}/${MAX_TITLE_CHARACTERS} characters. This remains editable until submission.`}
                  </p>
                </div>

                <div className={styles.handoffField}>
                  <label htmlFor={creatorReviewDescriptionId}>Reviewed creator brief</label>
                  <textarea
                    id={creatorReviewDescriptionId}
                    className={styles.textarea}
                    value={creatorDescription}
                    maxLength={MAX_MESSAGE_CHARACTERS}
                    rows={6}
                    disabled={mutationLocked}
                    aria-describedby={`${creatorReviewDescriptionId}-help${creatorReviewControlsLockReasonId ? ` ${creatorReviewControlsLockReasonId}` : ""}`}
                    onChange={(event) => {
                      setCreatorDescription(event.target.value);
                      setCreatorAcknowledged(false);
                    }}
                    required
                  />
                  <p id={`${creatorReviewDescriptionId}-help`} className={styles.fieldHelp}>
                    {creatorReviewControlsLockReasonId
                      ? "The reviewed creator brief is frozen while the current Jarvis or Website Creator operation finishes."
                      : `${creatorDescription.length}/${MAX_MESSAGE_CHARACTERS} characters. Initialized from the exact selected user message and visibly editable; hidden chat context is never appended.`}
                  </p>
                </div>

                <label className={styles.handoffAcknowledgement}>
                  <input
                    type="checkbox"
                    checked={creatorAcknowledged}
                    disabled={mutationLocked}
                    aria-describedby={creatorReviewControlsLockReasonId ?? undefined}
                    onChange={(event) => setCreatorAcknowledged(event.target.checked)}
                  />
                  I reviewed this exact visible brief. Prepare only the plan; do not approve it, call a provider, or execute generation.
                </label>

                <div className={styles.buttonRow}>
                  <button
                    type="submit"
                    className={styles.primaryButton}
                    disabled={creatorReviewDisabledReason !== null}
                    aria-describedby={creatorReviewDisabledReason ? creatorReviewReasonId : undefined}
                  >
                    {creatorOperation === "create"
                      ? "Prepare exact creator plan"
                      : "Prepare exact revision plan"}
                  </button>
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    disabled={creatorHandoffBusy}
                    aria-describedby={creatorHandoffBusy ? creatorReviewReasonId : undefined}
                    onClick={closeCreatorReview}
                  >
                    Cancel handoff review
                  </button>
                </div>
                <p id={creatorReviewReasonId} className={styles.disabledReason}>
                  {creatorReviewDisabledReason ?? "Ready to prepare this exact reviewed plan. Approval and execution remain separate."}
                </p>
              </form>
            </section>
          ) : null}

          {conversation ? (
          <section className={styles.handoffHistory} aria-labelledby="jarvis-creator-handoff-history-title">
            <div className={styles.sectionHeader}>
              <div>
                <p className={styles.eyebrow}>Conversation → Website Creator</p>
                <h3 id="jarvis-creator-handoff-history-title" className={styles.sectionTitle}>
                  Prepared creator plans from this chat
                </h3>
              </div>
            </div>
            {creatorHandoffError ? <p className={styles.errorNotice} role="alert">{creatorHandoffError}</p> : null}
            {creatorHandoffNotice ? (
              <p
                ref={creatorHandoffStatusRef}
                className={styles.successNotice}
                role="status"
                tabIndex={-1}
              >
                {creatorHandoffNotice}
              </p>
            ) : null}
            {creatorHandoffHistoryBusy ? (
              <p className={styles.emptyText} role="status">Restoring exact creator handoff evidence...</p>
            ) : creatorHandoffs.length ? (
              <ol className={styles.handoffList}>
                {creatorHandoffs.map((handoff) => {
                  const controlsShown =
                    handoff.status === "prepared" &&
                    activeCreatorProjectId === handoff.projectId;
                  const exactRecoveryShown =
                    creatorRecoveryReview?.handoffId === handoff.handoffId;
                  return (
                    <li key={handoff.handoffId} data-handoff-state={handoff.status}>
                      <div>
                        <strong>{handoff.projectTitle}</strong>
                        <span>
                          {handoff.operation === "create"
                            ? "New project plan"
                            : `Revision plan for artifact r${handoff.revisionTarget?.sourceArtifactRevision ?? "unknown"}`} {" · "}
                          {handoff.resultingProjectStatus?.replaceAll("_", " ") ?? handoff.status}
                        </span>
                        <small>
                          Exact user message {handoff.sourceMessageId} · handoff {handoff.handoffId}
                        </small>
                        {handoff.status === "preparing" ? (
                          <small>
                            Preparation was interrupted or its result is uncertain. Creator controls remain unavailable until you review and explicitly resume this exact persisted request.
                          </small>
                        ) : null}
                        {handoff.status === "failed" ? (
                          <p className={styles.disabledReason}>
                            Failed safely{handoff.failureCode ? ` (${handoff.failureCode})` : ""}: {handoff.failureMessage ?? "No project, approval, execution, or provider run was admitted."}
                          </p>
                        ) : null}
                      </div>
                      {handoff.status === "prepared" ? (
                        <button
                          type="button"
                          className={styles.secondaryButton}
                          disabled={mutationLocked}
                          aria-describedby={mutationLocked ? GLOBAL_BUSY_REASON_ID : undefined}
                          aria-pressed={controlsShown}
                          onClick={() => {
                            setCreatorRecoveryReview(null);
                            setCreatorResumeAcknowledged(false);
                            setActiveCreatorProjection(null);
                            setActiveCreatorProjectId(handoff.projectId);
                          }}
                        >
                          {controlsShown ? "Creator controls shown" : "Show creator controls"}
                        </button>
                      ) : handoff.status === "preparing" ? (
                        <button
                          type="button"
                          className={styles.secondaryButton}
                          disabled={mutationLocked}
                          aria-describedby={mutationLocked ? GLOBAL_BUSY_REASON_ID : undefined}
                          aria-expanded={exactRecoveryShown}
                          aria-controls={exactRecoveryShown ? creatorRecoverySectionId : undefined}
                          onClick={() => void reviewPreparingCreatorHandoff(handoff)}
                        >
                          {exactRecoveryShown
                            ? "Exact persisted request shown"
                            : "Review exact persisted request"}
                        </button>
                      ) : (
                        <span className={styles.stateBadge}>No Creator controls</span>
                      )}
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className={styles.emptyText}>No Website Creator plan has been prepared from this chat.</p>
            )}
            {creatorRecoveryReview ? (
              <section
                id={creatorRecoverySectionId}
                className={styles.handoffReview}
                aria-labelledby={`${creatorRecoverySectionId}-title`}
              >
                <div className={styles.sectionHeader}>
                  <div>
                    <p className={styles.eyebrow}>Explicit crash recovery</p>
                    <h4
                      ref={creatorRecoveryHeadingRef}
                      id={`${creatorRecoverySectionId}-title`}
                      className={styles.sectionTitle}
                      tabIndex={-1}
                    >
                      Review the exact persisted request before Resume
                    </h4>
                  </div>
                  <span className={styles.stateBadge}>{creatorRecoveryReview.status}</span>
                </div>
                <p className={styles.handoffBoundaryCopy}>
                  Review reveals this bounded persisted request only. Resume is a separate acknowledged action that reconciles plan preparation; it does not approve a plan, call a provider, or execute generation.
                </p>
                <dl className={styles.handoffProvenance}>
                  <div><dt>Operation</dt><dd>{creatorRecoveryReview.operation}</dd></div>
                  <div><dt>Project ID</dt><dd>{creatorRecoveryReview.projectId}</dd></div>
                  <div><dt>Project title</dt><dd>{creatorRecoveryReview.reviewedRequest.projectTitle}</dd></div>
                  <div><dt>Reviewed brief</dt><dd>{creatorRecoveryReview.reviewedRequest.description}</dd></div>
                  <div><dt>Source text edited</dt><dd>{creatorRecoveryReview.reviewedRequest.sourceTextEdited ? "Yes — the visible brief differs from the selected user message" : "No — the visible brief matches the selected user message"}</dd></div>
                  <div><dt>Request digest</dt><dd>{creatorRecoveryReview.reviewedRequest.handoffRequestDigest}</dd></div>
                  <div><dt>Record digest</dt><dd>{creatorRecoveryReview.recordDigest}</dd></div>
                  {creatorRecoveryReview.revisionTarget ? (
                    <div>
                      <dt>Exact revision target</dt>
                      <dd>{creatorRecoveryReview.revisionTarget.projectId} · artifact r{creatorRecoveryReview.revisionTarget.sourceArtifactRevision}</dd>
                    </div>
                  ) : null}
                </dl>
                <dl className={styles.handoffEnvelope} aria-label="Website Creator resume boundary">
                  <div><dt>Provider</dt><dd>{CREATOR_MODEL_ENVELOPE.providerKey} ({CREATOR_MODEL_ENVELOPE.providerLabel})</dd></div>
                  <div><dt>Model</dt><dd>{CREATOR_MODEL_ENVELOPE.modelKey} / {CREATOR_MODEL_ENVELOPE.runtimeModel}</dd></div>
                  <div><dt>Data</dt><dd>{CREATOR_MODEL_ENVELOPE.providerLocality}</dd></div>
                  <div><dt>Output limit</dt><dd>{CREATOR_MODEL_ENVELOPE.maximumOutputTokens} tokens</dd></div>
                  <div><dt>Provider charge</dt><dd>USD {CREATOR_MODEL_ENVELOPE.estimatedProviderTokenChargeUsd}; local resources {CREATOR_MODEL_ENVELOPE.localResourceCost}</dd></div>
                  <div><dt>Retry / fallback / substitution</dt><dd>{CREATOR_MODEL_ENVELOPE.retry} / {CREATOR_MODEL_ENVELOPE.fallback} / {CREATOR_MODEL_ENVELOPE.substitution}</dd></div>
                </dl>
                {creatorRecoveryReview.resumable ? (
                  <>
                    <label className={styles.handoffAcknowledgement}>
                      <input
                        type="checkbox"
                        checked={creatorResumeAcknowledged}
                        disabled={creatorHandoffBusy}
                        aria-describedby={creatorHandoffBusy ? creatorRecoveryReasonId : undefined}
                        onChange={(event) => setCreatorResumeAcknowledged(event.target.checked)}
                      />
                      I reviewed this exact persisted request. Resume only its plan preparation; do not approve or execute anything.
                    </label>
                    <div className={styles.buttonRow}>
                      <button
                        type="button"
                        className={styles.primaryButton}
                        disabled={creatorRecoveryDisabledReason !== null}
                        aria-describedby={creatorRecoveryDisabledReason ? creatorRecoveryReasonId : undefined}
                        onClick={() => void resumePreparingCreatorHandoff()}
                      >
                        Resume exact reviewed plan
                      </button>
                    </div>
                  </>
                ) : null}
                <p id={creatorRecoveryReasonId} className={styles.disabledReason}>
                  {creatorRecoveryDisabledReason ?? "Ready to resume this exact reviewed plan preparation. Approval and execution remain separate."}
                </p>
              </section>
            ) : null}
            {activeCreatorHandoff ? (
              <dl className={styles.handoffProvenance}>
                <div><dt>Operation</dt><dd>{activeCreatorHandoff.operation}</dd></div>
                <div><dt>Project</dt><dd>{activeCreatorHandoff.projectId}</dd></div>
                <div><dt>Source message</dt><dd>{activeCreatorHandoff.sourceMessageId}</dd></div>
                <div><dt>Source digest</dt><dd>{activeCreatorHandoff.sourceMessageDigest}</dd></div>
                <div><dt>Plan digest</dt><dd>{activeCreatorProjection?.planDigest ?? activeCreatorHandoff.resultingCreatorPlanDigest ?? "Loading exact project"}</dd></div>
                <div><dt>Provider runs prepared</dt><dd>{activeCreatorProjection?.runBindingCount ?? 0}</dd></div>
              </dl>
            ) : null}
          </section>
          ) : null}

          {activeCreatorProjectConfirmed && activeCreatorProjectId ? (
            <div className={styles.embeddedCreator}>
              <WebsiteCreatorPanel
                key={activeCreatorProjectId}
                initialProjectId={activeCreatorProjectId}
                embedded
              />
            </div>
          ) : null}
        </div>
      </div>

      <details
        id="jarvis-model-data-boundary"
        className={styles.boundaryStrip}
      >
        <summary className={styles.boundarySummary}>
          {brainModeReady ? <>Local reply model · {newTurnModel}</> : <>Model for new messages · {newTurnModel}</>}
        </summary>
        <div className={styles.boundaryBody}>
          <dl className={styles.boundaryGrid}>
            <div><dt>Provider key</dt><dd>{runtime?.providerKey ?? runtimeUnavailableLabel}</dd></div>
            <div><dt>Model key</dt><dd>{runtime?.modelKey ?? runtimeUnavailableLabel}</dd></div>
            <div><dt>Runtime model</dt><dd>{newTurnModel}</dd></div>
            <div><dt>Data boundary</dt><dd>{runtime?.dataBoundary ?? runtimeUnavailableLabel}</dd></div>
            <div><dt>Output limit</dt><dd>{runtime ? <>{runtime.maximumOutputTokens.toLocaleString()} tokens</> : runtimeUnavailableLabel}</dd></div>
            <div><dt>Cost</dt><dd>No provider token charge</dd></div>
            <div><dt>Availability</dt><dd>Checked when you execute a request</dd></div>
            <div><dt>Safety policy</dt><dd>{runtime
              ? (runtime.executionPermittedByPolicy && !runtime.killSwitchEngaged ? "Execution requires approval" : "Execution paused")
              : (initialLoading || refreshing ? "Loading…" : "Unavailable. Refresh local chats.")}</dd></div>
          </dl>
          <p className={styles.boundaryNote}>
            {brainModeReady
              ? "Earlier messages go to the local model only when you choose conversation context."
              : "Earlier messages are included only when you explicitly choose conversation context. Streaming, cloud fallback, retry, and model substitution are unavailable."}
          </p>
          <Link href={EXPERT_REVIEW_PATH}>Manage ChatGPT review accounts</Link>
        </div>
      </details>
    </section>
  );
}
