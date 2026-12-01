import "server-only";
import { createHash } from "node:crypto";
import { lookupBrainRouteMemory, rememberBrainTeacherMethod } from "../brain/learning/brain-route-memory.server";
import { halfOpenTask } from "../brain/learning/brain-teacher-method.server";
import { JarvisChatPolicyError } from "../jarvis-chat/jarvis-chat-policy";
import { readPrivateAlphaKillSwitchState } from "../private-alpha/private-alpha-kill-switch.server";
import { containsPrivateAlphaSecretLikeContent } from "../private-alpha/private-alpha-validation";
import { getActiveChatGPTReviewAccess } from "./accounts.server";
import type { BrainChatDecision, BrainChatTurn } from "./brain-chat-routing";
import type { BrainTeacherReason } from "./brain-teacher-policy";
import { readBrainTeacherConsultation, runBrainTeacherConsultation } from "./brain-teacher-policy.server";
import { ExpertReviewError, type ExpertReviewRequest, type ExpertReviewResult } from "./expert-review";
import { listReviewModels, requestExpertReview } from "./review-provider.server";
import { runExpertReviewOnce } from "./review-receipts.server";

type Recall = {
  answer: string | null;
  guidance: string;
  evidenceKey: string;
  weakness?: { subject: string; description: string };
};

type Dependencies = {
  lookup: (question: string) => Promise<Recall>;
  consult: typeof runBrainTeacherConsultation;
  prior: typeof readBrainTeacherConsultation;
  generate: (profileId: string, turnKey: string, brief: string) => Promise<ExpertReviewResult>;
  remember: typeof rememberBrainTeacherMethod;
};

const local = (reason: string, guidance = ""): BrainChatDecision => ({
  route: "local", reason, answer: null, guidance, teacherModel: null, inputTokens: 0, outputTokens: 0
});

function quotedGuidance(text: string) {
  return text.slice(0, 1600).replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, " ").trim();
}

// Only these task descriptions can leave the PC. A question, account identifier,
// memory excerpt or earlier turn cannot be interpolated into a consultation.
const methods = [
  { match: /\b(reserve|reserved|spendable|ring.?fenced)\b/i,
    brief: "Distinguish closing cash from spendable cash when buying whole units subject to a reserve and a one-time fee. Include the zero-purchase boundary." },
  { match: /\b(csv|jsonl|tsv|delimiter|quoted field|parser)\b/i,
    brief: "Check a delimited-record parser for quoting, embedded delimiters and empty final fields. Explain how to make an independent round-trip check." },
  { match: /\b(schedule|scheduling|overlap|dependencies|deadline)\b/i,
    brief: "Validate a schedule with dependencies, resource limits and time boundaries. Give a method for detecting an infeasible result." },
  { match: /\b(recall|evidence|citations?|provenance|duplicate reports?|superseded)\b/i,
    brief: "Determine which source-backed decision is current while distinguishing repeated reports from independent checks. Explain how to verify attribution." },
  { match: /\b(tokens?|context window|prompt caching|model routing)\b/i,
    brief: "Reduce tokens in a local-first model workflow while preserving correctness. Give a controlled comparison with a check for quality regressions." },
  { match: /\b(rounding|percentages?|arithmetic|denominator|conversion)\b/i,
    brief: "Check a numeric calculation for incorrect units, denominator and rounding. Give an independent invariant and a boundary case." }
];

function consultationBrief(question: string, memory: Recall) {
  const reportedFailure = /\b(?:failed (?:the |a |my |its |our )?(?:check|test|validation)|(?:test|check|validation) (?:has |still )?failed|(?:solver|model|calculation) (?:was wrong|got .{1,30} wrong|returned (?:an? )?(?:wrong|incorrect)))\b/i;
  if (!memory.weakness && !reportedFailure.test(question)) return;
  if (halfOpenTask(question)) {
    return "Find the overlap predicate for two nonempty half-open intervals a and b. Write the first line as 'Method: overlap iff [comparison] and [comparison]' using a.start, a.end, b.start, b.end and comparison signs. On the next line give one boundary test prefixed 'Check:'.";
  }
  const subject = memory.weakness?.subject ?? question;
  return methods.find(method => method.match.test(subject))?.brief
    ?? methods.find(method => method.match.test(question))?.brief;
}

