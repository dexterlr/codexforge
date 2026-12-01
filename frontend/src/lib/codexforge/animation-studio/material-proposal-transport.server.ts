import "server-only";

import crypto from "node:crypto";
import {
  parseMaterialProposalModelResponse,
  validateMaterialProposalSemantics,
  type MaterialProposalModelResponse,
} from "./material-proposal-contract";
import * as policy from "../../../../scripts/animation-studio-local-ai.cjs";
import { parseStudioChatModelResponse, type StudioChatModelInput, type StudioChatModelResponse } from "./studio-chat-model-contract";
import { getProductionPlanValidationDiagnostic, parseSourceBreakdownModelResponse, validateProductionPlanModelInput, type ProductionPlanModelInput, type ProductionPlanValidationDiagnostic } from "./production-plan-contract";
import type { SourceBreakdownResponse } from "./production-plan-breakdown";
import { parseScenePlanResponse, scenePlanResponseSchema, validateScenePlanInput, type ScenePlanInput, type ScenePlanResponse } from "./scene-plan-contract";
import { prepareSceneTreatment, parseSceneTreatmentResponse, sceneTreatmentResponseSchema, type SceneTreatmentInput } from "./scene-plan-treatment";
import { hashJarvisChatCanonicalJson } from "../jarvis-chat/jarvis-chat-crypto";
import { admitMaterialProposalRequest, completeMaterialProposalRequest, markMaterialProposalDispatch,
  MaterialProposalPolicyError, readMaterialProposalPolicyStatus, retainMaterialProposalUnresolved,
  type MaterialProposalLocalConfiguration, type MaterialProposalPolicyStatus, type ScenePlanLocalConfiguration, type SceneTreatmentLocalConfiguration } from "./material-proposal-ledger.server";
export type { MaterialProposalLocalConfiguration } from "./material-proposal-ledger.server";
export type { StudioChatModelInput, StudioChatModelResponse } from "./studio-chat-model-contract";
export type { ProductionPlanModelInput, ProductionPlanModelResponse } from "./production-plan-contract";

export type MaterialProposalInferenceInput = Readonly<{
  context: Readonly<{ sourceRef: string; sourceVersion: number; materialName: string; currentColourHex: string }>;
  instruction: string;
  requestId: string;
  signal?: AbortSignal;
}>;
export type MaterialProposalInferenceResult = Readonly<{
  response: MaterialProposalModelResponse;
  provenance: Readonly<{ adapterId: string; model: string; modelDigest: string; requestDigest: string; responseDigest: string }>;
}>;
type WireReply = Readonly<{ statusCode: number; body: string; responseBytes: number }>;
type WireOperation = "tags" | "proposal" | "conversation" | "production-plan" | "scene-plan" | "scene-treatment";
type WireRequest = (input: { operation: WireOperation; body: string | null; signal: AbortSignal | undefined }) => Promise<WireReply>;
type Capability = Readonly<{ configuration: MaterialProposalLocalConfiguration; request: WireRequest }>;
const ADAPTER = "studio-material-colour-ollama-v1";
const CONVERSATION_ADAPTER = "studio-project-conversation-ollama-v1";
const PRODUCTION_PLAN_ADAPTER = "studio-project-creative-plan-ollama-v2";
export type StudioChatModelResult = Readonly<{ response: StudioChatModelResponse; provenance: MaterialProposalInferenceResult["provenance"] }>;
export type ProductionPlanModelResult = Readonly<{ response: SourceBreakdownResponse; provenance: MaterialProposalInferenceResult["provenance"] }>;
export type ScenePlanTokenUsage = Readonly<{ promptTokens: number; outputTokens: number; contextTokens: number; outputLimit: number }>;
export type ScenePlanInferenceInput = Readonly<{ input: ScenePlanInput; requestId: string; signal?: AbortSignal }>;
export type ScenePlanModelResult = Readonly<{ response: ScenePlanResponse; provenance: MaterialProposalInferenceResult["provenance"]; usage: ScenePlanTokenUsage }>;
const hash = (value: string) => crypto.createHash("sha256").update(value, "utf8").digest("hex");

