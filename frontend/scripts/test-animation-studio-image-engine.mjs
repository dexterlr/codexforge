import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import ts from "typescript";
import sharp from "sharp";
import { blockStudioTestNetwork } from "./animation-studio-test-loader.mjs";

// Real production source and native PNG decoder; only the server-only marker is stubbed.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), sourceRoot = path.join(root, "src");
const require = Module.createRequire(import.meta.url), cache = new Map();
function load(filename) {
  const file = path.resolve(filename); assert.ok(file.startsWith(sourceRoot + path.sep));
  if (cache.has(file)) return cache.get(file).exports;
  const m = new Module(file); m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file)); cache.set(file, m);
  m.require = specifier => {
    if (specifier === "server-only") return {};
    if (specifier === "sharp" || Module.isBuiltin(specifier)) return require(specifier);
    const resolved = specifier.startsWith("@/") ? path.join(sourceRoot, specifier.slice(2)) : path.resolve(path.dirname(file), specifier);
    if (resolved === path.join(root, "scripts", "animation-studio-local-image.cjs")) return require(resolved);
    assert.ok(resolved.startsWith(sourceRoot + path.sep)); return load(fs.existsSync(resolved) ? resolved : resolved + ".ts");
  };
  const compiled = ts.transpileModule(fs.readFileSync(file, "utf8"), { fileName: file, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true }, reportDiagnostics: true });
  assert.equal(compiled.diagnostics?.filter(d => d.category === ts.DiagnosticCategory.Error).length, 0); m._compile(compiled.outputText, file); return m.exports;
}
const contract = load(path.join(sourceRoot, "lib/codexforge/animation-studio/image-generation-contract.ts"));
const engine = load(path.join(sourceRoot, "lib/codexforge/animation-studio/image-generation-engine.server.ts"));
const configModule = load(path.join(sourceRoot, "lib/codexforge/animation-studio/image-generation-config.server.ts"));
const boundary = require("./animation-studio-local-image.cjs");
const networkAttempts = blockStudioTestNetwork();
const id = "11111111-1111-4111-8111-111111111111";
const engineArgv = ["C:\\image-test-readonly\\main.py", "--listen", "127.0.0.1", "--port", "3395", "--base-directory", "C:\\image-test-readonly\\engine", "--disable-all-custom-nodes", "--disable-api-nodes", "--disable-auto-launch"];
const config = boundary.validateConfiguration({ schemaVersion: 1, enabled: true, origin: "http://127.0.0.1:3395", engineId: contract.IMAGE_ENGINE_ID, engineVersion: "0.6.0", engineEntrypoint: { path: engineArgv[0], sha256: "a".repeat(64) }, engineArgumentsSha256: createHash("sha256").update(JSON.stringify(engineArgv)).digest("hex"), modelName: contract.IMAGE_MODEL_NAME, modelSha256: contract.IMAGE_MODEL_SHA256, modelPath: `C:\\image-test-readonly\\${contract.IMAGE_MODEL_NAME}`, workRoot: "C:\\image-test-readonly\\engine", policyRoot: "C:\\image-test-readonly\\policy", allowedProjectId: "project_test", maximumJobs: 4, requestTimeoutMs: 1000 });
const proposal = { projectId: "project_test", shotId: "shot_test", templateId: "studio-sd15-txt2img-v1", engineId: contract.IMAGE_ENGINE_ID, engineConfigDigest: config.identityDigest, modelSha256: contract.IMAGE_MODEL_SHA256, prompt: "A quiet blue ceramic bowl on a neutral studio table", negativePrompt: "text, watermark", settings: { width: 512, height: 512, outputCount: 1, steps: 20, cfg: 7, denoise: 1, sampler: "euler", scheduler: "normal", seed: 42 }, input: null };
const clone = value => structuredClone(value);
const png = await sharp({ create: { width: 512, height: 512, channels: 3, background: { r: 21, g: 44, b: 81 } } }).png().toBuffer();
const imageHash = createHash("sha256").update(png).digest("hex");
const revision = { ...clone(proposal), templateId: "studio-sd15-img2img-v1", settings: { ...proposal.settings, denoise: 0.65 }, input: { assetId: "asset_input", version: 2, sha256: imageHash } };
const json = value => { const body = Buffer.from(JSON.stringify(value)); return { statusCode: 200, body, contentType: "application/json", responseBytes: body.length }; };
const binary = bytes => ({ statusCode: 200, body: bytes, contentType: "image/png", responseBytes: bytes.length });
function record(p = proposal) { return { prompt: [0, id, contract.buildImageGenerationWorkflow(p, id), {}, ["8"]], status: { completed: true, status_str: "success", messages: [] }, outputs: { "8": { images: [{ filename: `studio-image-${id}_00001_.png`, subfolder: "", type: "output" }] } } }; }
function fixture(overrides = {}) {
  const calls = [];
  const request = async args => {
    boundary.validateWireRequest(args); calls.push(args);
    if (overrides[args.operation]) return overrides[args.operation](args, calls);
    if (args.operation === "history") return json({});
    if (args.operation === "queue") return json({ queue_running: [], queue_pending: [] });
    if (args.operation === "health") return json({ system: { comfyui_version: "0.6.0", argv: engineArgv } });
    if (args.operation === "checkpoint") return json({ CheckpointLoaderSimple: { input: { required: { ckpt_name: [[contract.IMAGE_MODEL_NAME]] } } } });
    if (args.operation === "upload") return json({ name: contract.imageGenerationInputFilename(id), subfolder: "", type: "input" });
    if (args.operation === "submit") return json({ prompt_id: id, number: 0, node_errors: {} });
    if (args.operation === "view") return binary(png);
    if (args.operation === "delete") return { statusCode: 200, body: Buffer.alloc(0), contentType: "", responseBytes: 0 };
    throw new Error("Unexpected operation");
  };
  return { calls, request, adapter: engine.createImageGenerationEngine(config, { request }) };
}
test("fixed txt2img and img2img graphs exactly match independent offline wire guard", () => {
  for (const p of [proposal, revision]) { const graph = contract.buildImageGenerationWorkflow(p, id); boundary.validateSubmit(JSON.stringify({ prompt_id: id, client_id: id, prompt: graph }), id); assert.equal(Object.keys(graph).length, p.input ? 8 : 7); assert.equal(graph["8"].inputs.filename_prefix, `studio-image-${id}`); }
});
test("all approval-bound changes alter proposal identity", () => {
  const base = contract.imageGenerationProposalDigest(proposal);
  for (const mutate of [p => p.prompt += " bright", p => p.negativePrompt += ", red", p => p.settings.seed++, p => p.settings.steps++, p => p.settings.cfg++, p => p.projectId = "project_other", p => p.shotId = "shot_other", p => p.engineConfigDigest = "b".repeat(64)]) { const p = clone(proposal); mutate(p); assert.notEqual(contract.imageGenerationProposalDigest(p), base); }
  assert.notEqual(contract.imageGenerationProposalDigest(revision), base);
});
test("unknown, executable, oversized and unbound model proposal data is rejected", () => {
  for (const mutate of [p => p.graph = {}, p => p.prompt = "file:///secret.png", p => p.prompt = "x".repeat(2049), p => p.settings.width = 1024, p => p.settings.outputCount = 2, p => p.settings.seed = -1, p => p.settings.steps = 31, p => p.settings.cfg = Infinity, p => p.modelSha256 = "a".repeat(64), p => p.input = revision.input, p => p.settings.denoise = 0.7]) { const p = clone(proposal); mutate(p); assert.throws(() => contract.validateImageGenerationProposal(p)); }
  assert.throws(() => contract.validateImageGenerationProposal({ ...revision, input: null })); assert.throws(() => contract.validateImageGenerationPromptId("../outside"));
});
test("offline wire refuses unknown nodes, graph paths, global interrupt and arbitrary output", () => {
  const graph = contract.buildImageGenerationWorkflow(proposal, id); graph["10"] = { class_type: "Execute", inputs: {} };
  assert.throws(() => boundary.validateSubmit(JSON.stringify({ prompt_id: id, client_id: id, prompt: graph }), id));
  for (const operation of ["interrupt", "clear", "http://example.com"]) assert.throws(() => boundary.validateWireRequest({ operation, promptId: id, body: null, filename: null, signal: undefined }));
  assert.throws(() => boundary.validateWireRequest({ operation: "view", promptId: id, body: null, filename: "../foreign.png", signal: undefined }));
  const deletion = boundary.validateWireRequest({ operation: "delete", promptId: id, body: null, filename: null, signal: undefined }); assert.deepEqual(JSON.parse(deletion.body), { delete: [id] });
});
test("configuration requires exact loopback identity, finite separate allowance and safe paths", () => {
  for (const patch of [{ origin: "https://127.0.0.1:3395" }, { origin: "http://localhost:3395" }, { origin: "http://127.0.0.1:3395/path" }, { origin: "http://127.0.0.1:11434" }, ...[0, 1, 5, 9, 11, 20, "10", 10.5].map(maximumJobs => ({ maximumJobs })), { modelSha256: "0".repeat(64) }, { workRoot: "C:\\" }]) { const value = { ...config, ...patch }; delete value.identityDigest; assert.throws(() => boundary.validateConfiguration(value)); }
  assert.throws(() => configModule.readImageGenerationConfiguration({})); assert.equal(configModule.imageGenerationAvailability({}).available, false);
});
test("separate ten-job configuration is pinned; four-job identity is not renewed or retargeted", () => {
  const four = clone(config); delete four.identityDigest;
  assert.deepEqual(boundary.validateConfiguration(four), config);
  const ten = boundary.validateConfiguration({ ...four, maximumJobs: 10, policyRoot: "C:\\image-test-readonly\\personal-policy" });
  assert.equal(ten.maximumJobs, 10); assert.notEqual(ten.identityDigest, config.identityDigest);
  assert.throws(() => boundary.validateConfiguration({ ...ten, identityDigest: config.identityDigest }));
  assert.deepEqual(contract.buildImageGenerationWorkflow(proposal, id), contract.buildImageGenerationWorkflow({ ...proposal, engineConfigDigest: ten.identityDigest }, id));
});
test("PNG fully decodes with exact size, hash and pixel limits", async () => { const result = await engine.qualifyImageGenerationPng(png); assert.equal(result.sha256, imageHash); assert.equal(result.width, 512); assert.equal(result.mime, "image/png"); });
test("PNG truncation, appended bytes, wrong dimensions and animation framing rejected", async () => {
  await assert.rejects(engine.qualifyImageGenerationPng(png.subarray(0, png.length - 5)));
  await assert.rejects(engine.qualifyImageGenerationPng(Buffer.concat([png, Buffer.from("payload")])));
  const wrongSize = await sharp({ create: { width: 256, height: 512, channels: 3, background: "white" } }).png().toBuffer(); await assert.rejects(engine.qualifyImageGenerationPng(wrongSize));
  const animated = Buffer.from(png); animated.write("acTL", 12, "ascii"); await assert.rejects(engine.qualifyImageGenerationPng(animated));
});
test("submit uses a preassigned UUID exactly once and never resubmits locally", async () => {
  const f = fixture(); assert.deepEqual(await f.adapter.submit({ proposal, promptId: id }), { promptId: id, phase: "pending" }); await assert.rejects(f.adapter.submit({ proposal, promptId: id }));
  assert.equal(f.calls.filter(c => c.operation === "submit").length, 1); const body = JSON.parse(f.calls.find(c => c.operation === "submit").body); assert.equal(body.prompt_id, id); assert.equal(body.client_id, id);
});
test("lost acknowledgement and foreign acknowledgement stay uncertain without retry", async () => {
  for (const submit of [() => { throw new Error("connection lost"); }, () => json({ prompt_id: "22222222-2222-4222-8222-222222222222", node_errors: {} })]) { const f = fixture({ submit }); await assert.rejects(f.adapter.submit({ proposal, promptId: id })); await assert.rejects(f.adapter.submit({ proposal, promptId: id })); assert.equal(f.calls.filter(c => c.operation === "submit").length, 1); }
});
test("existing engine job prevents new submission", async () => {
  const f = fixture({ history: () => json({ [id]: record() }) }); await assert.rejects(f.adapter.submit({ proposal, promptId: id })); assert.equal(f.calls.filter(c => c.operation === "submit").length, 0);
});
test("observed phases are real queue or history facts, never fabricated progress", async () => {
  for (const [queueKey, phase] of [["queue_pending", "pending"], ["queue_running", "running"]]) { const f = fixture({ queue: () => json({ queue_running: [], queue_pending: [], [queueKey]: [record().prompt] }) }); assert.equal((await f.adapter.observe({ proposal, promptId: id })).phase, phase); }
  const done = fixture({ history: () => json({ [id]: record() }) }); assert.equal((await done.adapter.observe({ proposal, promptId: id })).phase, "succeeded");
  const failed = record(); failed.status = { completed: false, status_str: "error" }; const f = fixture({ history: () => json({ [id]: failed }) }); assert.equal((await f.adapter.observe({ proposal, promptId: id })).phase, "failed");
  assert.equal((await fixture().adapter.observe({ proposal, promptId: id })).phase, "not-found");
});
test("foreign history workflow, multiple images, wrong output node and traversal fail closed", async () => {
  for (const mutate of [r => r.prompt[2]["2"].inputs.text = "different", r => r.outputs["8"].images.push(r.outputs["8"].images[0]), r => r.outputs["9"] = r.outputs["8"], r => r.outputs["8"].images[0].subfolder = "../outside", r => r.outputs["8"].images[0].filename = "foreign.png"]) { const r = record(); mutate(r); await assert.rejects(fixture({ history: () => json({ [id]: r }) }).adapter.observe({ proposal, promptId: id })); }
});
test("output is refetched from own successful history then decoded and hashed", async () => {
  const f = fixture({ history: () => json({ [id]: record() }) }); const output = await f.adapter.readOutput({ proposal, promptId: id }); assert.equal(output.sha256, imageHash); assert.equal(output.proposalDigest, contract.imageGenerationProposalDigest(proposal)); assert.deepEqual(f.calls.map(c => c.operation), ["health", "history", "view"]);
  await assert.rejects(fixture({ history: () => json({ [id]: record() }), view: () => binary(Buffer.from("not png")) }).adapter.readOutput({ proposal, promptId: id }));
});
test("revision uploads only exact approved PNG hash under a derived filename", async () => {
  const f = fixture(); await f.adapter.submit({ proposal: revision, promptId: id, inputPng: png }); assert.equal(f.calls.filter(c => c.operation === "upload").length, 1); assert.equal(f.calls.find(c => c.operation === "upload").body.equals(png), true);
  const changed = { ...revision, input: { ...revision.input, sha256: "a".repeat(64) } }, f2 = fixture(); await assert.rejects(f2.adapter.submit({ proposal: changed, promptId: id, inputPng: png })); assert.equal(f2.calls.filter(c => c.operation === "upload" || c.operation === "submit").length, 0);
  const renamed = fixture({ upload: () => json({ name: "foreign.png", subfolder: "", type: "input" }) }); await assert.rejects(renamed.adapter.submit({ proposal: revision, promptId: id, inputPng: png })); assert.equal(renamed.calls.filter(c => c.operation === "submit").length, 0);
});
test("cancel deletes only the verified owned pending ID, never interrupts running work", async () => {
  let deleted = false; const f = fixture({ queue: () => json({ queue_running: [], queue_pending: deleted ? [] : [record().prompt] }), delete: () => { deleted = true; return { statusCode: 200, body: Buffer.alloc(0), responseBytes: 0, contentType: "" }; } });
  assert.equal((await f.adapter.cancelPending({ proposal, promptId: id })).cancelled, true); assert.equal(f.calls.filter(c => c.operation === "delete").length, 1);
  const running = fixture({ queue: () => json({ queue_running: [record().prompt], queue_pending: [] }) }); assert.deepEqual(await running.adapter.cancelPending({ proposal, promptId: id }), { cancelled: false, phase: "running" }); assert.equal(running.calls.filter(c => c.operation === "delete").length, 0);
});
test("fresh process observation reconciles completion without resubmission", async () => {
  const f = fixture({ history: () => json({ [id]: record() }) }); const reopened = engine.createImageGenerationEngine(config, { request: f.request }); assert.equal((await reopened.observe({ proposal, promptId: id })).phase, "succeeded"); assert.equal(f.calls.filter(c => c.operation === "submit").length, 0);
});
test("missing capability and project mismatch perform no network and no work", async () => {
  await assert.rejects(engine.createImageGenerationEngine(config).observe({ proposal, promptId: id }));
  const f = fixture(); await assert.rejects(f.adapter.submit({ proposal: { ...proposal, projectId: "project_other" }, promptId: id })); assert.equal(f.calls.length, 0); assert.deepEqual(networkAttempts, []);
});
test("engine configuration digest and actual launch identity must still match", async () => {
  const stale = fixture(); await assert.rejects(stale.adapter.submit({ proposal: { ...proposal, engineConfigDigest: "a".repeat(64) }, promptId: id })); assert.equal(stale.calls.length, 0);
  for (const argv of [engineArgv.slice(0, -1), engineArgv.map(v => v === "127.0.0.1" ? "0.0.0.0" : v), engineArgv.map(v => v === config.workRoot ? "C:\\foreign" : v)]) { const f = fixture({ health: () => json({ system: { comfyui_version: "0.6.0", argv } }) }); await assert.rejects(f.adapter.observe({ proposal, promptId: id })); assert.deepEqual(f.calls.map(c => c.operation), ["health"]); }
});
function syntheticNetwork(scenario) {
  const requests = [];
  return { requests, connect() { throw new Error("Synthetic wire must not connect"); }, request(options, callback) {
    requests.push(options); const handle = new EventEmitter();
    handle.destroy = error => { if (error) queueMicrotask(() => handle.emit("error", error)); };
    handle.end = () => {
      if (scenario === "timeout") return;
      queueMicrotask(() => {
        const response = new EventEmitter(); response.statusCode = scenario === "redirect" ? 302 : 200; response.headers = { "content-type": "application/json" }; response.complete = scenario !== "incomplete"; response.resume = () => {}; response.destroy = () => {};
        callback(response);
        if (scenario === "redirect") return;
        response.emit("data", scenario === "oversized" ? Buffer.alloc(262145) : Buffer.from("{}")); response.emit("end");
      });
    };
    return handle;
  } };
}
test("private wire derives exact fixed loopback endpoint and bounded JSON response", async () => {
  const network = syntheticNetwork("success"), requester = boundary.makeRequester(config, network);
  const reply = await requester({ operation: "history", promptId: id, body: null, filename: null, signal: undefined });
  assert.equal(reply.body.toString(), "{}"); assert.equal(network.requests.length, 1); assert.equal(network.requests[0].hostname, "127.0.0.1"); assert.equal(network.requests[0].port, 3395); assert.equal(network.requests[0].path, `/history/${id}`);
});
test("private wire fails redirects, oversized bodies and incomplete responses without retry", async () => {
  for (const scenario of ["redirect", "oversized", "incomplete"]) { const network = syntheticNetwork(scenario), requester = boundary.makeRequester(config, network); await assert.rejects(requester({ operation: "history", promptId: id, body: null, filename: null, signal: undefined })); assert.equal(network.requests.length, 1); }
});
test("private wire timeout is bounded and does not retry or use general networking", async () => {
  const network = syntheticNetwork("timeout"), requester = boundary.makeRequester(config, network);
  await assert.rejects(requester({ operation: "history", promptId: id, body: null, filename: null, signal: undefined }), { code: "IMAGE_REQUEST_TIMEOUT" }); assert.equal(network.requests.length, 1); assert.deepEqual(networkAttempts, []);
});