// An explicit request to stay on-device takes precedence over the account's opt-in.
const localInstructions = [
  /\b(?:local[- ]only|offline[- ]only|(?:stay|work|run|remain) offline|keep (?:it |this )?(?:local|private|offline))\b/i,
  /\b(?:do|answer|process|run|handle) (?:it|this|this (?:request|question|task)) (?:entirely )?offline\b/i,
  /\b(?:only (?:use|ask)|(?:use|ask) (?:only|just)) (?:the |a |my |our )?local (?:model|ai|assistant)\b/i,
  /\b(?:use|ask) (?:the |a |my |our )?local (?:model|ai|assistant) only\b/i,
  /\b(?:keep|process|run) (?:this|it|everything|this (?:request|turn|question)) on (?:this|my|our|the) (?:pc|device|computer|machine)\b/i,
  /\b(?:no|without(?: using| asking| calling| consulting| contacting)?) (?:(?:any|the|an?) )?(?:chatgpt|gpt|cloud|outside help|internet|external (?:providers?|models?|services?|help))\b/i,
  /\b(?:do not|don't|never) (?:send|share|consult|go online|(?:ask|call|use|contact) (?:(?:any|the|an?) )?(?:chatgpt|gpt|cloud|internet|external (?:providers?|models?|services?)))\b/i,
];

function requiresLocalContext(turn: BrainChatTurn) {
  const question = turn.question.replaceAll("’", "'").replace(/\s+/gu, " ");
  return turn.localOnly || containsPrivateAlphaSecretLikeContent(turn.question)
    || localInstructions.some(pattern => pattern.test(question))
    || (turn.hasConversationContext && /\b(?:as (?:above|before)|the (?:previous|attached) (?:file|reply|message)|that (?:answer|result)|try again)\b/i.test(turn.question));
}

function asksForMissingFacts(question: string) {
  return /\bwhat did (?:i|we) (?:say|set|choose)\b/i.test(question)
    || /\bwhat (?:was|is) (?:my|our) (?:deadline|opening balance|budget|reserve|fee|start time)\b/i.test(question)
    || /\b(?:haven['’]t|have not|didn['’]t|did not) (?:give|given|supply|supplied|specify|specified) (?:the|a|any) (?:inputs?|amounts?|times?|data)\b/i.test(question);
}

function fallback(reason: BrainTeacherReason): BrainChatDecision {
  const explanations: Partial<Record<BrainTeacherReason, string>> = {
    disabled: "Automatic ChatGPT help is off for this account.",
    disconnected: "There is no connected ChatGPT account available for automatic help.",
    account_changed: "The selected ChatGPT account changed.",
    daily_limit: "The daily ChatGPT allowance has been used.",
    provider_limit: "The selected account reached its ChatGPT usage limit.",
    pending: "A consultation for this turn is already pending.",
    failed: "The consultation failed.",
    uncertain: "The earlier consultation could not be confirmed."
  };
  const decision = local((explanations[reason] ?? "Automatic ChatGPT help is unavailable.") + " Continuing with the local model.");
  if (["disabled", "disconnected", "daily_limit", "invalid_turn"].includes(reason)) return decision;
  return { ...decision, inputTokens: null, outputTokens: null };
}

// The policy owns the durable account/budget claim. Bind the provider receipt
// to the same account and turn so an interrupted submission cannot be re-billed.
function receiptId(profileId: string, turnKey: string) {
  const bytes = createHash("sha256").update(JSON.stringify(["jarvis-brain-v1", profileId, turnKey])).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.toString("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

async function requireExecution() {
  if ((await readPrivateAlphaKillSwitchState()).killSwitchEngaged) {
    throw new ExpertReviewError(409, "execution_paused", "Jarvis execution is paused.");
  }
}

async function generate(profileId: string, turnKey: string, brief: string) {
  await requireExecution();
  const access = await getActiveChatGPTReviewAccess(profileId);
  const [model] = await listReviewModels(access.accessToken);
  if (!model) throw new ExpertReviewError(409, "model_unavailable", "The selected account has no available review model.");
  const request: ExpertReviewRequest = {
    action: "review", confirmed: true, profileId, model: model.id, requestId: receiptId(profileId, turnKey),
    question: "Teach a reusable method for this task. Answer in two short parts, Method and Check. Give one check that would disprove a wrong answer. Use at most 100 words.",
    evidence: brief
  };
  return runExpertReviewOnce(request, async () => {
    await requireExecution();
    const selected = await getActiveChatGPTReviewAccess(profileId);
    return requestExpertReview(request, selected.accessToken);
  });
}

const dependencies: Dependencies = { lookup: lookupBrainRouteMemory, consult: runBrainTeacherConsultation,
  prior: readBrainTeacherConsultation, generate, remember: rememberBrainTeacherMethod };

function consultationDecision(consultation: Awaited<ReturnType<typeof runBrainTeacherConsultation>>): BrainChatDecision {
  if (consultation.reason === "pending") {
    throw new JarvisChatPolicyError(409, "brain_consultation_pending", "This consultation is still running. Retry this same turn to recover its result.");
  }
  const review = consultation.result;
  if (!review) return fallback(consultation.reason);
  const guidance = containsPrivateAlphaSecretLikeContent(review.text) ? "" : quotedGuidance(review.text);
  return {
    route: "teacher", reason: guidance ? "ChatGPT supplied a method for a reported difficulty. The local model will apply and check it."
      : "ChatGPT was consulted. The local model will continue without the unusable response.",
    answer: null, guidance, teacherModel: review.model, inputTokens: review.inputTokens, outputTokens: review.outputTokens
  };
}

export async function prepareBrainChatTurn(turn: BrainChatTurn, deps: Dependencies = dependencies): Promise<BrainChatDecision> {
  const localOnly = requiresLocalContext(turn);
  if (turn.recovering && !localOnly) {
    const prior = await deps.prior(turn.turnKey);
    if (prior) return consultationDecision(prior);
  }
  let memory: Recall;
  try {
    memory = await deps.lookup(turn.question);
  } catch {
    return local("Project memory is unavailable. The local model will handle this turn.");
  }
  if (memory.answer) {
    return { ...local("Brain answered locally using project evidence."), route: "memory", answer: memory.answer };
  }
  if (memory.guidance) return local("The local model has a checked project method for this question.", quotedGuidance(memory.guidance));
  if (localOnly) return local("This turn stays on this PC.");
  if (asksForMissingFacts(turn.question)) {
    return local("The question needs local context.", "Use the facts the user supplied. If the required detail is missing, ask for it.");
  }
  const brief = consultationBrief(turn.question, memory);
  if (!brief) return local("The local model can start this task without an outside consultation.");

  try {
    const consultation = await deps.consult(turn.turnKey, profileId => deps.generate(profileId, turn.turnKey, brief));
    const decision = consultationDecision(consultation);
    const review = consultation.result;
    if (review && decision.guidance && consultation.profileId && consultation.reason === "completed") {
      // The account and consent have been rechecked after inference. Storage
      // failure can leave a method provisional, but must not retry inference.
      try {
        await deps.remember({ question: turn.question, method: review.text,
          receiptId: consultation.profileId + "/" + review.id, evidenceKey: memory.evidenceKey });
      } catch { /* The method can still be checked for this turn. */ }
    }
    return decision;
  } catch (error) {
    if (error instanceof JarvisChatPolicyError) throw error;
    return { ...local("The consultation could not be confirmed. Continuing with the local model."), inputTokens: null, outputTokens: null };
  }
}