type AttemptIssue = Readonly<{
  stage: "dispatch" | "transport" | "envelope" | "validation" | "accounting";
  reason: "dispatch_failed" | "cancelled" | "timeout" | "response_too_large" | "transport_unavailable" | "http_status" | "malformed_json" | "wrong_type" | "model_mismatch" | "completion_unconfirmed" | "assistant_role" | "tool_calls" | "validation_rejected" | "outcome_unresolved";
  path: "$" | "$.model" | "$.done" | "$.done_reason" | "$.message" | "$.message.role" | "$.message.content" | "$.message.tool_calls" | "$.tool_calls";
  expectedType?: "object" | "string";
  observedType?: "null" | "array" | "object" | "string" | "number" | "boolean" | "undefined" | "other";
  limit?: number;
  unit?: "utf8-bytes";
}>;
type AttemptCompletion = Readonly<{
  httpComplete: true;
  statusCode?: number;
  responseBytes?: number;
  modelMatch?: boolean;
  done?: "true" | "false" | "other" | "missing";
  doneReason?: "stop" | "length" | "other" | "missing";
}>;
export type ProductionPlanAttemptDiagnostic = Readonly<AttemptIssue & {
  format: "studio-production-plan-attempt-diagnostic-v1";
  requestId: string;
  attemptSequence: number;
  requestDigest: string;
  completion?: AttemptCompletion;
  validation?: ProductionPlanValidationDiagnostic;
}>;
const productionPlanAttemptDiagnostics = new WeakMap<object, ProductionPlanAttemptDiagnostic>();

/** Internal evidence only. Never trust a caller-supplied diagnostic property or expose model text. */
export function getProductionPlanAttemptDiagnostic(error: unknown): ProductionPlanAttemptDiagnostic | null {
  return error !== null && typeof error === "object" ? productionPlanAttemptDiagnostics.get(error) ?? null : null;
}
function retainProductionPlanAttemptDiagnostic(error: unknown, diagnostic: ProductionPlanAttemptDiagnostic): void {
  if (error === null || typeof error !== "object" || !/^[a-f0-9]{64}$/u.test(diagnostic.requestId) || !/^[a-f0-9]{64}$/u.test(diagnostic.requestDigest)
    || !Number.isSafeInteger(diagnostic.attemptSequence) || diagnostic.attemptSequence < 1 || Buffer.byteLength(JSON.stringify(diagnostic), "utf8") > 1536) return;
  productionPlanAttemptDiagnostics.set(error, Object.freeze(diagnostic));
}
function diagnosticType(value: unknown): NonNullable<AttemptIssue["observedType"]> {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  const kind = typeof value;
  return kind === "object" || kind === "string" || kind === "number" || kind === "boolean" || kind === "undefined" ? kind : "other";
}

export class MaterialProposalTransportError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.name = "MaterialProposalTransportError"; this.code = code; }
}
function unavailable(message: string): never { throw new MaterialProposalTransportError("local_ai_unavailable", message); }
function capability(): Capability {
  const value = (process as unknown as Record<symbol, Capability | undefined>)[policy.CAPABILITY];
  if (!value) return unavailable("Local AI is unavailable in this Studio runtime. No request or fallback was made.");
  policy.validateConfiguration(value.configuration);
  return value;
}
function sceneCapability(): Capability {
  const value = (process as unknown as Record<symbol, Capability | undefined>)[policy.SCENE_PLAN_CAPABILITY];
  if (!value) return unavailable("Scene planning is not enabled in this Studio runtime. No personal allowance or fallback was used.");
  validateSceneCapability(value);
  return value;
}
function validateSceneCapability(value: Capability): void {
  const configuration = policy.validateScenePlanConfiguration(value.configuration);
  if (configuration.sceneSchemaSha256 !== hash(JSON.stringify(scenePlanResponseSchema()))) unavailable("Scene planning configuration does not match the current source-bound response contract. Nothing was dispatched.");
}
function validateTreatmentCapability(value: Capability): void {
  const configuration = policy.validateSceneTreatmentConfiguration(value.configuration);
  if (configuration.treatmentSchemaSha256 !== hash(JSON.stringify(sceneTreatmentResponseSchema()))) unavailable("Treatment configuration differs from its source-bound response contract. Nothing was dispatched.");
}
function treatmentCapability(): Capability {
  const value = (process as unknown as Record<symbol, Capability | undefined>)[policy.SCENE_TREATMENT_CAPABILITY];
  if (!value) return unavailable("Optional AI treatment is not configured. Baseline and manual planning remain available; no personal allowance or fallback was used.");
  validateTreatmentCapability(value); return value;
}

