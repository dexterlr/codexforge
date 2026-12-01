import "server-only";
import { ExpertReviewError, REVIEW_INSTRUCTIONS, reviewModelPattern, type ExpertReviewRequest, type ExpertReviewResult } from "./expert-review";

const origin = "https://api.openai.com/v1";
const protocolError = () => new ExpertReviewError(502, "incomplete_review", "OpenAI did not return a complete review.");

async function* readBody(response: Response, limit: number) {
  if (!response.body) throw protocolError();
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let count = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      count += value.byteLength;
      if (count > limit) throw protocolError();
      yield decoder.decode(value, { stream: true });
    }
    yield decoder.decode();
  } finally {
    await reader.cancel().catch(() => { });
    reader.releaseLock();
  }
}

async function readJson(response: Response, limit: number) {
  let data = "";
  for await (const chunk of readBody(response, limit)) data += chunk;
  return JSON.parse(data);
}

async function checkResponse(response: Response) {
  if (response.ok) return;
  const body = await readJson(response, 16_384).catch(() => null);
  const code = body?.error?.code;
  if (response.status === 429) throw new ExpertReviewError(429, "review_limit", "This account reached a usage limit. Check ChatGPT Settings → Usage.");
  if (response.status === 401 || response.status === 403) throw new ExpertReviewError(response.status, "review_permission",
    code === "subscription_sharing_user_not_eligible" ? "This account or workspace is ineligible for ChatGPT plan usage." : "Check this account’s sign-in and ChatGPT plan permissions.");
  throw new ExpertReviewError(502, "review_provider_error", "OpenAI could not complete this request.");
}

export async function listReviewModels(token: string, fetcher = fetch): Promise<{ id: string; label: string }[]> {
  const response = await fetcher(origin + "/models", {
    headers: { Authorization: "Bearer " + token },
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15_000)
  });
  await checkResponse(response);
  const body = await readJson(response, 1024 * 1024);
  if (!Array.isArray(body?.models)) throw protocolError();
  const models: { id: string; label: string }[] = [];
  for (const item of body.models) {
    if (item?.visibility === "list" && typeof item.slug === "string" && reviewModelPattern.test(item.slug) &&
      typeof item.display_name === "string" && item.display_name.length <= 160 && item.display_name.trim() &&
      !models.some(model => model.id === item.slug)) models.push({ id: item.slug, label: item.display_name });
  }
  return models;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export async function requestExpertReview(request: ExpertReviewRequest, token: string, fetcher = fetch): Promise<ExpertReviewResult> {
  const response = await fetcher(origin + "/responses", {
    method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(120_000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({
      model: request.model, store: false, stream: true, instructions: REVIEW_INSTRUCTIONS,
      input: [{ role: "user", content: JSON.stringify({ question: request.question, evidence: request.evidence }) }]
    }),
  });
  await checkResponse(response);
  if (!response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream")) throw protocolError();
  let buffer = "", text = "";
  let inputTokens: number | null = null, outputTokens: number | null = null;
  let complete = false;
  function handle(frame: string) {
    const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).replace(/^ /, "")).join("\n");
    if (!data || data === "[DONE]") return;
    const event = JSON.parse(data);
    if (complete || !event || ["error", "response.failed", "response.incomplete"].includes(event.type)) throw protocolError();
    if (event.type === "response.output_text.delta") {
      if (typeof event.delta !== "string") throw protocolError();
      text += event.delta;
      if (text.length > 16000) throw protocolError();
    }
    if (event.type === "response.completed") {
      if (event.response?.status !== "completed" || !text.trim()) throw protocolError();
      complete = true;
      inputTokens = count(event.response.usage?.input_tokens);
      outputTokens = count(event.response.usage?.output_tokens);
    }
  }
  for await (const chunk of readBody(response, 2 * 1024 * 1024)) {
    buffer += chunk;
    let split;
    while ((split = /\r?\n\r?\n/.exec(buffer))) {
      handle(buffer.slice(0, split.index));
      buffer = buffer.slice(split.index + split[0].length);
    }
  }
  if (buffer.trim()) handle(buffer);
  if (!complete) throw protocolError();
  return { id: request.requestId, model: request.model, text: text.trim(), inputTokens, outputTokens };
}
