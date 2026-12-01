import { classifyMaterialProposalInstruction, isMaterialProposalColour, validateMaterialProposalSemantics } from "./material-proposal-contract";
import type { StudioChatImageSettings, StudioChatVideoSettings } from "./studio-chat-contract";
import { assertStudioChatEditInstruction, validateStudioChatEditIntent, type StudioChatEditIntent, type StudioChatEditContext } from "./studio-chat-edit-contract";

export type StudioChatModelContext = Readonly<{
  projectName: string;
  source: Readonly<{ label: string; version: number; materialName: string; currentColourHex: string }> | null;
  selectionName: string | null;
  operation: Readonly<{ jobId: string; state: string; materialName: string; before: string; after: string; sourceVersion: number; outputVersion: number | null; reopened: boolean; onlyIntendedChange: boolean }> | null;
  image?: Readonly<{ enabled: boolean; modelLabel: string; width: number; height: number; selected: Readonly<{ label: string; version: number; width: number; height: number }> | null }>;
  video?: Readonly<{ enabled: boolean; modelLabel: string; selected: Readonly<{ label: string; version: number; width: number; height: number }> | null }>;
  editorial?: Readonly<{ enabled: boolean; selected: StudioChatEditContext | null }>;
}>;
export type StudioChatModelInput = Readonly<{
  context: StudioChatModelContext;
  history: readonly Readonly<{ role: "user" | "assistant"; text: string }>[];
  instruction: string;
  requestId: string;
  signal?: AbortSignal;
}>;
export type StudioChatModelResponse = Readonly<{
  kind: "reply" | "clarification" | "unsupported" | "proposal" | "image-proposal" | "video-proposal" | "edit-proposal" | "explanation";
  text: string;
  colourHex: string | null;
  image?: StudioChatImageSettings | null;
  video?: StudioChatVideoSettings | null;
  edit?: StudioChatEditIntent | null;
}>;
export class StudioChatModelValidationError extends Error {
  readonly code = "invalid_studio_conversation";
  constructor(message = "The local conversation result did not pass its bounded planning contract. No action was prepared.") {
    super(message); this.name = "StudioChatModelValidationError";
  }
}
const invalid = (message?: string): never => { throw new StudioChatModelValidationError(message); };
const privateLocation = /(?:[a-z]:[\\/]|\\\\|(?:https?|file):\/\/|(?:^|\s)\/(?:home|users|mnt|tmp|etc|var)\/)/iu;
const textIsSafe = (value: unknown): value is string => typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= 2048 && !/[\u0000-\u001f\u007f<>`]/u.test(value) && !privateLocation.test(value);
const successful = (operation: StudioChatModelContext["operation"]): boolean => !!operation && operation.state === "COMPLETED" && operation.reopened && operation.onlyIntendedChange && operation.outputVersion === operation.sourceVersion + 1;
const applicationCheck = (kind: "clarification" | "unsupported", text: string): StudioChatModelResponse => Object.freeze({ kind, text, colourHex: null });
// This guards model OUTPUT, never routes a user message around genuine inference.
// Conservative clauses keep a truthful denial from excusing a subsequent positive offer.
const unavailableEdit = /\b(?:textures?|shaders?|roughness|metallic|metalness|opacity|alpha|emission|specular|other (?:material )?propert(?:y|ies)|geometry|meshes?|rig(?:ging)?|anatomy|animation|camera|lighting|protected screen|screen geometry|image generation|video generation|photoshop|after effects|premiere|unreal)\b/iu;
const editOrOffer = /\b(?:edit(?:ing|s)?|adjust(?:ing|ments?)?|modif(?:y|ying|ications?)|chang(?:e|es|ing)|appl(?:y|ying)|add(?:ing)?|generat(?:e|ing|ion)|render(?:ing)?|animat(?:e|ing)|creat(?:e|ing)|connect(?:ed|ing|ion)?|support(?:ed|s)?|offer(?:s|ing)?|available|possible|enable(?:d)?|would you like|are you interested|shall we|let['’]s|can|could|will)\b/iu;
const explicitDenial = /\b(?:(?:cannot|can['’]t|unable to|not able to|do not|don['’]t|does not|doesn['’]t|will not|won['’]t|must not|should not)\s+(?:currently\s+)?(?:perform|edit|adjust|modify|change|apply|add|generate|render|animate|create|connect|offer|support|provide)|not\s+(?:currently\s+)?(?:available|supported|implemented|connected|possible|enabled|editable)|unavailable|unsupported|unimplemented|disconnected)\b/iu;
function offersUnavailableCapability(text: string, imageEnabled = false): boolean {
  return text.split(/[.!?;]|\b(?:but|however|although|though|yet|whereas|while|nevertheless)\b|(?:,|\band\b)\s*(?=[^,.;!?]{0,256}\b(?:can|could|will|shall|may|is|are|available|possible|supported|connected)\b)/iu).some(clause => {
    const checked = imageEnabled ? clause.replace(/\bimage generation\b/giu, "local stills") : clause;
    const imageDescription = imageEnabled && /\b(?:image|picture|photo|illustration|prompt)\b/iu.test(clause);
    const unavailable = imageDescription ? /\b(?:video generation|photoshop|after effects|premiere|unreal|object layers|layered-image reconstruction)\b/iu : unavailableEdit;
    if (!unavailable.test(checked) || !editOrOffer.test(checked)) return false;
    if (explicitDenial.test(clause) || /^\s*(?:there (?:is|are) )?no\s+(?:texture|shader|roughness|geometry|animation|camera|lighting|image|video|photoshop|premiere|unreal)\b/iu.test(clause)) return false;
    // Planning an explicitly external/future workflow is not claiming an installed connection.
    if (/\b(?:future|external|offline|unconnected)\b/iu.test(clause) && /\b(?:plan|workflow|brief|require|needs?)\b/iu.test(clause) && explicitDenial.test(text)) return false;
    return true;
  });
}

/** Text is presentation only. No model value grants source, approval or execution authority. */
export function parseStudioChatModelResponse(text: string, context: StudioChatModelContext, instruction: string): StudioChatModelResponse {
  if (typeof text !== "string" || new TextEncoder().encode(text).byteLength > 8192) return invalid();
  let value: unknown;
  try { value = JSON.parse(text); } catch { return invalid(); }
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid("Conversation response shape rejected: object=false. No action was prepared.");
  const keys = Object.keys(value);
  if (!["kind", "text", "colourHex"].every(key => keys.includes(key)) || keys.some(key => !["kind", "text", "colourHex", "image", "video", "edit"].includes(key))) return invalid(`Conversation response keys rejected: kind_present=${keys.includes("kind")}; text_present=${keys.includes("text")}; colour_present=${keys.includes("colourHex")}; unknown_keys=${keys.some(key => !["kind", "text", "colourHex", "image", "video", "edit"].includes(key))}. No action was prepared.`);
  const v = value as Record<string, unknown>;
  const kindValid = ["reply", "clarification", "unsupported", "proposal", "image-proposal", "video-proposal", "edit-proposal", "explanation"].includes(String(v.kind));
  if (!kindValid || !textIsSafe(v.text)) return invalid(`Conversation response fields rejected: kind_valid=${kindValid}; text_safe=${textIsSafe(v.text)}. No action was prepared.`);
  if (v.kind === "proposal" ? !isMaterialProposalColour(v.colourHex) : v.colourHex !== null) return invalid("Conversation response colour shape rejected. No action was prepared.");
  if (v.kind !== "image-proposal" && v.image !== undefined && v.image !== null) return invalid("Only a bounded image proposal may contain image settings.");
  if (v.kind !== "video-proposal" && v.video !== undefined && v.video !== null) return invalid("Only a bounded video proposal may contain motion settings.");
  if (v.kind !== "edit-proposal" && v.edit !== undefined && v.edit !== null) return invalid("Only a reviewed timeline proposal may contain editorial values.");
  if (v.kind === "explanation" && !context.operation) return invalid("No recorded native operation was supplied for this explanation.");
  // Completion is a property of the canonical operation, not the model's prose.
  // Disallow first-person execution claims and ungrounded successful outcomes in every response kind.
  const claimsCompletion = /\b(?:i|we)(?: have|'ve)?\s+(?:changed|edited|saved|created|applied|completed|rendered|generated|published|reopened|verified)\b|\b(?:successfully|successfully saved|only (?:the )?intended (?:property|change)|was (?:changed|saved|applied|completed|reopened|verified)|has been (?:changed|saved|applied|completed|reopened|verified))\b/iu.test(v.text);
  if (claimsCompletion && (v.kind !== "explanation" || !successful(context.operation))) return invalid("A completion claim requires an explanation bound to the verified recorded result; it cannot describe a new proposal as executed.");
  if (/\b(?:rendered|generated|published)\s+(?:a |the |your )?(?:video|image|film|take|animation)\b/iu.test(v.text)) return invalid("This conversation did not produce media or publish a Take.");
  if (v.kind === "edit-proposal") {
    if (!context.editorial?.enabled) return applicationCheck("unsupported", "Reviewed timeline edits are unavailable in this conversation.");
    if (!context.editorial.selected) return applicationCheck("clarification", "Select one saved timeline layer explicitly, then request its title text, audio gain or exact move. A message cannot select a target for you.");
    let intent: StudioChatEditIntent;
    try { intent = validateStudioChatEditIntent(v.edit); assertStudioChatEditInstruction(instruction, intent, context.editorial.selected.layerType); }
    catch { return applicationCheck("clarification", "Please request one clear change to the selected layer: title text, relative or absolute gain in dB, or a move in exact seconds. Compound or ambiguous requests are not partially applied."); }
    if (!context.editorial.selected.supported.includes(intent.kind)) return applicationCheck("clarification", "The selected layer does not support that change. Select an eligible saved layer and request only one supported property.");
    if (offersUnavailableCapability(v.text, false)) return applicationCheck("unsupported", "Only selected title text, audio gain and exact timeline movement are supported here. No geometry, native animation or other property change was prepared.");
    return Object.freeze({ kind: "edit-proposal", text: v.text, colourHex: null, edit: intent });
  }
  if (v.kind === "video-proposal") {
    if (!context.video?.enabled) return applicationCheck("unsupported", "The local image-to-video workflow is unavailable. Your brief is retained; no generation was submitted.");
    if (!context.video.selected) return applicationCheck("clarification", "Select one saved project PNG explicitly, then describe its motion. Conversation text cannot select an image for you.");
    const m = v.video as Record<string, unknown> | null;
    if (!m || typeof m !== "object" || Array.isArray(m) || Object.keys(m).sort().join() !== "cameraInstruction,prompt,seed" || !textIsSafe(m.prompt) || m.prompt.length > 1024 || !textIsSafe(m.cameraInstruction) || m.cameraInstruction.length > 512 || !Number.isSafeInteger(m.seed) || Number(m.seed) < 0 || Number(m.seed) > 4294967295) return invalid("Video proposals accept only bounded motion text, camera instruction and seed. Workflow graphs, paths, models and approval are application-owned.");
    if (/\b(?:guarantee(?:d)?|exact(?:ly)? preserv|pixel.perfect|protected screen|editable geometry|animation keys)\b/iu.test(v.text)) return invalid("The video model cannot guarantee exact preservation or editable animation.");
    return Object.freeze({ kind: "video-proposal", text: v.text, colourHex: null, video: Object.freeze({ prompt: m.prompt, cameraInstruction: m.cameraInstruction, seed: m.seed as number }) });
  }
  const capabilityText = context.video?.enabled ? v.text.replace(/\bvideo generation\b/giu, "qualified local clips") : v.text;
  if (offersUnavailableCapability(capabilityText, context.image?.enabled === true)) return applicationCheck("unsupported", "Studio's capability check: The model offered an editing option that is not connected here. Supported actions are limited to the selected eligible material's base colour and configured, explicitly approved image or short video workflows. Native geometry and animation editing are unavailable through chat. No action was prepared; your original request is retained.");
  if (v.kind === "image-proposal") {
    if (!context.image?.enabled) return applicationCheck("unsupported", "Local image generation is not configured here. Your image brief is retained; no engine job was submitted.");
    const im = v.image as Record<string, unknown> | null;
    if (!im || typeof im !== "object" || Array.isArray(im) || Object.keys(im).sort().join() !== "cfg,denoise,height,negativePrompt,operation,prompt,seed,steps,width") return invalid("The image proposal must contain only bounded generation settings, never workflows, paths or execution authority.");
    if (!["text-to-image", "image-to-image"].includes(String(im.operation)) || !textIsSafe(im.prompt) || typeof im.negativePrompt !== "string" || im.negativePrompt.length > 1024 || im.negativePrompt && !textIsSafe(im.negativePrompt)) return invalid("The image prompt or operation is invalid.");
    if (im.width !== 512 || im.height !== 512 || !Number.isSafeInteger(im.seed) || Number(im.seed) < 0 || Number(im.seed) > 4294967295 || !Number.isSafeInteger(im.steps) || Number(im.steps) < 1 || Number(im.steps) > 30 || typeof im.cfg !== "number" || !Number.isFinite(im.cfg) || im.cfg < 1 || im.cfg > 15 || typeof im.denoise !== "number" || !Number.isFinite(im.denoise) || im.denoise < 0.05 || im.denoise > (im.operation === "image-to-image" ? 0.95 : 1)) return invalid("The image settings exceed the bounded local workflow limits.");
    if (im.operation === "image-to-image" && !context.image.selected) return applicationCheck("clarification", "Select one displayed project image as the revision reference, then ask again. I cannot resolve which image you mean from conversation prose alone; no job was submitted.");
    if (im.operation === "text-to-image" && im.denoise !== 1) return invalid("Text-to-image requires the reviewed full-denoise setting.");
    if (im.operation === "text-to-image" && /\b(?:that|this|previous|original|selected)\s+image\b|\b(?:revise|revision|variation|modify)\b/iu.test(instruction)) return applicationCheck("clarification", "This sounds like a reference-based revision. Select the exact displayed image and request an image-to-image plan; no new text-only generation was prepared.");
    return Object.freeze({ kind: "image-proposal", text: v.text, colourHex: null, image: Object.freeze({ ...im }) as StudioChatImageSettings });
  }
  if (v.kind === "proposal") {
    if (!context.source) return applicationCheck("clarification", "Studio's safety check: Select and inspect one eligible material before requesting a colour proposal. No action was prepared; your original request is retained.");
    const semanticContext = { instruction, materialName: context.source.materialName, currentColourHex: context.source.currentColourHex };
    // The existing grammar is unchanged, and sees the ORIGINAL current message only.
    if (classifyMaterialProposalInstruction(semanticContext).outcome !== "supported") return applicationCheck("clarification", "Studio's safety check: The original request does not identify one supported colour change in the required single-sentence form. Please restate only that change, for example: Set the selected material to a muted teal. No action was prepared; your original request is retained. Review and native application remain separate.");
    const proposal = validateMaterialProposalSemantics({ outcome: "proposal", operation: "material-base-colour", colourHex: v.colourHex as string, reason: "Structured conversation colour suggestion; explicit review remains required." }, semanticContext);
    if (proposal.colourHex === context.source.currentColourHex.toUpperCase()) return invalid("This suggestion would not change the selected material.");
    v.colourHex = proposal.colourHex;
  }
  if (v.kind === "explanation") {
    const op = context.operation!;
    if (op.state === "COMPLETED" && !successful(op)) return invalid("The saved operation has no verified reopened native result.");
    // Explicit colour values in a result explanation must originate in its recorded before/after facts.
    const colours = v.text.match(/#[0-9a-f]{6}\b/giu) ?? [];
    if (colours.some(colour => ![op.before.toUpperCase(), op.after.toUpperCase()].includes(colour.toUpperCase()))) return invalid("The explanation introduced a colour not present in the recorded operation.");
  }
  return Object.freeze({ kind: v.kind as StudioChatModelResponse["kind"], text: v.text, colourHex: v.colourHex as string | null });
}