function parseJson(reply: WireReply, rejected?: (issue: AttemptIssue) => void): Record<string, unknown> {
  if (reply.statusCode !== 200) {
    rejected?.({ stage: "envelope", reason: "http_status", path: "$" });
    throw new MaterialProposalTransportError("local_ai_http_error", `The local model returned HTTP ${reply.statusCode}. No redirect or retry was followed.`);
  }
  let value: unknown;
  try { value = JSON.parse(reply.body); } catch {
    rejected?.({ stage: "envelope", reason: "malformed_json", path: "$" });
    throw new MaterialProposalTransportError("local_ai_invalid_response", "The local model returned invalid JSON.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    rejected?.({ stage: "envelope", reason: "wrong_type", path: "$", expectedType: "object", observedType: diagnosticType(value) });
    throw new MaterialProposalTransportError("local_ai_invalid_response", "The local model response is not an object.");
  }
  return value as Record<string, unknown>;
}

function safeShape(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return value.length === 0 ? "empty-array" : "nonempty-array";
  return ["object", "string", "number", "boolean", "undefined"].includes(typeof value) ? typeof value : "other";
}
// Only fixed field names, booleans and shape enums leave this boundary: never raw model text or values.
function envelopeDiagnostic(envelope: Record<string, unknown>, model: string): string {
  const message = envelope.message && typeof envelope.message === "object" && !Array.isArray(envelope.message) ? envelope.message as Record<string, unknown> : null;
  return `model_match=${envelope.model === model}; terminal_done=${envelope.done === true}; stop_reason=${envelope.done_reason === "stop"}; message_type=${safeShape(envelope.message)}; assistant_role=${message?.role === "assistant"}; content_type=${safeShape(message?.content)}; message_tools=${message && Object.hasOwn(message, "tool_calls") ? safeShape(message.tool_calls) : "absent"}; envelope_tools=${Object.hasOwn(envelope, "tool_calls") ? safeShape(envelope.tool_calls) : "absent"}`;
}

async function send(selected: Capability, operation: WireOperation, body: string | null, signal?: AbortSignal): Promise<WireReply> {
  try { return await selected.request({ operation, body, signal }); }
  catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (signal?.aborted || code === "LOCAL_AI_CANCELLED") throw new MaterialProposalTransportError("local_ai_cancelled", "The local proposal request was cancelled. No retry was made.");
    if (code === "LOCAL_AI_TIMEOUT") throw new MaterialProposalTransportError("local_ai_timeout", "The local proposal request timed out. No retry was made.");
    if (code === "LOCAL_AI_OVERSIZED") throw new MaterialProposalTransportError("local_ai_output_too_large", "The local model response exceeded its size limit. No retry was made.");
    throw new MaterialProposalTransportError("local_ai_unavailable", "The selected local model could not be reached within the planning-only boundary. No fallback or retry was made.");
  }
}

async function verifyReady(selected: Capability, signal?: AbortSignal) {
  const response = parseJson(await send(selected, "tags", null, signal));
  if (!Array.isArray(response.models) || response.models.length > 256) return unavailable("The local model inventory is invalid.");
  const matches = response.models.filter(value => value && typeof value === "object" && (value.name === selected.configuration.model || value.model === selected.configuration.model));
  if (matches.length !== 1 || matches[0].digest !== selected.configuration.modelDigest) return unavailable("The selected installed local model is missing or its digest has changed.");
}

