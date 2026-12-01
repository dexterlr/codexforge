/** Optional treatment only. The reviewed source and every baseline work item are
 * application-owned. A model chooses treatment links, never source authority. */
import { ScenePlanError, validateScenePlanResponse, type ScenePlanBinding, type ScenePlanInput, type ScenePlanResponse } from "./scene-plan-contract";
import { createScenePlanBaselineCoverage } from "./scene-plan-baseline-coverage";

type Digest = (value: unknown) => string;
export type SceneTreatmentInput = { input: ScenePlanInput; binding: ScenePlanBinding; response: ScenePlanResponse };
const fail = (message: string): never => { throw new ScenePlanError("SCENE_PLAN_INVALID", message); };
const kinds = ["camera", "lighting", "staging", "sound", "design"] as const;

/** Same bounded treatment-only output used by the completed championship. */
export function sceneTreatmentResponseSchema() {
  const text = (maxLength: number) => ({ type: "string", minLength: 1, maxLength });
  const object = (properties: Record<string, unknown>) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
  const list = (items: unknown, maxItems: number, minItems = 0) => ({ type: "array", minItems, maxItems, items });
  const refs = () => ({ ...list({ type: "string", pattern: "^W[1-9][0-9]*$" }, 128, 1), uniqueItems: true });
  const positions = { ...list({ type: "integer", minimum: 0, maximum: 5 }, 6, 1), uniqueItems: true };
  return object({ treatments: list(object({ purpose: text(160), description: text(600), sourceLabels: refs() }), 6, 1),
    suggestions: list(object({ kind: { type: "string", enum: kinds }, text: text(600), sourceLabels: refs(), treatmentIndexes: positions }), 8),
    unresolved: list(object({ question: text(320), sourceLabels: refs(), blocking: { type: "boolean" } }), 12) });
}

export function prepareSceneTreatment(args: SceneTreatmentInput, digest: Digest) {
  validateScenePlanResponse(args.response, args.input);
  if (args.response.format !== "studio-scene-baseline-plan-v1") return fail("Select a saved application baseline before requesting optional treatment.");
  const baseline = createScenePlanBaselineCoverage(args.input, args.binding, digest);
  const work = baseline.coverageItems.map((item, index) => ({ label: `W${index + 1}`, item }));
  const workLabels = new Map(work.map(({ label, item }) => [item.requiredWorkId, label]));
  const recordLabels = new Map(args.input.scene.records.map((r, index) => [r.id, `R${index + 1}`]));
  const groups: { workLabel: string | null; baselineMode: string | null; records: { label: string; type: string; text: string; speaker: string | null; dialogue: string | null; reason: string | null }[] }[] = [];
  let previousGroup = "";
  for (const record of args.input.scene.records) {
    if (record.groupId !== previousGroup) {
      const item = baseline.coverageItems.find(item => item.requiredWorkId === record.groupId);
      groups.push({ workLabel: workLabels.get(record.groupId) ?? null, baselineMode: item?.presentation.mode ?? null, records: [] });
      previousGroup = record.groupId;
    }
    groups.at(-1)!.records.push({ label: recordLabels.get(record.id)!, type: record.type, text: record.text,
      speaker: record.speakerId === null ? null : recordLabels.get(record.speakerId)!,
      dialogue: record.dialogueId === null ? null : recordLabels.get(record.dialogueId)!, reason: record.reason });
  }
  const labelsFor = (sourceIds: string[]) => work.filter(({ item }) => item.source.recordIds.some(id => sourceIds.includes(id))).map(item => item.label);
  const projection = {
    scene: { title: args.input.scene.title, groups },
    approvedContinuity: args.input.continuity.map((item, index) => ({ label: `C${index + 1}`, category: item.category, name: item.name, text: item.text, origin: item.origin.kind })),
    catalogue: args.input.assets.map((item, index) => ({ label: `A${index + 1}`, kind: item.kind, name: item.label })),
    capabilities: structuredClone(args.input.capabilities),
    instruction: "Suggest optional treatment for this saved baseline. Current treatment is unapproved context, not continuity.",
    currentTreatment: {
      summary: args.response.summary,
      treatments: args.response.shots.map(item => ({ purpose: item.purpose, description: item.description, sourceLabels: labelsFor(item.sourceIds) })),
      suggestions: args.response.suggestions.map(item => ({ kind: item.kind, text: item.text, sourceLabels: labelsFor(item.sourceIds), treatmentIndexes: item.shotIndexes })),
      unresolved: args.response.unresolved.map(item => ({ question: item.question, sourceLabels: labelsFor(item.sourceIds), blocking: item.blocking })),
    },
  };
  return { baseline, projection, work };
}

