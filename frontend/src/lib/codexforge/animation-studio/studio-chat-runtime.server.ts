import "server-only";
import { hashJarvisChatCanonicalJson as digest } from "../jarvis-chat/jarvis-chat-crypto";
import { openStudioOperatorRepository } from "./operator-repository.server";
import type { StudioRepository } from "./store.server";
import type { StudioId } from "./domain";
import { blenderLinearToSrgb, isBlenderEditJob } from "./blender-edit-contract";
import { readBlenderEditJob } from "./blender-edit-identity.server";
import { createStudioBlenderProposalService, executeStudioBlender, resolveBlenderMaterialProposalContext } from "./blender-service.server";
import { getMaterialProposalAvailability, requestStudioConversation, getScenePlanAvailability, assertScenePlanPreflight, requestScenePlan, getSceneTreatmentAvailability, assertSceneTreatmentPreflight, requestSceneTreatment } from "./material-proposal-transport.server";
import type { MaterialProposalModelResult } from "./material-proposal-service.server";
import { createStudioChatService } from "./studio-chat-service.server";
import { StudioChatError, validateStudioChatImageProposal, validateStudioChatImageOperation, type StudioChatOperation } from "./studio-chat-contract";
import { prepareStudioImageProposal, approveStudioImageProposal, rejectStudioImageProposal, inspectStudioImageOperations, getStudioImageAvailability, admitStudioImageTake, cancelStudioImageProposal } from "./image-generation-service.server";
import { IMAGE_MODEL_NAME } from "./image-generation-contract";
import type { StudioChatStoredTurn } from "./studio-chat-persistence.server";
import { prepareStudioVideoProposal, approveStudioVideoProposal, rejectStudioVideoProposal, inspectStudioVideoOperations, getStudioVideoAvailability, admitStudioVideoTake } from "./video-generation-service.server";
import { validateStudioChatVideoProposal, validateStudioChatVideoOperation } from "./studio-chat-contract";
import { contextStudioChatEdit, prepareStudioChatEdit, observeStudioChatEdit, applyStudioChatEdit } from "./studio-chat-edit.server";
import { listReviewedScenes, buildScenePlanContext } from "./scene-plan-context.server";
import { ScenePlanError, type ScenePlanAsset } from "./scene-plan-contract";
import { SCENE_PLAN_REGISTERED_CAPABILITIES } from "./scene-plan-capabilities";