/** All local planning surfaces use this exact admission path and the SAME configured ledger. */
async function admittedRequest<T>(selected: Capability, input: { body: string; requestId: string; signal?: AbortSignal; operation: Exclude<WireOperation, "tags">; adapterId: string; parse: (text: string) => T }): Promise<{ response: T; provenance: MaterialProposalInferenceResult["provenance"]; usage?: ScenePlanTokenUsage }> {
  policy.validateConfiguration(selected.configuration);
    input.signal?.throwIfAborted();
    const body = input.body;
    const allowance = readMaterialProposalPolicyStatus(selected.configuration);
    if (allowance.state !== "ready") throw new MaterialProposalTransportError(allowance.state === "busy" ? "local_ai_busy" : allowance.state === "exhausted" ? "local_ai_budget_exhausted" : "local_ai_recovery_required", allowance.reason ?? "The planning allowance is unavailable.");
    await verifyReady(selected, input.signal);
    input.signal?.throwIfAborted();
    const requestDigest = hash(body);
    let lease;
    try { lease = admitMaterialProposalRequest(selected.configuration, input.requestId, requestDigest); }
    catch (error) { if (error instanceof MaterialProposalPolicyError) throw error; throw new MaterialProposalTransportError("local_ai_ledger_unavailable", "Planning admission could not be durably recorded. No model dispatch was made; recovery may be required."); }
    let confirmedCompletion = false, settling = false;
    const planningDiagnostic = input.operation === "production-plan" || input.operation === "scene-plan" || input.operation === "scene-treatment";
    let issue: AttemptIssue = { stage: "dispatch", reason: "dispatch_failed", path: "$" }, completion: AttemptCompletion | undefined;
    const diagnostic = (error: unknown): ProductionPlanAttemptDiagnostic | null => {
      if (!planningDiagnostic) return null;
      const validation = getProductionPlanValidationDiagnostic(error);
      const transportCode = error instanceof MaterialProposalTransportError ? error.code : "";
      const failure: AttemptIssue = issue.stage === "transport" ? { stage: "transport", path: "$", reason: transportCode === "local_ai_cancelled" ? "cancelled" : transportCode === "local_ai_timeout" ? "timeout" : transportCode === "local_ai_output_too_large" ? "response_too_large" : "transport_unavailable",
        ...(transportCode === "local_ai_output_too_large" ? { limit: 65536, unit: "utf8-bytes" as const } : {}) } : issue;
      return { format: "studio-production-plan-attempt-diagnostic-v1", requestId: lease.requestId, attemptSequence: lease.sequence, requestDigest,
        ...failure, ...(completion ? { completion } : {}), ...(validation ? { validation } : {}) };
    };
    try {
      if (input.signal?.aborted) {
        if (planningDiagnostic) issue = { stage: "dispatch", reason: "cancelled", path: "$" };
        settling = true; completeMaterialProposalRequest(lease, "cancelled-before-dispatch");
        throw new MaterialProposalTransportError("local_ai_cancelled", "The admitted request was cancelled before dispatch. Its attempt remains used; no retry was made.");
      }
      markMaterialProposalDispatch(lease);
      if (planningDiagnostic) issue = { stage: "transport", reason: "transport_unavailable", path: "$" };
      const wire = await send(selected, input.operation, body, input.signal);
      if (planningDiagnostic) completion = Object.freeze({ httpComplete: true,
        ...(Number.isInteger(wire.statusCode) && wire.statusCode >= 100 && wire.statusCode <= 999 ? { statusCode: wire.statusCode } : {}),
        ...(Number.isInteger(wire.responseBytes) && wire.responseBytes >= 0 && wire.responseBytes <= 65536 ? { responseBytes: wire.responseBytes } : {}) });
      // A complete HTTP body alone does not establish remote inference completion.
      // Require the selected model's explicit terminal envelope before releasing
      // ownership, even when its completed proposal later fails validation.
      const envelope = parseJson(wire, planningDiagnostic ? value => { issue = value; } : undefined);
      if (planningDiagnostic) completion = Object.freeze({ ...completion!, modelMatch: envelope.model === selected.configuration.model,
        done: !Object.hasOwn(envelope, "done") ? "missing" : envelope.done === true ? "true" : envelope.done === false ? "false" : "other",
        doneReason: !Object.hasOwn(envelope, "done_reason") ? "missing" : envelope.done_reason === "stop" ? "stop" : envelope.done_reason === "length" ? "length" : "other" });
      if (envelope.model !== selected.configuration.model || envelope.done !== true || envelope.done_reason !== "stop") {
        if (planningDiagnostic) issue = { stage: "envelope", reason: envelope.model !== selected.configuration.model ? "model_mismatch" : "completion_unconfirmed",
          path: envelope.model !== selected.configuration.model ? "$.model" : envelope.done !== true ? "$.done" : "$.done_reason" };
        throw new MaterialProposalTransportError("local_ai_invalid_response", `The selected local model's completion was not confirmed. Envelope check: ${envelopeDiagnostic(envelope, selected.configuration.model)}. The attempt remains used and new requests are blocked for recovery.`);
      }
      confirmedCompletion = true;
      let usage: ScenePlanTokenUsage | undefined;
      if (input.operation === "scene-plan" || input.operation === "scene-treatment") {
        const options = JSON.parse(body).options as { num_ctx: number; num_predict: number };
        const prompt = envelope.prompt_eval_count, output = envelope.eval_count;
        if (!Number.isSafeInteger(prompt) || Number(prompt) < 1 || !Number.isSafeInteger(output) || Number(output) < 1
          || Number(output) > options.num_predict || Number(prompt) + Number(output) > options.num_ctx
          || Object.hasOwn(envelope, "error") || Object.hasOwn(envelope, "warning") || Object.hasOwn(envelope, "warnings")
          || ["truncated", "prompt_truncated", "context_truncated"].some(key => Object.hasOwn(envelope, key) && envelope[key] !== false)) {
          if (planningDiagnostic) issue = { stage: "envelope", reason: "validation_rejected", path: "$" };
          throw new MaterialProposalTransportError("local_ai_invalid_response", "The completed scene response lacked valid token counts, exceeded the admitted context/output limits, or reported a service warning/error. No result was accepted.");
        }
        usage = { promptTokens: Number(prompt), outputTokens: Number(output), contextTokens: options.num_ctx, outputLimit: options.num_predict };
      }
      const message = envelope.message && typeof envelope.message === "object" && !Array.isArray(envelope.message) ? envelope.message as Record<string, unknown> : null;
      if (!message || message.role !== "assistant" || typeof message.content !== "string" || Object.hasOwn(message, "tool_calls") || Object.hasOwn(envelope, "tool_calls")) {
        if (planningDiagnostic) issue = !message ? { stage: "envelope", reason: "wrong_type", path: "$.message", expectedType: "object", observedType: diagnosticType(envelope.message) }
          : message.role !== "assistant" ? { stage: "envelope", reason: "assistant_role", path: "$.message.role" }
          : typeof message.content !== "string" ? { stage: "envelope", reason: "wrong_type", path: "$.message.content", expectedType: "string", observedType: diagnosticType(message.content) }
          : { stage: "envelope", reason: "tool_calls", path: Object.hasOwn(message, "tool_calls") ? "$.message.tool_calls" : "$.tool_calls" };
        throw new MaterialProposalTransportError("local_ai_invalid_response", `The local model response was rejected. Envelope check: ${envelopeDiagnostic(envelope, selected.configuration.model)}. No action was prepared.`);
      }
      if (planningDiagnostic) issue = { stage: "validation", reason: "validation_rejected", path: "$" };
      const response = input.parse(message.content);
      if (planningDiagnostic) issue = { stage: "accounting", reason: "outcome_unresolved", path: "$" };
      settling = true; completeMaterialProposalRequest(lease, "completed");
      return { response, provenance: { adapterId: input.adapterId, model: selected.configuration.model, modelDigest: selected.configuration.modelDigest, requestDigest, responseDigest: hash(wire.body) }, ...(usage ? { usage } : {}) };
    } catch (error) {
      const safeDiagnostic = diagnostic(error);
      if (safeDiagnostic) retainProductionPlanAttemptDiagnostic(error, safeDiagnostic);
      if (!settling) {
        try {
          if (confirmedCompletion) completeMaterialProposalRequest(lease, "failed");
          else retainMaterialProposalUnresolved(lease, input.signal?.aborted ? "cancelled" : error instanceof MaterialProposalTransportError && error.code === "local_ai_timeout" ? "timeout" : "transport-unresolved");
        } catch {
          const unresolved = new MaterialProposalTransportError("local_ai_outcome_unresolved", "The admitted attempt remains consumed, but its outcome could not be durably confirmed. New requests are blocked for recovery.");
          if (safeDiagnostic) retainProductionPlanAttemptDiagnostic(unresolved, safeDiagnostic);
          throw unresolved;
        }
      }
      if (error instanceof MaterialProposalTransportError || error instanceof MaterialProposalPolicyError || error instanceof Error && "code" in error && ["invalid_material_proposal", "invalid_studio_conversation", "invalid_production_plan", "SCENE_PLAN_INVALID", "SCENE_PLAN_CAPACITY", "SCENE_PLAN_STALE", "SCENE_PLAN_REVIEW_REQUIRED"].includes(String(error.code))) throw error;
      const unresolved = new MaterialProposalTransportError("local_ai_outcome_unresolved", "The admitted attempt could not complete safely. Its claim was retained; no retry or allowance reset occurred.");
      if (safeDiagnostic) retainProductionPlanAttemptDiagnostic(unresolved, safeDiagnostic);
      throw unresolved;
    }
}

