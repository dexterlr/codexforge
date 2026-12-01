import "server-only";
import { hashJarvisChatCanonicalJson as digest } from "../jarvis-chat/jarvis-chat-crypto";
import type { StudioId } from "./domain";
import { BlenderBoundaryError } from "./blender-source-config.server";
import { blenderLinearToSrgb, srgbToBlenderLinear, validateBlenderEditAiProvenance, validateBlenderEditProposal, type BlenderEditAiProvenance, type BlenderEditProposal } from "./blender-edit-contract";
import { validateMaterialProposalSemantics } from "./material-proposal-contract";

export interface MaterialProposalSelection {
  projectId: StudioId<"project">; shotId: StudioId<"shot">; assetId: StudioId<"asset">; version: number;
  expectedProjectRevision: number; inspectionDigest: string; targetId: string; instruction: string; requestedAt: string;
}
export type MaterialProposalAction = ({ action: "ai-propose" } & MaterialProposalSelection)
  | ({ action: "ai-reject"; proposalId: string; proposalDigest: string } & MaterialProposalSelection)
  | ({ action: "ai-prepare"; proposalId: string; proposalDigest: string; approved: true } & MaterialProposalSelection);
export type MaterialProposalContext = { projectRevision: number; proposalBase: Omit<BlenderEditProposal, "colourSrgb" | "requestedLinear" | "aiProvenance"> };
export type MaterialProposalModelResult = {
  response: { outcome: "proposal" | "clarification" | "unsupported"; operation: "material-base-colour"; colourHex: string | null; reason: string };
  provenance: { adapterId: string; model: string; modelDigest: string; requestDigest: string; responseDigest: string };
};
export type MaterialProposalInference = (input: {
  context: { sourceRef: string; sourceVersion: number; materialName: string; currentColourHex: string };
  instruction: string; requestId: string; signal: AbortSignal;
}) => Promise<MaterialProposalModelResult>;
type ProposalView = {
  proposalId: string; proposalDigest: string; requestId: string;
  outcome: MaterialProposalModelResult["response"]["outcome"]; colourSrgb: string | null; explanation: string;
  source: { assetId: string; version: number; sha256: string }; material: { targetId: string; name: string };
  currentLinear: BlenderEditProposal["originalLinear"]; currentColourSrgb: string;
  provenance: MaterialProposalModelResult["provenance"];
  state: "ready" | "clarification" | "unsupported" | "rejected" | "stale" | "prepared";
};
type Entry = {
  selection: MaterialProposalSelection; selectionDigest: string; requestDigest: string; contextDigest: string; requestId: string;
  state: "requesting" | ProposalView["state"] | "cancelled" | "failed";
  controller: AbortController; createdAt: number; view?: ProposalView; errorCode?: string;
  prepareKey?: string; prepareRequestDigest?: string; receipt?: unknown;
};
function fail(code: string, message: string): never { throw new BlenderBoundaryError(code, message); }
const clone = <T>(value: T): T => structuredClone(value);
function selectionOf(input: MaterialProposalSelection): MaterialProposalSelection {
  return { projectId: input.projectId, shotId: input.shotId, assetId: input.assetId, version: input.version, expectedProjectRevision: input.expectedProjectRevision, inspectionDigest: input.inspectionDigest, targetId: input.targetId, instruction: input.instruction, requestedAt: input.requestedAt };
}
// Approval may have a fresh timestamp, but never a different instruction, selection or revision.
function selectionDigest(input: MaterialProposalSelection): string { const { requestedAt, ...selection } = selectionOf(input); void requestedAt; return digest(selection); }
function checkedContext(input: MaterialProposalSelection, context: MaterialProposalContext): MaterialProposalContext {
  const p = context.proposalBase;
  if (context.projectRevision !== input.expectedProjectRevision || p.projectId !== input.projectId || p.shotId !== input.shotId || p.source.assetId !== input.assetId || p.source.version !== input.version || p.inspectionDigest !== input.inspectionDigest || p.target.targetId !== input.targetId || p.target.eligible !== true || !p.target.originalLinear || p.target.users.length !== 1 || !p.policy.allowedMaterials.includes(p.target.materialName) || p.policy.protectedMaterials.includes(p.target.materialName) || p.target.users.some(name => p.policy.protectedObjects.includes(name))) fail("MATERIAL_AI_STALE", "The exact selected source, material or saved revision is no longer eligible. Inspect it again; nothing was changed.");
  return context;
}
function checkedModelProvenance(value: MaterialProposalModelResult["provenance"]): MaterialProposalModelResult["provenance"] {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join() !== "adapterId,model,modelDigest,requestDigest,responseDigest") fail("MATERIAL_AI_INVALID_RESULT", "The local planning provenance has unexpected authority fields. Nothing was prepared.");
  return { adapterId: value.adapterId, model: value.model, modelDigest: value.modelDigest, requestDigest: value.requestDigest, responseDigest: value.responseDigest };
}

