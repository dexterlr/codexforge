"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent, type KeyboardEvent } from "react";
import {
  buildJarvisChatClientIdempotencyKey,
  createJarvisChatConversation,
  fetchJarvisChatConversation,
  JarvisChatApiError,
} from "@/lib/codexforge/jarvis-chat/jarvis-chat-api-client";
import { JARVIS_CHAT_MAX_USER_MESSAGE_CHARACTERS } from "@/lib/codexforge/jarvis-chat/jarvis-chat-policy";
import { JarvisNewTurnModel } from "@/lib/codexforge/jarvis-chat/components/JarvisNewTurnModel";
import { useJarvisWorkReply } from "@/lib/codexforge/jarvis-chat/components/useJarvisWorkReply";
import { RecentConversations } from "./RecentConversations";
import type { JarvisChatConversation } from "@/lib/codexforge/jarvis-chat/jarvis-chat-types";
import type { GmailMessageSource } from "@/lib/codexforge/work-email/work-email-types";
import { parseEmailDraftForDisplay } from "./work-email-draft";
import { WorkEmailPanel, type WorkEmailView } from "./WorkEmailPanel";
import styles from "./WorkAssistant.module.css";

const JarvisChatPanel = dynamic(
  () => import("@/lib/codexforge/jarvis-chat/components/JarvisChatPanel").then((module) => module.JarvisChatPanel),
  { ssr: false, loading: () => <p role="status">Opening conversation…</p> },
);

const tasks = {
  question: {
    title: "Ask a question",
    hint: "Understand a topic",
    example: "What is the difference between a project milestone and a deliverable? Give me a simple example.",
    label: "Your question",
    placeholder: "What would you like help understanding?",
    instruction: "",
  },
  plan: {
    title: "Plan a task",
    hint: "Break a goal into steps",
    example: "Prepare a 15-minute project kickoff for a three-person team. Give me a timed agenda and one clear follow-up.",
    label: "What are you working toward?",
    placeholder: "Describe the goal, deadline, and any constraints.",
    instruction: "Break this task into steps and suggest what to do first.",
  },
  message: {
    title: "Draft a message",
    hint: "Find the right words",
    example: "Write a friendly note asking my team to send their agenda items by Thursday. Keep it under 60 words.",
    label: "Who are you writing to?",
    placeholder: "Describe the audience, the key points, and the tone you want.",
    instruction: "Draft a message using these details.",
  },
  notes: {
    title: "Summarize notes",
    hint: "Pull out the essentials",
    example: "Monday check-in: We chose the shorter onboarding flow. Lee will update the prototype by Thursday. We still need to pick a date for user testing.",
    label: "Your notes",
    placeholder: "Paste the notes you want Jarvis to summarize.",
    instruction: "Summarize these notes. List any decisions and next steps mentioned.",
  },
} as const;

type Task = keyof typeof tasks;
const taskKeys = Object.keys(tasks) as Task[];
const notesDraftKey = "work-assistant.unsent-notes.v1";

function readNotesDraft(): { text: string; active: boolean; saveKey?: string } | null {
  const raw = sessionStorage.getItem(notesDraftKey);
  if (!raw) return null;
  const saved = JSON.parse(raw);
  if (typeof saved?.text !== "string" || typeof saved.active !== "boolean") return null;
  return { text: saved.text, active: saved.active, saveKey: typeof saved.saveKey === "string" ? saved.saveKey : undefined };
}