function client(selected: Capability) {
  policy.validateConfiguration(selected.configuration);
  return async (input: MaterialProposalInferenceInput): Promise<MaterialProposalInferenceResult> => {
    input.signal?.throwIfAborted();
    const body = policy.makeBody({ ...input.context, operation: "material-base-colour", instruction: input.instruction });
    return admittedRequest(selected, { ...input, body, operation: "proposal", adapterId: ADAPTER,
      parse: text => validateMaterialProposalSemantics(parseMaterialProposalModelResponse(text), { instruction: input.instruction, materialName: input.context.materialName, currentColourHex: input.context.currentColourHex }) });
  };
}

function conversationClient(selected: Capability) {
  policy.validateConfiguration(selected.configuration);
  return async (input: StudioChatModelInput): Promise<StudioChatModelResult> => {
    input.signal?.throwIfAborted();
    if (!/^[a-f0-9]{64}$/u.test(input.requestId)) throw new MaterialProposalTransportError("local_ai_invalid_request", "A server-owned conversation request identity is required.");
    // Strict input validation and bounded context happen BEFORE readiness/admission.
    const context = structuredClone(input.context), history = structuredClone(input.history), instruction = input.instruction;
    const body = policy.makeConversationBody({ context, history, instruction });
    return admittedRequest(selected, { body, requestId: input.requestId, signal: input.signal, operation: "conversation", adapterId: CONVERSATION_ADAPTER,
      parse: text => parseStudioChatModelResponse(text, context, instruction) });
  };
}