function exact(value: unknown, fields: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join() !== fields.split(",").sort().join()) return fail("Unexpected or missing optional-treatment fields.");
  return value as Record<string, unknown>;
}
function list(value: unknown, max: number, min = 0): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) return fail("Optional-treatment list is outside its supported bound.");
  return value;
}
function parseJson(raw: string): unknown {
  if (typeof raw !== "string" || new TextEncoder().encode(raw).length > 65_536 || raw.charCodeAt(0) === 0xfeff) return fail("The treatment response exceeds its unchanged bound.");
  let value: unknown; try { value = JSON.parse(raw); } catch { return fail("Treatment must be one complete JSON value."); }
  // Reject duplicate keys before JSON.parse's last-value behavior can hide them.
  const scopes: (Set<string> | null)[] = [];
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === "{" || c === "[") { scopes.push(c === "{" ? new Set() : null); if (scopes.length > 32) return fail("Treatment nesting exceeds its bound."); }
    else if (c === "}" || c === "]") scopes.pop();
    else if (c === '"') {
      const start = i++;
      while (i < raw.length) { if (raw[i] === "\\") i += 2; else if (raw[i] === '"') break; else i++; }
      let next = i + 1; while (/\s/u.test(raw[next] || "x")) next++;
      if (raw[next] === ":") { const key = JSON.parse(raw.slice(start, i + 1)), keys = scopes.at(-1); if (!keys || keys.has(key)) return fail("Duplicate treatment fields are rejected."); keys.add(key); }
    }
  }
  return value;
}

/** Deterministic W-label resolution is not a semantic repair: absent work stays
 * untreated. The unchanged baseline is derived separately from reviewed source.
 * Catalogue and operator questions are retained, not overwritten by the model. */
export function parseSceneTreatmentResponse(raw: string, args: SceneTreatmentInput, digest: Digest): ScenePlanResponse {
  const prepared = prepareSceneTreatment(args, digest), response = exact(parseJson(raw), "treatments,suggestions,unresolved");
  const byLabel = new Map(prepared.work.map(item => [item.label, item.item]));
  function sourceIds(value: unknown): string[] {
    const labels = list(value, 128, 1), seen = new Set<string>();
    for (const label of labels) { if (typeof label !== "string" || !byLabel.has(label) || seen.has(label)) return fail("Unknown or duplicate required-work label."); seen.add(label); }
    return prepared.work.filter(item => seen.has(item.label)).flatMap(item => item.item.source.recordIds);
  }
  const treatments = list(response.treatments, 6, 1).map(value => {
    const item = exact(value, "purpose,description,sourceLabels");
    return { purpose: item.purpose, description: item.description, sourceIds: sourceIds(item.sourceLabels), assetIndexes: [] };
  });
  const suggestions = list(response.suggestions, 8).map(value => {
    const item = exact(value, "kind,text,sourceLabels,treatmentIndexes");
    return { kind: item.kind, text: item.text, sourceIds: sourceIds(item.sourceLabels), shotIndexes: item.treatmentIndexes };
  });
  const unresolved = list(response.unresolved, 12).map(value => {
    const item = exact(value, "question,sourceLabels,blocking");
    return { question: item.question, sourceIds: sourceIds(item.sourceLabels), blocking: item.blocking };
  });
  // Do not silently drop user questions or truncate an oversized combined result.
  if (args.response.unresolved.length + unresolved.length > 12) return fail("The saved and proposed review questions exceed 12; the original baseline is unchanged.");
  return validateScenePlanResponse({ format: "studio-scene-baseline-plan-v1", summary: "Optional AI treatment — review required.",
    shots: treatments, assets: structuredClone(args.response.assets), suggestions,
    unresolved: [...structuredClone(args.response.unresolved), ...unresolved] }, args.input);
}