/** Bounded, restart-ephemeral planning state, not another project store or execution ledger. */
export function createMaterialProposalService(dependencies: {
  resolve: (selection: MaterialProposalSelection) => MaterialProposalContext;
  infer: MaterialProposalInference;
  prepare: (selection: MaterialProposalSelection, colourSrgb: string, provenance: BlenderEditAiProvenance, key: string) => unknown | Promise<unknown>;
  now?: () => number;
}) {
  const entries = new Map<string, Entry>();
  const clock = dependencies.now ?? Date.now;
  const maximum = 16, lifetimeMs = 5 * 60 * 1000;
  function view(entry: Entry): ProposalView {
    if (!entry.view) fail(entry.errorCode ?? "MATERIAL_AI_PENDING", "This proposal request has no valid result. It was not retried automatically.");
    return clone({ ...entry.view, state: entry.state as ProposalView["state"] });
  }
  function expire() {
    for (const [id, entry] of entries) if (clock() - entry.createdAt > lifetimeMs) { entry.controller.abort(); entries.delete(id); }
  }
  function fresh(input: MaterialProposalSelection, expected?: string): MaterialProposalContext {
    const context = checkedContext(input, dependencies.resolve(input));
    if (expected && digest(context) !== expected) fail("MATERIAL_AI_STALE", "The source, dependencies, inspection or native policy changed after this proposal. No preparation or application was performed.");
    return context;
  }
  return {
    async execute(input: MaterialProposalAction, key: string, signal?: AbortSignal): Promise<unknown> {
      expire();
      if (signal?.aborted) fail("MATERIAL_AI_CANCELLED", "The local proposal request was cancelled. Nothing was changed.");
      if (input.action !== "ai-propose") {
        const entry = entries.get(input.proposalId);
        if (!entry?.view || entry.view.proposalDigest !== input.proposalDigest || entry.selectionDigest !== selectionDigest(input)) fail("MATERIAL_AI_STALE", "This exact proposal is unavailable, changed or expired. Request a new proposal; no saved approval was restored.");
        if (input.action === "ai-reject") {
          if (entry.state === "prepared") fail("MATERIAL_AI_ALREADY_PREPARED", "This proposal already became a prepared native operation. Rejection does not delete a saved operation or native version.");
          entry.controller.abort(); entry.state = "rejected"; return view(entry);
        }
        if (input.approved !== true) fail("MATERIAL_AI_APPROVAL_REQUIRED", "Explicit approval of the exact reviewed proposal is required.");
        const approvalRequestDigest = digest(input);
        if (entry.state === "prepared") {
          if (entry.prepareKey !== key || entry.prepareRequestDigest !== approvalRequestDigest) fail("MATERIAL_AI_CONSUMED", "This proposal was already prepared. No second native operation was created.");
          return clone(entry.receipt);
        }
        if (entry.state !== "ready" || entry.view.outcome !== "proposal" || !entry.view.colourSrgb) fail("MATERIAL_AI_NOT_READY", "Only a current, validated proposal can be prepared. Rejected or stale proposals grant no authority.");
        try { fresh(input, entry.contextDigest); } catch (error) { entry.state = "stale"; throw error; }
        const provenance = validateBlenderEditAiProvenance({ format: "studio-material-ai-provenance-v1", requestId: entry.requestId, proposalId: entry.view.proposalId, proposalDigest: entry.view.proposalDigest, instructionDigest: digest(input.instruction), contextDigest: entry.contextDigest, ...entry.view.provenance, validation: "VALIDATED_SELECTED_BASE_COLOUR" });
        // Consume the transient approval before entering the existing canonical preparation path.
        // A failed/unknown preparation cannot be silently replayed with new authority.
        entry.state = "stale";
        const receipt = await dependencies.prepare(selectionOf(input), entry.view.colourSrgb, provenance, key);
        entry.prepareKey = key; entry.prepareRequestDigest = approvalRequestDigest; entry.receipt = clone(receipt); entry.state = "prepared";
        return receipt;
      }
      const requestId = digest({ projectId: input.projectId, key }), requestDigest = digest(input), existing = entries.get(requestId);
      if (existing) {
        if (existing.requestDigest !== requestDigest) fail("MATERIAL_AI_REQUEST_CONFLICT", "This request key belongs to different exact proposal inputs.");
        return view(existing);
      }
      const context = fresh(input), contextDigest = digest(context), controller = new AbortController();
      // Fast local busy feedback never cancels somebody else's admitted request.
      // The persistent transport lease independently enforces this across workers.
      if ([...entries.values()].some(entry => entry.state === "requesting")) fail("local_ai_busy", "A local planning request is already in progress. No new attempt was admitted; no request was queued.");
      if (entries.size >= maximum) {
        const retired = [...entries].find(([, entry]) => ["rejected", "stale", "cancelled", "failed", "prepared", "clarification", "unsupported"].includes(entry.state));
        if (retired) entries.delete(retired[0]); else fail("MATERIAL_AI_CAPACITY", "The bounded proposal review capacity is full. Reject or resolve an existing proposal before another request.");
      }
      for (const entry of entries.values()) if (entry.selection.projectId === input.projectId && entry.selection.shotId === input.shotId && entry.state === "ready") { entry.state = "stale"; entry.controller.abort(); }
      const entry: Entry = { selection: selectionOf(input), selectionDigest: selectionDigest(input), requestDigest, contextDigest, requestId, controller, createdAt: clock(), state: "requesting" };
      entries.set(requestId, entry);
      const cancelled = () => { controller.abort(); if (entry.state === "requesting") entry.state = "cancelled"; };
      signal?.addEventListener("abort", cancelled, { once: true });
      try {
        const p = context.proposalBase, currentColourSrgb = blenderLinearToSrgb(p.originalLinear);
        const result = await dependencies.infer({ context: { sourceRef: p.source.assetId, sourceVersion: p.source.version, materialName: p.target.materialName, currentColourHex: currentColourSrgb }, instruction: input.instruction, requestId, signal: controller.signal });
        if (controller.signal.aborted || entry.state !== "requesting") fail("MATERIAL_AI_CANCELLED", "The proposal was cancelled or superseded. Its response grants no authority.");
        fresh(input, contextDigest);
        const response = validateMaterialProposalSemantics(result.response, { instruction: input.instruction, materialName: p.target.materialName, currentColourHex: currentColourSrgb });
        if (response.outcome === "proposal") validateBlenderEditProposal({ ...p, colourSrgb: response.colourHex, requestedLinear: srgbToBlenderLinear(response.colourHex!, p.originalLinear[3]) });
        const provenance = checkedModelProvenance(result.provenance);
        const proposalDigest = digest({ requestId, instructionDigest: digest(input.instruction), contextDigest, response, provenance });
        // Validate bounded provenance now, even for a non-actionable response.
        validateBlenderEditAiProvenance({ format: "studio-material-ai-provenance-v1", requestId, proposalId: requestId, proposalDigest, instructionDigest: digest(input.instruction), contextDigest, ...provenance, validation: "VALIDATED_SELECTED_BASE_COLOUR" });
        entry.state = response.outcome === "proposal" ? "ready" : response.outcome;
        entry.view = { proposalId: requestId, proposalDigest, requestId, outcome: response.outcome, colourSrgb: response.colourHex, explanation: response.reason, source: { ...p.source, sha256: p.blendSha256 }, material: { targetId: p.target.targetId, name: p.target.materialName }, currentLinear: clone(p.originalLinear), currentColourSrgb, provenance: clone(provenance), state: entry.state };
        return view(entry);
      } catch (error) {
        if (entry.state === "requesting") entry.state = "failed";
        const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "";
        entry.errorCode = error instanceof BlenderBoundaryError ? error.code : "MATERIAL_AI_INVALID_RESULT";
        if (error instanceof Error && /^(?:local_ai_[a-z_]+|invalid_material_proposal)$/u.test(code) && error.message.length <= 512) {
          entry.errorCode = code; throw new BlenderBoundaryError(code, error.message);
        }
        throw error;
      } finally { signal?.removeEventListener("abort", cancelled); }
    },
  };
}