function prepareProductionPlanInput(raw: ProductionPlanModelInput) {
  const input = validateProductionPlanModelInput(raw);
  if (input.signal !== undefined && !(input.signal instanceof AbortSignal)) throw new MaterialProposalTransportError("local_ai_invalid_request", "A valid planning cancellation signal is required.");
  input.signal?.throwIfAborted();
  if (!/^[a-f0-9]{64}$/u.test(input.requestId)) throw new MaterialProposalTransportError("local_ai_invalid_request", "A server-owned script planning request identity is required.");
  try { return { input, body: policy.makeProductionPlanBody({ source: input.source, continuity: input.continuity, instruction: input.instruction }) }; }
  catch (error) {
    throw new MaterialProposalTransportError("local_ai_invalid_request", error instanceof Error && error.message.includes("2883-byte")
      ? "The combined source, continuity, title and instruction exceed the conservative 2883-byte planning input budget. Reduce the selected text or continuity; nothing was admitted."
      : "The selected planning input does not meet its bounded wire contract. Nothing was admitted.");
  }
}

/** Pure validation only: call before saving pending state or opening the model capability. */
export function preflightProductionPlan(input: ProductionPlanModelInput): void { prepareProductionPlanInput(input); }

function productionPlanClient(selected: Capability) {
  policy.validateConfiguration(selected.configuration);
  return async (raw: ProductionPlanModelInput): Promise<ProductionPlanModelResult> => {
    const { input, body } = prepareProductionPlanInput(raw);
    return admittedRequest(selected, { body, requestId: input.requestId, signal: input.signal, operation: "production-plan", adapterId: PRODUCTION_PLAN_ADAPTER,
      parse: text => parseSourceBreakdownModelResponse(text, input) });
  };
}

/** Pure complete-input admission check: no metadata, policy write or inference. */
export function assertScenePlanPreflight(input: ScenePlanInput): void { measureScenePlanPreflight(input); }
export function measureScenePlanPreflight(input: ScenePlanInput) {
  validateScenePlanInput(input);
  try { return policy.measureScenePlanRequest(input, scenePlanResponseSchema()); }
  catch { throw new MaterialProposalTransportError("local_ai_input_capacity", "The complete selected scene, instructions and references do not fit the conservative local planning request/context limits. Select a smaller complete reviewed scene; no input was truncated and no attempt was admitted."); }
}
function scenePlanClient(selected: Capability) {
  validateSceneCapability(selected);
  return async (raw: ScenePlanInferenceInput): Promise<ScenePlanModelResult> => {
    assertScenePlanPreflight(raw.input);
    if (!/^[a-f0-9]{64}$/u.test(raw.requestId) || raw.signal !== undefined && !(raw.signal instanceof AbortSignal)) throw new MaterialProposalTransportError("local_ai_invalid_request", "A server-owned scene-planning request identity and valid cancellation signal are required.");
    raw.signal?.throwIfAborted();
    const input = structuredClone(raw.input), body = policy.makeScenePlanBody(input, scenePlanResponseSchema());
    // One bounded operation, including readiness and settlement; never a retry.
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), 135000); timer.unref?.();
    const signal = raw.signal ? AbortSignal.any([raw.signal, deadline.signal]) : deadline.signal;
    try {
      const result = await admittedRequest(selected, { body, requestId: raw.requestId, signal, operation: "scene-plan", adapterId: "studio-reviewed-scene-plan-ollama-v1", parse: text => parseScenePlanResponse(text, input) });
      if (!result.usage) throw new MaterialProposalTransportError("local_ai_invalid_response", "Scene-planning token accounting is unavailable.");
      return { response: result.response, provenance: result.provenance, usage: result.usage };
    } catch (error) {
      if (deadline.signal.aborted && !raw.signal?.aborted) {
        const timeout = new MaterialProposalTransportError("local_ai_timeout", "The scene-planning operation reached its 135-second deadline. Its existing claim remains counted; no retry was made.");
        const detail = getProductionPlanAttemptDiagnostic(error); if (detail) retainProductionPlanAttemptDiagnostic(timeout, detail);
        throw timeout;
      }
      throw error;
    } finally { clearTimeout(timer); }
  };
}