function repository<T>(operation: (repository: StudioRepository) => T): T {
  const repo = openStudioOperatorRepository(); try { return operation(repo); } finally { repo.close(); }
}
const staged = new Map<string, MaterialProposalModelResult>();
const reviews = createStudioBlenderProposalService(async input => {
  const result = staged.get(input.requestId);
  if (!result) throw new StudioChatError("CHAT_MODEL_REFERENCE_MISSING", "The exact admitted model response is unavailable. No second inference was attempted.");
  staged.delete(input.requestId); return result;
});
function operationFor(scope: { projectId: StudioId<"project">; shotId: StudioId<"shot"> }, turn: StudioChatStoredTurn): StudioChatOperation | null {
  if (!turn.proposal) return null;
  const reviewed = turn.proposal;
  return repository(repo => {
    const state = repo.loadManifest(scope.projectId);
    const matches = state.jobs.filter(job => job.shotId === scope.shotId && isBlenderEditJob(job) && readBlenderEditJob(job).proposal.aiProvenance?.proposalId === turn.proposal!.proposalId);
    if (!matches.length) return null;
    if (matches.length !== 1) throw new StudioChatError("CHAT_RESULT_AMBIGUOUS", "More than one native operation claims this proposal. No result was assumed.");
    const job = matches[0], execution = readBlenderEditJob(job), p = execution.proposal;
    if (p.aiProvenance?.proposalDigest !== reviewed.proposalDigest || p.source.assetId !== reviewed.source.assetId || p.source.version !== reviewed.source.version || p.blendSha256 !== reviewed.source.sha256 || p.target.targetId !== reviewed.material.targetId || p.colourSrgb !== reviewed.colourSrgb) throw new StudioChatError("CHAT_RESULT_BINDING", "The saved operation does not match the reviewed source and material.");
    const completed = execution.phase === "COMPLETED";
    if (completed) {
      if (job.state !== "SUCCEEDED" || !execution.source || !execution.verification?.reopened || !execution.verification.onlyIntendedChange || job.outputs.length !== 1 || digest(job.outputs[0]) !== digest(execution.source) || execution.source.assetId !== p.source.assetId || execution.source.version !== p.source.version + 1) throw new StudioChatError("CHAT_RESULT_UNVERIFIED", "The saved operation has no matching verified native output.");
      const descriptor = repo.readBlenderSource(scope.projectId, execution.source);
      if (descriptor.revision?.jobId !== job.jobId || descriptor.revision.proposalDigest !== execution.proposalDigest || descriptor.source.sha256 !== execution.verification.outputSha256 || digest(descriptor.revision.verification) !== digest(execution.verification)) throw new StudioChatError("CHAT_RESULT_UNVERIFIED", "The native version and saved verification differ.");
    }
    return { jobId: job.jobId, proposalDigest: execution.proposalDigest, state: execution.phase, materialName: p.target.materialName, before: blenderLinearToSrgb(p.originalLinear), after: p.colourSrgb, source: p.source, output: completed ? execution.source : null, reopened: completed && execution.verification?.reopened === true, onlyIntendedChange: completed && execution.verification?.onlyIntendedChange === true };
  });
}
export const studioChat = createStudioChatService({
  // Existing local-operator authority only; this role is not a named human or
  // inference permission. Test/operator provenance remains distinct in fixtures.
  sceneEditorActor: process.env.CODEXFORGE_STUDIO_OPERATOR_ENABLED === "1" ? { kind: "local-operator", id: "local-studio-operator" } : undefined,
  load: scope => repository(repo => repo.readConversation(scope.projectId, scope.shotId)),
  commit: (expected, next) => repository(repo => repo.commitConversation(expected, next)),
  sceneCatalogue: scope => repository(repo => {
    const planning = repo.readProductionPlan(scope.projectId), layoutRevision = repo.readSourceLayoutHistory(scope.projectId).at(-1) ?? null;
    try {
      const scenes = listReviewedScenes(planning, layoutRevision), first = scenes[0]?.selection.headingRecordId;
      const start = first ? layoutRevision!.layout.records.findIndex(record => record.id === first) : layoutRevision!.layout.records.length;
      const end = start < layoutRevision!.layout.records.length ? layoutRevision!.layout.records[start].start : planning.source!.text.length;
      const unassignedText = planning.source!.text.slice(0, end);
      // A complete outside-scene passage avoids turning a dense 16KiB source
      // into thousands of redundant catalogue entries. No text is truncated;
      // detailed record IDs remain in the original source-layout review.
      const unassigned = unassignedText.trim() ? [{ id: digest({ source: planning.source!.sha256, end }), text: unassignedText }] : [];
      return { scenes: scenes.map(scene => ({ ...scene.selection, label: scene.title })), unassigned, reason: scenes.length ? null : "No reviewed scene heading is available. Review the source layout; no narrative segmentation was invented." };
    } catch (error) {
      if (!(error instanceof ScenePlanError)) throw error;
      return { scenes: [], unassigned: [], reason: error.message };
    }
  }),
  sceneContext: (scope, selection, instruction, approvedChoices, previousProposal) => repository(repo => {
    const state = repo.loadManifest(scope.projectId);
    if (!state.shots.some(shot => shot.shotId === scope.shotId)) throw new StudioChatError("CHAT_SHOT_MISSING", "Choose a saved shot in this project.");
    const assets: ScenePlanAsset[] = state.assets.map(asset => {
      const sourceLabel = asset.provenance.adapterMetadata?.settings.sourceLabel;
      return { id: `${asset.assetId}_v${asset.version}`, kind: asset.assetType === "AUDIO" ? "sound" : "other", label: typeof sourceLabel === "string" ? sourceLabel : `${asset.assetType} asset version ${asset.version}`, version: asset.version, contentHash: asset.contentHash };
    });
    return buildScenePlanContext({ planning: repo.readProductionPlan(scope.projectId), layoutRevision: repo.readSourceLayoutHistory(scope.projectId).at(-1) ?? null, selection, instruction, capabilities: SCENE_PLAN_REGISTERED_CAPABILITIES, assets, approvedChoices, previousProposal });
  }),
  scenePreflight: assertScenePlanPreflight,
  sceneInfer: requestScenePlan,
  sceneAvailability: getScenePlanAvailability,
  treatmentPreflight: assertSceneTreatmentPreflight,
  treatmentInfer: requestSceneTreatment,
  treatmentAvailability: getSceneTreatmentAvailability,
  context: async (scope, selection, checkMaterial) => {
    const availability = await getStudioImageAvailability(scope.projectId);
    const video = await getStudioVideoAvailability(scope.projectId);
    const saved = repository(repo => {
      const state = repo.loadManifest(scope.projectId);
      if (!state.shots.some(shot => shot.shotId === scope.shotId)) throw new StudioChatError("CHAT_SHOT_MISSING", "Choose a saved shot in this project.");
      let selectionName: string | null = null;
      let editorialBinding: string | null = null;
      if (selection.compositionId) {
        const copy = repo.reviewEditorialV2Composition(scope.projectId, selection.compositionId);
        if (copy.composition.shotId !== scope.shotId) throw new StudioChatError("CHAT_SELECTION_STALE", "The selected composition does not belong to this saved shot.");
        if (selection.editorial) editorialBinding = digest(copy);
        if (selection.layerId) {
          const layer = copy.composition.layers.find(layer => layer.layerId === selection.layerId);
          if (!layer) throw new StudioChatError("CHAT_SELECTION_STALE", "The selected layer is no longer part of this saved composition.");
          selectionName = layer.name;
        }
      }
      const descriptor = selection.material ? repo.readBlenderSource(scope.projectId, { assetId: selection.material.assetId as StudioId<"asset">, version: selection.material.version }) : null;
      let image: { label: string; version: number; width: number; height: number } | null = null;
      if (selection.image) {
        const asset = state.assets.find(a => a.assetId === selection.image!.assetId && a.version === selection.image!.version && a.assetType === "IMAGE" && a.contentHash === selection.image!.contentHash);
        if (!asset) throw new StudioChatError("CHAT_IMAGE_STALE", "The selected image is not the exact saved project image version. Choose its displayed result again.");
        const bytes = repo.readImageGenerationInput(scope.projectId, { assetId: asset.assetId, version: asset.version, sha256: asset.contentHash });
        const label = asset.provenance.adapterMetadata?.settings.sourceLabel;
        image = { label: typeof label === "string" ? label : "Selected project image", version: asset.version, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
      }
      const editorial = contextStudioChatEdit(repo, scope, selection);
      return { title: state.project.title, selectionName, descriptor, image, editorial, editorialBinding };
    });
    const material = selection.material && checkMaterial ? resolveBlenderMaterialProposalContext({ ...scope, ...selection.material, assetId: selection.material.assetId as StudioId<"asset"> }) : null;
    return { sourceLabel: saved.descriptor?.label ?? null, bindingDigest: digest({ material: material ? digest(material) : null, image: selection.image ?? null, imageEngine: availability.available ? { engineId: availability.engineId, modelLabel: availability.modelLabel } : null, ...(video.available ? { videoEngine: { engineId: video.engineId, modelLabel: video.modelLabel } } : {}), ...(selection.editorial ? { editorial: saved.editorialBinding } : {}) }),
      model: { projectName: saved.title, selectionName: saved.selectionName, source: material && saved.descriptor ? { label: saved.descriptor.label, version: material.proposalBase.source.version, materialName: material.proposalBase.target.materialName, currentColourHex: blenderLinearToSrgb(material.proposalBase.originalLinear) } : null, operation: null, editorial: { enabled: true, selected: saved.editorial }, ...(availability.available ? { image: { enabled: true, modelLabel: availability.modelLabel ?? IMAGE_MODEL_NAME, width: 512, height: 512, selected: saved.image } } : {}), ...(video.available ? { video: { enabled: true, modelLabel: video.modelLabel ?? "Wan 2.2 TI2V 5B", selected: saved.image } } : {}) } };
  },
  operation: operationFor,
  prepareEdit: (scope, selection, intent, turnId, at) => repository(repo => prepareStudioChatEdit(repo, scope, selection, intent, turnId, at)),
  observeEdit: (_scope, proposal) => repository(repo => observeStudioChatEdit(repo, proposal)),
  applyEdit: (_scope, proposal) => repository(repo => applyStudioChatEdit(repo, proposal)),
  infer: requestStudioConversation,
  adopt: async (input, key, result) => {
    const id = digest({ projectId: input.projectId, key }); staged.set(id, result);
    try { return await reviews.execute({ action: "ai-propose", ...input }, key); } finally { staged.delete(id); }
  },
  review: (input, key) => reviews.execute(input, key),
  apply: (scope, operation, key, requestedAt) => executeStudioBlender({ action: "apply-edit", projectId: scope.projectId, jobId: operation.jobId as StudioId<"job">, proposalDigest: operation.proposalDigest, approved: true, requestedAt }, key),
  availability: getMaterialProposalAvailability,
  imageOperations: async scope => (await inspectStudioImageOperations(scope.projectId, scope.shotId)).map(validateStudioChatImageOperation),
  prepareImage: async (scope, selection, settings, key, at) => {
    const result = await prepareStudioImageProposal({ ...scope, prompt: settings.prompt, negativePrompt: settings.negativePrompt, width: settings.width, height: settings.height, seed: settings.seed, steps: settings.steps, cfg: settings.cfg, denoise: settings.denoise, inputImage: settings.operation === "image-to-image" ? selection.image : null }, key, at);
    const p = result.plan;
    return validateStudioChatImageProposal({ proposalId: result.proposalId, proposalDigest: result.proposalDigest, settings: { operation: p.input ? "image-to-image" : "text-to-image", prompt: p.prompt, negativePrompt: p.negativePrompt, width: p.settings.width, height: p.settings.height, seed: p.settings.seed, steps: p.settings.steps, cfg: p.settings.cfg, denoise: p.settings.denoise }, templateId: p.templateId, engineId: p.engineId, engineConfigDigest: p.engineConfigDigest, modelId: IMAGE_MODEL_NAME, modelHash: p.modelSha256, inputImage: p.input ? { assetId: p.input.assetId, version: p.input.version, contentHash: p.input.sha256 } : null, outputCount: 1, projectId: p.projectId });
  },
  approveImage: (scope, proposal, key, at) => approveStudioImageProposal({ ...scope, proposalId: proposal.proposalId, proposalDigest: proposal.proposalDigest, approved: true }, key, at),
  rejectImage: async (scope, proposal, key, at) => rejectStudioImageProposal({ ...scope, proposalId: proposal.proposalId, proposalDigest: proposal.proposalDigest }, key, at),
  useImage: async (scope, proposal, compositionId, key, at) => admitStudioImageTake({ ...scope, proposalId: proposal.proposalId, proposalDigest: proposal.proposalDigest, compositionId }, key, at),
  cancelImage: (scope, proposal, key, at) => cancelStudioImageProposal({ ...scope, proposalId: proposal.proposalId, proposalDigest: proposal.proposalDigest }, key, at),
  savedImages: scope => repository(repo => repo.loadManifest(scope.projectId).assets.filter(asset => asset.assetType === "IMAGE").slice(0, 64).flatMap(asset => {
    try { const bytes = repo.readImageGenerationInput(scope.projectId, { assetId: asset.assetId, version: asset.version, sha256: asset.contentHash }); if (bytes.readUInt32BE(16) !== 512 || bytes.readUInt32BE(20) !== 512) return []; const label = asset.provenance.adapterMetadata?.settings.sourceLabel; return [{ assetId: asset.assetId, version: asset.version, contentHash: asset.contentHash, label: typeof label === "string" ? label : "Saved project image", width: 512, height: 512 }]; }
    catch { return []; } // An unverified record is not offered as an actionable input.
  })),
  videoAvailability: async scope => { const v = await getStudioVideoAvailability(scope.projectId); return { available: v.available, reason: v.reason, maximumJobs: v.maximumJobs, used: v.used, remaining: v.remaining, busy: v.busy }; },
  videoOperations: async scope => (await inspectStudioVideoOperations(scope.projectId, scope.shotId)).map(validateStudioChatVideoOperation),
  prepareVideo: async (scope, selection, settings, key, at) => {
    if (!selection.image) throw new StudioChatError("CHAT_VIDEO_SELECTION_REQUIRED", "Select one saved project image first.");
    const allowance = await getStudioVideoAvailability(scope.projectId);
    const result = await prepareStudioVideoProposal({ ...scope, ...settings, inputImage: selection.image }, key, at), p = result.plan;
    const label = repository(repo => { const asset = repo.loadManifest(scope.projectId).assets.find(a => a.assetId === selection.image!.assetId && a.version === selection.image!.version); return asset?.provenance.adapterMetadata?.settings.sourceLabel; });
    return validateStudioChatVideoProposal({ proposalId: result.proposalId, proposalDigest: result.proposalDigest, negativePrompt: p.negativePrompt, settings: { prompt: p.prompt, cameraInstruction: p.cameraInstruction, seed: p.settings.seed }, templateId: p.templateId, engineId: p.engineId, engineConfigDigest: p.engineConfigDigest, workflowDigest: p.workflowDigest, models: p.models.map(m => ({ role: m.role, name: m.name, sha256: m.sha256 })), inputImage: selection.image, inputLabel: typeof label === "string" ? label : "Saved project image", ...scope, width: 512, height: 512, frames: 81, fps: 24, steps: 20, cfg: 5, outputCount: 1, audio: false, allowance: { maximum: allowance.maximumJobs, used: allowance.used, remaining: allowance.remaining } });
  },
  approveVideo: (scope, proposal, key, at) => approveStudioVideoProposal({ ...scope, proposalId: proposal.proposalId, proposalDigest: proposal.proposalDigest, approved: true }, key, at),
  rejectVideo: async (scope, proposal, key, at) => rejectStudioVideoProposal({ ...scope, proposalId: proposal.proposalId, proposalDigest: proposal.proposalDigest }, key, at),
  useVideo: async (scope, proposal, compositionId, key, at) => admitStudioVideoTake({ ...scope, proposalId: proposal.proposalId, proposalDigest: proposal.proposalDigest, compositionId }, key, at),
});
