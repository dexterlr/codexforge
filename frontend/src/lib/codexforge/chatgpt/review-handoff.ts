import { REVIEW_EVIDENCE_LIMIT, REVIEW_QUESTION_LIMIT } from "./expert-review";

export const EXPERT_REVIEW_PATH = "/jarvis-chatbot/review";
const questionKey = "jarvis.expert-review.question";
const signInDraftKey = "jarvis.expert-review.sign-in-draft";
const questionLifetime = 5 * 60 * 1000;
const signInDraftLifetime = 15 * 60 * 1000;

type SignInDraft = Readonly<{ question: string; evidence: string; previewed: boolean }>;

function store(key: string, value: object, lifetime: number): boolean {
  try {
    window.sessionStorage.setItem(key, JSON.stringify({ ...value, expiresAt: Date.now() + lifetime }));
    return true;
  } catch {
    return false;
  }
}

function take(key: string): Record<string, unknown> | null {
  try {
    const raw = window.sessionStorage.getItem(key);
    window.sessionStorage.removeItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw);
    return value && typeof value === "object" && typeof value.expiresAt === "number" && value.expiresAt > Date.now()
      ? value : null;
  } catch {
    return null;
  }
}

export function storeExpertReviewQuestion(question: string): boolean {
  if (!question.trim() || question.length > REVIEW_QUESTION_LIMIT) return false;
  return store(questionKey, { question }, questionLifetime);
}

export function takeExpertReviewQuestion(): string {
  const question = take(questionKey)?.question;
  return typeof question === "string" && question.trim() && question.length <= REVIEW_QUESTION_LIMIT ? question : "";
}

export function storeExpertReviewSignInDraft(draft: SignInDraft): boolean {
  if (draft.question.length > REVIEW_QUESTION_LIMIT || draft.evidence.length > REVIEW_EVIDENCE_LIMIT) return false;
  return store(signInDraftKey, draft, signInDraftLifetime);
}

export function takeExpertReviewSignInDraft(): SignInDraft | null {
  const draft = take(signInDraftKey);
  if (!draft || typeof draft.question !== "string" || draft.question.length > REVIEW_QUESTION_LIMIT ||
    typeof draft.evidence !== "string" || draft.evidence.length > REVIEW_EVIDENCE_LIMIT ||
    typeof draft.previewed !== "boolean") return null;
  return { question: draft.question, evidence: draft.evidence, previewed: draft.previewed && Boolean(draft.question.trim()) };
}

export function clearExpertReviewSignInDraft() {
  try {
    window.sessionStorage.removeItem(signInDraftKey);
  } catch {
    // Session storage can be unavailable in this tab.
  }
}