/** Separate default-off profile. Never falls back to the accepted personal capability. */
export async function getScenePlanAvailability(signal?: AbortSignal): Promise<Readonly<{ configured: boolean; available: boolean; model: string; modelDigest: string; reason: string | null; policy: MaterialProposalPolicyStatus }>> {
  let selected: Capability;
  try { selected = sceneCapability(); }
  catch (error) { const reason = error instanceof Error ? error.message : "Scene planning is unavailable."; return { configured: false, available: false, model: policy.SCENE_PLAN_MODEL, modelDigest: policy.SCENE_PLAN_MODEL_DIGEST, reason, policy: { state: "unconfigured", maximum: null, used: null, remaining: null, reason } }; }
  const allowance = readMaterialProposalPolicyStatus(selected.configuration);
  if (allowance.state !== "ready") return { configured: true, available: false, model: selected.configuration.model, modelDigest: selected.configuration.modelDigest, reason: allowance.reason, policy: allowance };
  try { await verifyReady(selected, signal); return { configured: true, available: true, model: selected.configuration.model, modelDigest: selected.configuration.modelDigest, reason: null, policy: allowance }; }
  catch (error) { return { configured: true, available: false, model: selected.configuration.model, modelDigest: selected.configuration.modelDigest, reason: error instanceof Error ? error.message : "Scene planning is unavailable.", policy: allowance }; }
}

export async function requestScenePlan(input: ScenePlanInferenceInput): Promise<ScenePlanModelResult> {
  assertScenePlanPreflight(input.input);
  return scenePlanClient(sceneCapability())(input);
}

export function measureSceneTreatmentPreflight(input: SceneTreatmentInput) {
  const prepared = prepareSceneTreatment(input, hashJarvisChatCanonicalJson);
  try { return policy.measureSceneTreatmentRequest(prepared.projection, sceneTreatmentResponseSchema()); }
  catch { throw new MaterialProposalTransportError("local_ai_input_capacity", "The complete baseline and saved treatment do not fit the supported local request. Nothing was truncated or admitted; manual planning remains available."); }
}
export function assertSceneTreatmentPreflight(input: SceneTreatmentInput): void { measureSceneTreatmentPreflight(input); }
type SceneTreatmentInferenceInput = SceneTreatmentInput & { requestId: string; signal?: AbortSignal };
function treatmentClient(selected: Capability) {
  validateTreatmentCapability(selected);
  return async (raw: SceneTreatmentInferenceInput): Promise<ScenePlanModelResult> => {
    assertSceneTreatmentPreflight(raw);
    if (!/^[a-f0-9]{64}$/u.test(raw.requestId) || raw.signal !== undefined && !(raw.signal instanceof AbortSignal)) throw new MaterialProposalTransportError("local_ai_invalid_request", "A server-owned treatment request identity and valid cancellation signal are required.");
    raw.signal?.throwIfAborted();
    const input = structuredClone({ input: raw.input, binding: raw.binding, response: raw.response });
    const prepared = prepareSceneTreatment(input, hashJarvisChatCanonicalJson);
    const body = policy.makeSceneTreatmentBody(prepared.projection, sceneTreatmentResponseSchema());
    const deadline = new AbortController(), timer = setTimeout(() => deadline.abort(), 135000); timer.unref?.();
    const signal = raw.signal ? AbortSignal.any([raw.signal, deadline.signal]) : deadline.signal;
    try {
      const result = await admittedRequest(selected, { body, requestId: raw.requestId, signal, operation: "scene-treatment", adapterId: "studio-supervised-baseline-treatment-ollama-v1", parse: text => parseSceneTreatmentResponse(text, input, hashJarvisChatCanonicalJson) });
      if (!result.usage) throw new MaterialProposalTransportError("local_ai_invalid_response", "Treatment token accounting is unavailable.");
      return { response: result.response, provenance: result.provenance, usage: result.usage };
    } catch (error) {
      if (deadline.signal.aborted && !raw.signal?.aborted) {
        const timeout = new MaterialProposalTransportError("local_ai_timeout", "Optional treatment reached its 135-second deadline. The attempt remains counted; no retry was made.");
        const detail = getProductionPlanAttemptDiagnostic(error); if (detail) retainProductionPlanAttemptDiagnostic(timeout, detail);
        throw timeout;
      }
      throw error;
    } finally { clearTimeout(timer); }
  };
}
export async function getSceneTreatmentAvailability(signal?: AbortSignal) {
  let selected: Capability;
  try { selected = treatmentCapability(); }
  catch (error) { const reason = error instanceof Error ? error.message : "Optional treatment is unavailable."; return { configured: false, available: false, model: policy.SCENE_TREATMENT_MODEL, modelDigest: policy.SCENE_TREATMENT_MODEL_DIGEST, reason, policy: { state: "unconfigured" as const, maximum: null, used: null, remaining: null, reason } }; }
  const allowance = readMaterialProposalPolicyStatus(selected.configuration);
  if (allowance.state !== "ready") return { configured: true, available: false, model: selected.configuration.model, modelDigest: selected.configuration.modelDigest, reason: allowance.reason, policy: allowance };
  try { await verifyReady(selected, signal); return { configured: true, available: true, model: selected.configuration.model, modelDigest: selected.configuration.modelDigest, reason: null, policy: allowance }; }
  catch (error) { return { configured: true, available: false, model: selected.configuration.model, modelDigest: selected.configuration.modelDigest, reason: error instanceof Error ? error.message : "Optional treatment is unavailable.", policy: allowance }; }
}
export async function requestSceneTreatment(input: SceneTreatmentInferenceInput): Promise<ScenePlanModelResult> {
  assertSceneTreatmentPreflight(input); return treatmentClient(treatmentCapability())(input);
}
/** Synthetic transport seam only; never targets shared Ollama or everyday Studio. */
export function createSyntheticSceneTreatmentClient(configuration: SceneTreatmentLocalConfiguration, options: { port: number; timeoutMs: number }) {
  return treatmentClient({ configuration, request: policy.createSyntheticRequester(configuration, options) as WireRequest });
}

