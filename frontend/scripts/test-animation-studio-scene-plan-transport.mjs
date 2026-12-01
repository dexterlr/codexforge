// Focused source-bound profile/transport checks. All responses and accounting are
// in-memory test doubles; no native ledger is initialized and no socket is opened.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import crypto from "node:crypto";
import http from "node:http";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createStudioTestLoader, blockStudioTestNetwork } from "./animation-studio-test-loader.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = Module.createRequire(import.meta.url), wire = require("./animation-studio-local-ai.cjs");
const loader = createStudioTestLoader(root), contract = loader.load("@/lib/codexforge/animation-studio/scene-plan-contract");
const networkAttempts = blockStudioTestNetwork(), checks = [], h = value => crypto.createHash("sha256").update(value).digest("hex");
async function check(name, fn) { await fn(); checks.push(name); }
const id = n => String(n).repeat(64);
const input = { format: "studio-scene-plan-input-v1", scene: { title: "INT. HALL - DAY", records: [
  { id: id(1), type: "heading", text: "INT. HALL - DAY", groupId: id(1), speakerId: null, dialogueId: null, reason: null },
  { id: id(2), type: "action", text: "Ari sets the parcel down, then steps away. Do not open it.", groupId: id(2), speakerId: null, dialogueId: null, reason: null },
] }, continuity: [], assets: [], capabilities: [{ id: "unreal", label: "Unreal", status: "not-connected", operations: [], limitation: "Integration is unavailable." }], instruction: "Propose a readable production plan.", previousProposal: null };
const schema = contract.scenePlanResponseSchema(), body = wire.makeScenePlanBody(input, schema);
const config = { enabled: true, origin: wire.ORIGIN, model: wire.SCENE_PLAN_MODEL, modelDigest: wire.SCENE_PLAN_MODEL_DIGEST,
  profile: wire.SCENE_PLAN_PROFILE, sceneSchemaSha256: h(JSON.stringify(schema)), requestBudgetRoot: "C:\\synthetic-only\\scene-plan\\ledger", maximumRequests: 12,
  policyId: "a".repeat(64), policyBindingPath: "C:\\synthetic-only\\scene-plan\\anchor.json" };