export function WorkAssistant({ conversationId, emailView }: { conversationId: string | null; emailView?: WorkEmailView }) {
  const router = useRouter();
  const [navigating, startTransition] = useTransition();
  const [task, setActiveTask] = useState<Task>("question");
  const [recoveryAvailable, setRecoveryAvailable] = useState(true);
  const [notesSaveKey, setNotesSaveKey] = useState<string>();
  const [historyRevision, setHistoryRevision] = useState(0);
  const [drafts, setDrafts] = useState<Record<Task, string>>({
    question: "",
    plan: "",
    message: "",
    notes: "",
  });
  const [opening, setOpening] = useState(false);
  const { activity, replyToSavedTurn } = useJarvisWorkReply();
  const pendingEmail = useRef<{ source: GmailMessageSource; excerpt: string; chat: string | null } | null>(null);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const current = tasks[task];
  const draft = drafts[task];
  const taskInstruction = current.instruction ? "\n\n" + current.instruction : "";
  const limit = JARVIS_CHAT_MAX_USER_MESSAGE_CHARACTERS - taskInstruction.length;
  const excess = draft.length - limit;
  const locked = opening || navigating || Boolean(activity?.pending);
  const canSubmit = Boolean(draft.trim()) && excess <= 0 && !locked;

  useEffect(() => {
    if (conversationId !== null) return;
    try {
      const saved = readNotesDraft();
      if (saved) {
        setNotesSaveKey(saved.saveKey);
        setDrafts((earlier) => ({ ...earlier, notes: saved.text }));
        if (saved.active) setActiveTask("notes");
      }
    } catch {
      setRecoveryAvailable(false);
    }
  }, [conversationId]);

  function rememberNotes(text: string, active: boolean, saveKey?: string) {
    setNotesSaveKey(saveKey);
    try {
      if (text.trim()) sessionStorage.setItem(notesDraftKey, JSON.stringify({ text, active, saveKey }));
      else sessionStorage.removeItem(notesDraftKey);
      setRecoveryAvailable(true);
    } catch {
      setRecoveryAvailable(false);
    }
  }

  function setTask(next: Task) {
    if (drafts.notes) rememberNotes(drafts.notes, next === "notes", notesSaveKey);
    setActiveTask(next);
  }

  function updateDraft(text: string) {
    setDrafts((earlier) => ({ ...earlier, [task]: text }));
    if (task === "notes") rememberNotes(text, true, text.trim() === draft.trim() ? notesSaveKey : undefined);
    setError("");
  }

  function stageEmail(text: string, source?: GmailMessageSource) {
    const excerpt = parseEmailDraftForDisplay(text)?.source;
    pendingEmail.current = source && excerpt ? { source, excerpt, chat: conversationId } : null;
  }

  function sourceForDraft(text: string) {
    const pending = pendingEmail.current;
    return pending && pending.chat === conversationId && parseEmailDraftForDisplay(text)?.source === pending.excerpt
      ? pending.source : undefined;
  }

  function replyToWorkTurn(record: JarvisChatConversation) {
    pendingEmail.current = null;
    return replyToSavedTurn(record);
  }

  function insertExample() {
    if (draft.length || locked) return;
    updateDraft(current.example);
    editor.current?.focus();
  }

  function handleEditorKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (canSubmit) event.currentTarget.form?.requestSubmit();
    }
  }

  async function startChat(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !canSubmit) return;
    submitting.current = true;
    setOpening(true);
    setError("");
    const startUrl = window.location.href;
    try {
      const message = draft.trim() + taskInstruction;
      const gmailSource = task === "question" ? sourceForDraft(message) : undefined;
      let saveKey: string | undefined;
      if (task === "notes") {
        saveKey = notesSaveKey ?? buildJarvisChatClientIdempotencyKey();
        rememberNotes(draft, true, saveKey);
      }
      const result = await createJarvisChatConversation({ message, ...(gmailSource && { gmailSource }) }, saveKey);
      // A replay returns the original creation revision, even if the user already continued that chat.
      const replayingNotes = task === "notes" && result.replayed;
      const savedChat = replayingNotes ? await fetchJarvisChatConversation(result.conversation.conversationId) : result.conversation;
      if (!replayingNotes || (savedChat.currentTurnId === result.conversation.currentTurnId &&
          (savedChat.state === "awaiting_approval" || savedChat.state === "approved"))) {
        void replyToWorkTurn(savedChat);
      }
      if (window.location.href !== startUrl) return;
      if (task === "notes") rememberNotes("", false);
      setDrafts((earlier) => ({ ...earlier, [task]: "" }));
      startTransition(() => {
        router.push(`/work-assistant?conversation=${encodeURIComponent(result.conversation.conversationId)}`);
      });
    } catch (caught) {
      if (task === "notes") setHistoryRevision(revision => revision + 1);
      const fallback = task === "notes"
        ? "Couldn’t confirm the save. Your notes are still here."
        : "Couldn’t open the chat. Your draft is still here. Try again.";
      setError(caught instanceof JarvisChatApiError ? caught.message : fallback);
    } finally {
      submitting.current = false;
      setOpening(false);
    }
  }

  if (conversationId !== null) {
    return (
      <>
        <header className={`${styles.hero} ${styles.chatHero}`}>
          <h1>Work <em>Assistant</em></h1>
        </header>
        <JarvisChatPanel
          key={conversationId}
          workConversationId={conversationId}
          workReply={activity}
          onWorkReply={replyToWorkTurn}
          getWorkEmailSource={sourceForDraft}
          onNewWorkChat={() => router.push("/work-assistant")}
          renderWorkTools={(composer) => <WorkEmailPanel conversationId={conversationId} initialView={emailView} {...composer}
            onPrepare={(text, source) => { stageEmail(text, source); composer.onPrepare(text); }} />}
        />
      </>
    );
  }

  return (
    <>
      <header className={styles.hero}>
        <h1>Work <em>Assistant</em></h1>
        <p>Plan your next task, draft a message, or make sense of your notes with Jarvis.</p>
      </header>
      <WorkEmailPanel
        conversationId={null}
        initialView={emailView}
        hasDraft={Boolean(drafts.question)}
        unavailable={locked}
        onPrepare={(text, source) => {
          stageEmail(text, source);
          setDrafts((earlier) => ({ ...earlier, question: text }));
          setTask("question");
          setError("");
          globalThis.requestAnimationFrame(() => editor.current?.focus());
        }}
      />
      <fieldset className={styles.taskList} disabled={locked}>
        <legend>What would you like to do?</legend>
        <div className={styles.choices}>
          {taskKeys.map((key) => (
            <label key={key} className={styles.choice} data-task={key}>
              <input
                type="radio"
                name="work-task"
                value={key}
                checked={key === task}
                onChange={() => {
                  setTask(key);
                  setError("");
                }}
              />
              <span aria-hidden="true" className={styles.iconTile}><i className={styles.glyph} /></span>
              <span className={styles.choiceTitle}>{tasks[key].title}</span>
              <span className={styles.choiceHint}>{tasks[key].hint}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className={styles.workArea}>
        <form className={styles.composer} onSubmit={startChat} aria-label="Start a Jarvis conversation">
          <div className={styles.editorHeading}>
            <label className={styles.promptLabel} htmlFor="work-assistant-draft">{current.label}</label>
            {draft.length === 0 && (
              <button type="button" className={styles.example} onClick={insertExample} disabled={locked}>
                Use an example
              </button>
            )}
            {task === "notes" && draft.length > 0 && (
              <button type="button" className={styles.example} disabled={locked} onClick={() => {
                updateDraft("");
                editor.current?.focus();
              }}>
                Discard draft
              </button>
            )}
          </div>
          <div className={styles.editor}>
            <textarea
              id="work-assistant-draft"
              data-task={task}
              ref={editor}
              rows={4}
              value={draft}
              disabled={locked}
              placeholder={current.placeholder}
              aria-invalid={excess > 0}
              aria-describedby={current.instruction ? "work-instruction work-count" : "work-count"}
              onKeyDown={handleEditorKey}
              onChange={(event) => updateDraft(event.target.value)}
            />
            <span className={styles.count} id="work-count">
              {excess > 0
                ? <strong className={styles.error}>Shorten your draft by {excess} {excess === 1 ? "character" : "characters"}.</strong>
                : `${draft.length} / ${limit} characters`}
            </span>
            {current.instruction && <p id="work-instruction" className={styles.instruction}>
              {task === "notes" ? "Jarvis will summarize decisions and next steps." : current.instruction}
              {task === "notes" && <span className={styles.noteRecovery}>
                {recoveryAvailable ? "Unsent notes stay in this tab when you refresh." : "Draft recovery is unavailable in this tab."}
              </span>}
              {task === "notes" && notesSaveKey && !locked && <strong className={styles.noteRecovery}>
                Choose Send again to resume this save. Edited notes start a new chat when you send them.
              </strong>}
            </p>}
          </div>
          {error && <p className={styles.error} role="alert">{error}</p>}
          <div className={styles.actions}>
            <div className={styles.actionHelp}>
              <JarvisNewTurnModel className={styles.actionModel} />
              <p>Send starts a local reply. Shift+Enter adds a new line.</p>
            </div>
            <button type="submit" className={styles.submit} disabled={!canSubmit}>
              Send
            </button>
          </div>
          <span className={styles.srOnly} role="status">{locked ? "Starting your conversation." : ""}</span>
        </form>
        <RecentConversations disabled={locked} refreshRevision={historyRevision} />
      </div>
    </>
  );
}