export async function getMaterialProposalAvailability(signal?: AbortSignal): Promise<Readonly<{ configured: boolean; available: boolean; model: string; modelDigest: string; reason: string | null; policy: MaterialProposalPolicyStatus }>> {
  let selected: Capability;
  try { selected = capability(); }
  catch { return { configured: false, available: false, model: policy.MODEL, modelDigest: policy.MODEL_DIGEST, reason: "Local AI is unavailable in this Studio runtime. No request or fallback was made.", policy: readMaterialProposalPolicyStatus() }; }
  const allowance = readMaterialProposalPolicyStatus(selected.configuration);
  try { await verifyReady(selected, signal); return { configured: true, available: true, model: selected.configuration.model, modelDigest: selected.configuration.modelDigest, reason: null, policy: allowance }; }
  catch (error) { return { configured: true, available: false, model: policy.MODEL, modelDigest: policy.MODEL_DIGEST, reason: error instanceof Error ? error.message : "Local AI unavailable.", policy: allowance }; }
}

export async function requestMaterialProposal(input: MaterialProposalInferenceInput): Promise<MaterialProposalInferenceResult> {
  return client(capability())(input);
}

export async function requestStudioConversation(input: StudioChatModelInput): Promise<StudioChatModelResult> {
  return conversationClient(capability())(input);
}

export async function requestProductionPlan(input: ProductionPlanModelInput): Promise<ProductionPlanModelResult> {
  preflightProductionPlan(input);
  return productionPlanClient(capability())(input);
}

/** Synthetic fixture seam only; cannot direct a request to real Ollama or Studio. */
export function createSyntheticMaterialProposalClient(configuration: MaterialProposalLocalConfiguration, options: { port: number; timeoutMs: number }) {
  const request = policy.createSyntheticRequester(configuration, options) as WireRequest;
  return client({ configuration, request });
}

/** Uses the same synthetic-only port exclusions and persistent policy as the accepted material client. */
export function createSyntheticStudioConversationClient(configuration: MaterialProposalLocalConfiguration, options: { port: number; timeoutMs: number }) {
  const request = policy.createSyntheticRequester(configuration, options) as WireRequest;
  return conversationClient({ configuration, request });
}

/** Synthetic-only port exclusions and the same durable allowance; never real model traffic. */
export function createSyntheticProductionPlanClient(configuration: MaterialProposalLocalConfiguration, options: { port: number; timeoutMs: number }) {
  const request = policy.createSyntheticRequester(configuration, options) as WireRequest;
  return productionPlanClient({ configuration, request });
}

/** Same requester/ledger/parser, with the established synthetic port exclusions. */
export function createSyntheticScenePlanClient(configuration: ScenePlanLocalConfiguration, options: { port: number; timeoutMs: number }) {
  const request = policy.createSyntheticRequester(configuration, options) as WireRequest;
  return scenePlanClient({ configuration, request });
}