const response = { format: "studio-scene-production-plan-v1", summary: "Place the parcel and preserve the instruction not to open it.", shots: [
  { purpose: "Establish the hall and parcel placement.", description: "Ari sets the parcel down, then steps away. The parcel remains closed.", sourceIds: [id(1), id(2)], assetIndexes: [] },
], assets: [], suggestions: [], unresolved: [] };
const clone = x => structuredClone(x);
const envelope = () => ({ model: wire.SCENE_PLAN_MODEL, done: true, done_reason: "stop", prompt_eval_count: 1800, eval_count: 400, message: { role: "assistant", content: JSON.stringify(response) } });
const transportPath = path.join(root, "src/lib/codexforge/animation-studio/material-proposal-transport.server.ts");
const source = fs.readFileSync(transportPath, "utf8"), item = new Module(transportPath);
let state = { used: 0, outcomes: [], owner: null, dispatches: 0, status: "ready" }, events = [], reply = envelope(), tagDigest = config.modelDigest, mode = "normal";
class PolicyError extends Error { constructor(code) { super(code); this.code = code; } }
const ledger = {
  MaterialProposalPolicyError: PolicyError,
  readMaterialProposalPolicyStatus: () => ({ state: state.owner ? "busy" : state.status, maximum: 12, used: state.used, remaining: 12 - state.used, reason: null }),
  admitMaterialProposalRequest: (c, requestId, requestDigest) => { assert.deepEqual(c, config); if (state.owner) throw new PolicyError("busy"); const lease = { requestId, sequence: ++state.used, requestDigest }; state.owner = lease; events.push("admit"); return lease; },
  markMaterialProposalDispatch: lease => { assert.equal(state.owner, lease); state.dispatches++; events.push("dispatch"); },
  completeMaterialProposalRequest: (lease, outcome) => { assert.equal(state.owner, lease); state.outcomes.push(outcome); state.owner = null; events.push(outcome); },
  retainMaterialProposalUnresolved: (lease, outcome) => { assert.equal(state.owner, lease); state.outcomes.push(`unresolved:${outcome}`); events.push("unresolved"); },
};
item.filename = transportPath; item.paths = Module._nodeModulePaths(path.dirname(transportPath));
item.require = specifier => {
  if (specifier === "server-only") return {};
  if (specifier === "./material-proposal-ledger.server") return ledger;
  if (specifier.endsWith("animation-studio-local-ai.cjs")) return wire;
  if (specifier.startsWith(".")) return loader.load(path.resolve(path.dirname(transportPath), specifier));
  assert.ok(Module.isBuiltin(specifier)); return require(specifier);
};
item._compile(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText, transportPath);
const api = item.exports;
const selected = { configuration: config, request: async ({ operation, body: requestBody, signal }) => {
  events.push(operation); signal?.throwIfAborted();
  if (operation === "tags") return { statusCode: 200, body: JSON.stringify({ models: [{ name: config.model, digest: tagDigest }] }), responseBytes: 170 };
  assert.equal(operation, "scene-plan"); wire.validateScenePlanBody(requestBody, config);
  if (mode === "timeout") throw Object.assign(new Error("synthetic timeout"), { code: "LOCAL_AI_TIMEOUT" });
  if (mode === "cancel") throw Object.assign(new Error("synthetic cancel"), { code: "LOCAL_AI_CANCELLED" });
  const raw = JSON.stringify(reply); return { statusCode: mode === "redirect" ? 302 : 200, body: raw, responseBytes: Buffer.byteLength(raw) };
} };
function reset() { state = { used: 0, outcomes: [], owner: null, dispatches: 0, status: "ready" }; events = []; reply = envelope(); tagDigest = config.modelDigest; mode = "normal"; }
async function request() { return api.requestScenePlan({ input, requestId: "b".repeat(64) }); }
await check("scene planning is default-off and does not touch personal policy/readiness", async () => { const result = await api.getScenePlanAvailability(); assert.equal(result.configured, false); assert.equal(result.policy.state, "unconfigured"); assert.deepEqual(events, []); });
Object.defineProperty(process, wire.SCENE_PLAN_CAPABILITY, { value: selected, configurable: true });
try {
  await check("exact opt-in configuration and twelve-attempt pin", () => { assert.deepEqual(wire.validateScenePlanConfiguration(config), config); for (const patch of [{ model: wire.MODEL }, { modelDigest: wire.MODEL_DIGEST }, { origin: "http://localhost:11434" }, { maximumRequests: 13 }, { profile: "other" }, { extra: true }]) assert.throws(() => wire.validateConfiguration({ ...config, ...patch })); });
  await check("schema pin is separate from durable identity; model/profile are durably bound", () => { const a = wire.policyBindingRecord(config), b = wire.policyBindingRecord({ ...config, sceneSchemaSha256: "c".repeat(64) }); assert.deepEqual(a, b); assert.equal(a.profile, wire.SCENE_PLAN_PROFILE); assert.equal(a.model, config.model); });
  await check("canonical production serializer with supported Llama settings and no think/tools", () => { const parsed = wire.validateScenePlanBody(body, config); assert.equal(parsed.model, config.model); assert.equal(parsed.options.num_predict, 4096); assert.equal(parsed.options.temperature, 0); assert.equal(Object.hasOwn(parsed, "think"), false); assert.equal(Object.hasOwn(parsed, "tools"), false); assert.deepEqual(JSON.parse(parsed.messages[1].content), input); });
  await check("byte measurements are exact; token estimate explicitly not actual tokenization", () => { const m = wire.measureScenePlanRequest(input, schema); assert.equal(m.httpBytes, Buffer.byteLength(body)); assert.equal(m.userBytes, Buffer.byteLength(JSON.stringify(input))); assert.equal(m.schemaBytes, Buffer.byteLength(JSON.stringify(schema))); assert.equal(m.exactTokenizerCount, null); assert.ok(m.estimatedInputTokens + m.outputTokens <= m.contextTokens); assert.ok(m.contextTokens <= 16384); assert.match(m.method, /not actual tokenization/); });
  for (const [name, change] of [["unexpected tool", b => b.tools = []], ["reasoning option", b => b.think = false], ["wrong model", b => b.model = wire.MODEL], ["larger context", b => b.options.num_ctx = 32768], ["larger output", b => b.options.num_predict = 4097], ["wrong schema", b => b.format.properties.extra = { type: "string" }], ["different system", b => b.messages[0].content += "x"]]) await check(`wire rejects ${name}`, () => { const b = JSON.parse(body); change(b); assert.throws(() => wire.validateScenePlanBody(JSON.stringify(b), config)); });
  await check("full source capacity remains valid; context rejection does not truncate or dispatch", async () => { reset(); const i = clone(input); i.scene.records[1].text = "x".repeat(16384 - Buffer.byteLength(i.scene.records[0].text)); contract.validateScenePlanInput(i); const before = JSON.stringify(i); await assert.rejects(api.requestScenePlan({ input: i, requestId: "b".repeat(64) }), e => e.code === "local_ai_input_capacity"); assert.equal(JSON.stringify(i), before); assert.deepEqual(events, []); });
  await check("wrong references reject before any metadata or claim", async () => { reset(); const i = clone(input); i.scene.records[1].groupId = "0".repeat(64); await assert.rejects(api.requestScenePlan({ input: i, requestId: "b".repeat(64) })); assert.deepEqual(events, []); });
  await check("source unicode survives exactly; malformed surrogates rejected", () => { const i = clone(input); i.scene.records[1].text = "Zoë pauses — then says ‘no’ to 🐈.\n"; const b = wire.makeScenePlanBody(i, schema); assert.equal(JSON.parse(JSON.parse(b).messages[1].content).scene.records[1].text, i.scene.records[1].text); i.scene.records[1].text = "\ud800"; assert.throws(() => wire.makeScenePlanBody(i, schema)); });
  await check("changed configured schema rejects before dispatch", async () => { const bad = { ...selected, configuration: { ...config, sceneSchemaSha256: "c".repeat(64) } }; Object.defineProperty(process, wire.SCENE_PLAN_CAPABILITY, { value: bad, configurable: true }); reset(); await assert.rejects(request()); assert.deepEqual(events, []); Object.defineProperty(process, wire.SCENE_PLAN_CAPABILITY, { value: selected, configurable: true }); });
  await check("one exact metadata request precedes durable admission and one dispatch", async () => { reset(); const result = await request(); assert.deepEqual(result.response, response); assert.deepEqual(result.usage, { promptTokens: 1800, outputTokens: 400, contextTokens: JSON.parse(body).options.num_ctx, outputLimit: 4096 }); assert.deepEqual(events, ["tags", "admit", "dispatch", "scene-plan", "completed"]); assert.equal(state.used, 1); assert.equal(state.owner, null); assert.equal(result.provenance.modelDigest, config.modelDigest); });
  await check("digest mismatch consumes no inference attempt", async () => { reset(); tagDigest = "0".repeat(64); await assert.rejects(request()); assert.deepEqual(events, ["tags"]); assert.equal(state.used, 0); });
  for (const status of ["exhausted", "recovery-required", "busy"]) await check(`${status} blocks before metadata or dispatch`, async () => { reset(); state.status = status; await assert.rejects(request()); assert.deepEqual(events, []); });
  for (const [name, alter] of [["genuine tool invocation", e => e.message.tool_calls = [{ function: { name: "execute", arguments: {} } }]], ["empty tool metadata", e => e.message.tool_calls = []], ["envelope tools", e => e.tool_calls = []], ["extra proposal field", e => e.message.content = JSON.stringify({ ...response, execute: true })], ["unknown source", e => { const r = clone(response); r.shots[0].sourceIds = ["e".repeat(64)]; e.message.content = JSON.stringify(r); }], ["missing token metadata", e => delete e.prompt_eval_count], ["output over ceiling", e => e.eval_count = 4097], ["service warning", e => e.warning = "synthetic"], ["truncation flag", e => e.prompt_truncated = true]]) await check(`completed ${name} rejected and remains counted`, async () => { reset(); alter(reply); await assert.rejects(request()); assert.equal(state.used, 1); assert.equal(state.dispatches, 1); assert.equal(state.owner, null); assert.deepEqual(state.outcomes, ["failed"]); });
  for (const [name, alter] of [["wrong model", e => e.model = wire.MODEL], ["missing done", e => delete e.done], ["length termination", e => e.done_reason = "length"]]) await check(`unconfirmed ${name} retains owner and blocks new calls`, async () => { reset(); alter(reply); await assert.rejects(request()); assert.ok(state.owner); const before = events.length; await assert.rejects(request()); assert.equal(events.length, before); assert.equal(state.used, 1); });
  for (const failed of ["timeout", "cancel", "redirect"]) await check(`${failed} has no retry and retains uncertain owner`, async () => { reset(); mode = failed; await assert.rejects(request()); assert.equal(state.used, 1); assert.equal(state.dispatches, 1); assert.ok(state.owner); });
  await check("cancellation before admission has no metadata or claim", async () => { reset(); const controller = new AbortController(); controller.abort(); await assert.rejects(api.requestScenePlan({ input, requestId: "b".repeat(64), signal: controller.signal })); assert.deepEqual(events, []); });
  await check("synthetic requester excludes model and personal ports", () => { for (const port of [11434, 3379]) assert.throws(() => wire.createSyntheticRequester(config, { port, timeoutMs: 20 })); });
  await check("scene profile cannot install as accepted personal capability", () => assert.throws(() => wire.installCapability(config, {})));
  const deniedHttp = http.request; let httpCalls = [], syntheticPayload = "{}", hang = false;
  http.request = (options, callback) => { assert.equal(options.hostname, "127.0.0.1"); assert.equal(options.port, 53127); httpCalls.push(options); const req = new EventEmitter(); req.destroy = error => { if (error) req.emit("error", error); }; req.end = () => { if (hang) return; queueMicrotask(() => { const res = new EventEmitter(); res.statusCode = 200; res.complete = true; res.destroy = () => {}; callback(res); res.emit("data", Buffer.from(syntheticPayload)); res.emit("end"); }); }; return req; };
  try {
    const requester = wire.createSyntheticRequester(config, { port: 53127, timeoutMs: 15 });
    await check("actual private requester retains GET tags / POST chat and response cap", async () => { await requester({ operation: "tags", body: null, signal: undefined }); await requester({ operation: "scene-plan", body, signal: undefined }); assert.deepEqual(httpCalls.map(c => [c.path, c.method]), [["/api/tags", "GET"], ["/api/chat", "POST"]]); syntheticPayload = "x".repeat(65537); await assert.rejects(requester({ operation: "tags", body: null, signal: undefined }), e => e.code === "LOCAL_AI_OVERSIZED"); });
    await check("actual requester rejects other operations before HTTP", async () => { const before = httpCalls.length; for (const operation of ["proposal", "conversation", "production-plan", "generate", "show"]) await assert.rejects(requester({ operation, body, signal: undefined })); assert.equal(httpCalls.length, before); });
    await check("actual private requester timeout closes once without retry", async () => { hang = true; const before = httpCalls.length; await assert.rejects(requester({ operation: "tags", body: null, signal: undefined }), e => e.code === "LOCAL_AI_TIMEOUT"); assert.equal(httpCalls.length, before + 1); });
  } finally { http.request = deniedHttp; }
  await check("unchanged personal model pins and old wire limits", () => { assert.equal(wire.MODEL, "gpt-oss:20b"); assert.equal(wire.MODEL_DIGEST, "17052f91a42e97930aa6e28a6c6c06a983e6a58dbb00434885a0cf5313e376f7"); const b = wire.makeBody({ sourceRef: "a".repeat(64), sourceVersion: 1, materialName: "Clay", currentColourHex: "#112233", operation: "material-base-colour", instruction: "Use blue." }); assert.equal(JSON.parse(b).model, wire.MODEL); assert.equal(JSON.parse(b).think, "low"); wire.validateBody(b); });
  await check("production deadline constants remain 5/120/135 seconds", () => { assert.match(fs.readFileSync(path.join(root, "scripts/animation-studio-local-ai.cjs"), "utf8"), /input\.operation === "tags" \? 5000 : 120000/u); assert.match(source, /setTimeout\(\(\) => deadline\.abort\(\), 135000\)/u); });
  assert.deepEqual(networkAttempts, []);
  console.log(JSON.stringify({ format: "studio-scene-plan-transport-tests-v1", passed: checks.length, failed: 0, checks, measurement: wire.measureScenePlanRequest(input, schema), bindings: [transportPath, path.join(root, "scripts/animation-studio-local-ai.cjs"), path.join(root, "scripts/animation-studio-local-offline.cjs"), path.join(root, "src/lib/codexforge/animation-studio/material-proposal-ledger.server.ts"), path.join(root, "src/lib/codexforge/animation-studio/scene-plan-contract.ts"), fileURLToPath(import.meta.url)].map(file => ({ path: path.relative(root, file).split(path.sep).join("/"), sha256: h(fs.readFileSync(file)) })), realNetworkCalls: 0, nativeLedgerWrites: 0, accountingTests: "in-memory admission/outcome simulation only; durable ledger implementation unchanged" }, null, 2));
} finally { delete process[wire.SCENE_PLAN_CAPABILITY]; }
