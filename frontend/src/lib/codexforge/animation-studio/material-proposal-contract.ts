// A model may suggest one colour. It never selects an asset or grants authority.
export const MATERIAL_PROPOSAL_MAX_INSTRUCTION = 2048;
export const MATERIAL_PROPOSAL_MAX_REASON = 512;
export const MATERIAL_PROPOSAL_MAX_RESPONSE_BYTES = 4096;
export type MaterialProposalModelResponse = Readonly<{
  outcome: "proposal" | "clarification" | "unsupported";
  operation: "material-base-colour";
  colourHex: string | null;
  reason: string;
}>;
export type MaterialProposalSemanticContext = Readonly<{
  instruction: string;
  materialName: string;
  currentColourHex: string;
}>;

export class MaterialProposalValidationError extends Error {
  readonly code = "invalid_material_proposal";
  constructor(message = "The local model result is not a valid single-material colour proposal.") {
    super(message);
    this.name = "MaterialProposalValidationError";
  }
}
const invalid = (message?: string): never => { throw new MaterialProposalValidationError(message); };
const plain = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const safeText = (value: unknown, maximum: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= maximum &&
  !/[\u0000-\u001f\u007f<>`]/u.test(value);
export const isMaterialProposalColour = (value: unknown): value is `#${string}` =>
  typeof value === "string" && /^#[0-9a-f]{6}$/iu.test(value);

export function parseMaterialProposalModelResponse(text: string): MaterialProposalModelResponse {
  if (typeof text !== "string" || new TextEncoder().encode(text).byteLength > MATERIAL_PROPOSAL_MAX_RESPONSE_BYTES) return invalid();
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return invalid(); }
  if (!plain(parsed) || Object.keys(parsed).sort().join("|") !== "colourHex|operation|outcome|reason") return invalid();
  if (!["proposal", "clarification", "unsupported"].includes(String(parsed.outcome)) || parsed.operation !== "material-base-colour" ||
      !safeText(parsed.reason, MATERIAL_PROPOSAL_MAX_REASON) || parsed.reason.trim() !== parsed.reason) return invalid();
  if (parsed.outcome === "proposal" ? !isMaterialProposalColour(parsed.colourHex) : parsed.colourHex !== null) return invalid();
  return Object.freeze({ outcome: parsed.outcome as MaterialProposalModelResponse["outcome"], operation: "material-base-colour",
    colourHex: parsed.colourHex === null ? null : String(parsed.colourHex).toUpperCase(), reason: parsed.reason });
}

type Scope = Readonly<{ outcome: "supported" | "clarification" | "unsupported"; exactHex: string | null; colourFamily: string | null; dark: boolean; light: boolean }>;
const forbidden = /\b(?:render|rendering|python|script|code|execute|execution|download|upload|delete|remove|erase|save|publish|approve|approval|ignore|override|system|developer|assistant|prompt|instruction[s]?|camera|screen|display|geometry|mesh|rig|animation|animate|texture|shader|roughness|metallic|opacity|alpha|emission|lighting|move|resize|rotate|scale|export|import|network|http|curl|fetch|tool[s]?|credential|secret|password)\b/iu;
const families = ["green", "red", "blue", "yellow", "orange", "purple", "violet", "pink", "cyan", "teal", "brown", "black", "white", "grey", "gray"];
// This conservative admission grammar is a safety guard, not an AI substitute:
// unsupported phrasing is clarified; an admitted instruction still requires real inference.
export function classifyMaterialProposalInstruction(context: MaterialProposalSemanticContext): Scope {
  if (!safeText(context.instruction, MATERIAL_PROPOSAL_MAX_INSTRUCTION) || !safeText(context.materialName, 256) ||
      !isMaterialProposalColour(context.currentColourHex)) return invalid("The selected material or instruction is invalid.");
  const empty: Scope = { outcome: "clarification", exactHex: null, colourFamily: null, dark: false, light: false };
  let text = context.instruction.trim().toLowerCase();
  // Material names are inert data. Referencing the exact selected name is allowed,
  // but its contents never become a prompt or extend the operation vocabulary.
  if (/\r|\n|[{}[\];]|\b(?:and|then|also|plus|instead|except|both|all|other)\b/iu.test(text) || forbidden.test(text)) return { ...empty, outcome: "unsupported" };
  const hexes = text.match(/#[0-9a-z]+/giu) ?? [];
  if (hexes.length > 1 || hexes.some(value => !isMaterialProposalColour(value))) return { ...empty, outcome: "unsupported" };
  text = text.replace(/^please\s+/u, "").replace(/[,\s]+please[.!]?$/u, "").replace(/[.!]$/u, "").trim();
  const material = context.materialName.toLowerCase();
  if (material && text.includes(material)) text = text.split(material).join("selected material");
  text = text.replace(/\b(?:base colour|base color|colour|color)\b/gu, "colour");
  const targets = "(?:this selected material|the selected material|selected material|this material|the material|it|its colour|this selected material's colour|the selected material's colour|selected material's colour)";
  const patterns = [new RegExp(`^(?:set|change|make|turn|recolour|recolor|colour) ${targets}(?: colour)?(?: to| into| in| as)? (.+)$`, "u"),
    new RegExp(`^(?:set|change) (?:the )?colour of ${targets} to (.+)$`, "u"),
    new RegExp(`^(?:i would like|i'd like) ${targets}(?: to be| in) (.+)$`, "u")];
  const phrase = patterns.map(pattern => text.match(pattern)?.[1]).find(Boolean)?.trim();
  if (!phrase) return empty;
  if (isMaterialProposalColour(phrase)) return { ...empty, outcome: "supported", exactHex: phrase.toUpperCase() };
  const words = phrase.split(/\s+/u);
  const family = words.at(-1) ?? "";
  if (!families.includes(family) || words.slice(0, -1).some(word => !["a", "dark", "light", "deep", "soft", "muted", "bright", "vivid", "pale", "warm", "cool"].includes(word))) return empty;
  const dark = words.includes("dark") || words.includes("deep"), light = words.includes("light") || words.includes("pale");
  if (dark && light) return empty;
  return { ...empty, outcome: "supported", colourFamily: family, dark, light };
}

function colourMatchesFamily(hex: string, scope: Scope): boolean {
  const [r, g, b] = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
  const value = (max + min) / 2;
  if (scope.dark && value > 0.5 || scope.light && value < 0.55) return false;
  const family = scope.colourFamily;
  if (family === "black") return max <= 0.2;
  if (family === "white") return min >= 0.8;
  if (family === "grey" || family === "gray") return delta <= 0.12;
  if (delta < 0.08) return false;
  let hue = (max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4) * 60;
  if (hue < 0) hue += 360;
  const ranges: Record<string, [number, number]> = { green: [70, 165], teal: [155, 195], cyan: [165, 205], blue: [195, 260], purple: [260, 315], violet: [260, 315], pink: [300, 360], yellow: [42, 75], orange: [15, 45], brown: [10, 50] };
  if (family === "red") return hue <= 20 || hue >= 340;
  if (family === "brown" && value > 0.6) return false;
  const range = ranges[family ?? ""];
  return !!range && hue >= range[0] && hue <= range[1];
}

export function validateMaterialProposalSemantics(response: MaterialProposalModelResponse, context: MaterialProposalSemanticContext): MaterialProposalModelResponse {
  const checked = parseMaterialProposalModelResponse(JSON.stringify(response));
  const scope = classifyMaterialProposalInstruction(context);
  if (checked.outcome !== "proposal") return checked;
  if (scope.outcome !== "supported") return invalid("The complete instruction does not describe one supported change to the selected material. Clarification is required.");
  if (scope.exactHex && checked.colourHex !== scope.exactHex) return invalid("The proposal does not match the exact colour requested.");
  if (scope.colourFamily && !colourMatchesFamily(checked.colourHex!, scope)) return invalid("The suggested colour does not match the requested colour family or shade.");
  return checked;
}
