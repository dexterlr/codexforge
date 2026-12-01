"use strict";
// Exact local image capability. No general HTTP/socket exception is granted.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const net = require("node:net");
const CAPABILITY = Symbol.for("codexforge.studio.local-image-generation.v1");
const ENGINE = "comfyui-0.6.0-core-sd15-v1";
const MODEL = "v1-5-pruned-emaonly-fp16.safetensors";
const MODEL_HASH = "e9476a13728cd75d8279f6ec8bad753a66a1957ca375a1464dc63b37db6e3916";
const MAX_IMAGE = 4 * 1024 * 1024;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
function exact(v, keys) { assert.ok(v && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype); assert.deepEqual(Object.keys(v).sort(), [...keys].sort()); return v; }
function canonical(v) { if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`; if (v && typeof v === "object") return `{${Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + canonical(v[k])).join(",")}}`; return JSON.stringify(v); }
function hash(value) { return crypto.createHash("sha256").update(value).digest("hex"); }
function absolute(value) { assert.equal(typeof value, "string"); assert.match(value, /^C:\\/iu); assert.ok(!value.includes("\0")); assert.equal(path.resolve(value), value); assert.notEqual(path.parse(value).root, value); }
function validateConfiguration(input) {
  const value = { ...input }; delete value.identityDigest;
  exact(value, ["schemaVersion", "enabled", "origin", "engineId", "engineVersion", "engineEntrypoint", "engineArgumentsSha256", "modelName", "modelSha256", "modelPath", "workRoot", "policyRoot", "allowedProjectId", "maximumJobs", "requestTimeoutMs"]);
  assert.equal(value.schemaVersion, 1); assert.equal(value.enabled, true); assert.equal(value.engineId, ENGINE); assert.equal(value.engineVersion, "0.6.0");
  assert.equal(value.modelName, MODEL); assert.equal(value.modelSha256, MODEL_HASH); assert.ok([4, 10].includes(value.maximumJobs), "Use the separately authorized four-job test or ten-job personal image policy.");
  exact(value.engineEntrypoint, ["path", "sha256"]); absolute(value.engineEntrypoint.path); assert.equal(path.basename(value.engineEntrypoint.path), "main.py"); assert.match(value.engineEntrypoint.sha256, /^[a-f0-9]{64}$/u); assert.match(value.engineArgumentsSha256, /^[a-f0-9]{64}$/u);
  const url = new URL(value.origin); assert.equal(url.protocol, "http:"); assert.equal(url.hostname, "127.0.0.1"); assert.equal(url.origin, value.origin); assert.equal(url.pathname, "/"); assert.equal(url.username + url.password + url.search + url.hash, "");
  assert.ok(Number.isInteger(Number(url.port)) && Number(url.port) >= 1024 && Number(url.port) <= 65535 && ![3379, 11434].includes(Number(url.port)));
  for (const name of ["modelPath", "workRoot", "policyRoot"]) absolute(value[name]);
  assert.equal(path.basename(value.modelPath), MODEL);
  assert.ok(value.allowedProjectId === null || typeof value.allowedProjectId === "string" && /^project_[a-z0-9]+(?:_[a-z0-9]+)*$/u.test(value.allowedProjectId) && value.allowedProjectId.length <= 128);
  assert.ok(Number.isSafeInteger(value.requestTimeoutMs) && value.requestTimeoutMs >= 1000 && value.requestTimeoutMs <= 30000);
  const identityDigest = hash(canonical(value)); if (Object.hasOwn(input, "identityDigest")) assert.equal(input.identityDigest, identityDigest);
  return Object.freeze({ ...value, engineEntrypoint: Object.freeze({ ...value.engineEntrypoint }), identityDigest });
}
function canonicalEntry(value, directory) {
  absolute(value); const stat = fs.lstatSync(value); assert.ok(directory ? stat.isDirectory() : stat.isFile()); assert.equal(stat.isSymbolicLink(), false);
  assert.equal(fs.realpathSync.native(value).toLowerCase(), value.toLowerCase()); return stat;
}
const modelCache = new Map();
function verifyModel(value) {
  const stat = canonicalEntry(value.modelPath, false); assert.equal(stat.size, 2132696762);
  const fingerprint = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs, stat.birthtimeMs].join(":");
  if (modelCache.get(value.modelPath) !== fingerprint) {
    const fd = fs.openSync(value.modelPath, "r"), buffer = Buffer.alloc(1024 * 1024), digest = crypto.createHash("sha256");
    try { let size; while ((size = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) digest.update(buffer.subarray(0, size)); } finally { fs.closeSync(fd); }
    assert.equal(digest.digest("hex"), MODEL_HASH); const after = canonicalEntry(value.modelPath, false);
    assert.equal([after.dev, after.ino, after.size, after.mtimeMs, after.ctimeMs, after.birthtimeMs].join(":"), fingerprint); modelCache.set(value.modelPath, fingerprint);
  }
}
function readConfigurationFile(filename, expectedSha256) {
  assert.match(expectedSha256, /^[a-f0-9]{64}$/u); const stat = canonicalEntry(filename, false); assert.ok(stat.size > 0 && stat.size <= 16384);
  const bytes = fs.readFileSync(filename); assert.equal(hash(bytes), expectedSha256);
  const value = validateConfiguration(JSON.parse(bytes.toString("utf8")));
  const entrypoint = canonicalEntry(value.engineEntrypoint.path, false); assert.ok(entrypoint.size > 0 && entrypoint.size <= 1024 * 1024); assert.equal(hash(fs.readFileSync(value.engineEntrypoint.path)), value.engineEntrypoint.sha256);
  canonicalEntry(value.workRoot, true); canonicalEntry(value.policyRoot, true); verifyModel(value); return value;
}
function promptText(value, empty) { assert.equal(typeof value, "string"); assert.ok((empty || value.trim().length > 0) && value.length <= 2048 && !/[\u0000-\u001f\u007f<>`]/u.test(value) && !/(?:[a-z]:[\\/]|\\\\|(?:https?|file):\/\/|(?:^|\s)\/(?:home|users|mnt|tmp|etc|var)\/)/iu.test(value)); }
function validateSubmit(body, id) {
  assert.equal(typeof body, "string"); assert.ok(Buffer.byteLength(body) <= 16384);
  const b = exact(JSON.parse(body), ["prompt_id", "client_id", "prompt"]); assert.equal(b.prompt_id, id); assert.equal(b.client_id, id);
  const g = b.prompt; assert.ok(g && typeof g === "object"); const revision = Object.hasOwn(g, "9");
  exact(g, revision ? ["1", "2", "3", "4", "5", "7", "8", "9"] : ["1", "2", "3", "4", "5", "7", "8"]);
  for (const node of Object.values(g)) exact(node, ["class_type", "inputs"]);
  const positive = g["2"].inputs.text, negative = g["3"].inputs.text, s = g["5"].inputs; promptText(positive, false); promptText(negative, true);
  assert.ok(Number.isSafeInteger(s.seed) && s.seed >= 0 && s.seed <= 4294967295 && Number.isSafeInteger(s.steps) && s.steps >= 1 && s.steps <= 30 && Number.isFinite(s.cfg) && s.cfg >= 1 && s.cfg <= 15 && Number.isFinite(s.denoise) && (revision ? s.denoise >= 0.05 && s.denoise <= 0.95 : s.denoise === 1));
  const expected = {
    "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: MODEL } },
    "2": { class_type: "CLIPTextEncode", inputs: { text: positive, clip: ["1", 1] } },
    "3": { class_type: "CLIPTextEncode", inputs: { text: negative, clip: ["1", 1] } },
    "4": revision ? { class_type: "VAEEncode", inputs: { pixels: ["9", 0], vae: ["1", 2] } } : { class_type: "EmptyLatentImage", inputs: { width: 512, height: 512, batch_size: 1 } },
    "5": { class_type: "KSampler", inputs: { model: ["1", 0], seed: s.seed, steps: s.steps, cfg: s.cfg, sampler_name: "euler", scheduler: "normal", positive: ["2", 0], negative: ["3", 0], latent_image: ["4", 0], denoise: s.denoise } },
    "7": { class_type: "VAEDecode", inputs: { samples: ["5", 0], vae: ["1", 2] } },
    "8": { class_type: "SaveImage", inputs: { images: ["7", 0], filename_prefix: `studio-image-${id}` } },
  };
  if (revision) expected["9"] = { class_type: "LoadImage", inputs: { image: `studio-image-${id}-input.png` } };
  assert.deepEqual(g, expected); return b;
}
function validateWireRequest(input) {
  exact(input, ["operation", "promptId", "body", "filename", "signal"]); assert.match(input.promptId, UUID);
  const id = input.promptId; let method = "GET", pathname, body = null, contentType = "application/json", maximumBytes = 262144;
  if (input.signal !== undefined) assert.ok(input.signal instanceof AbortSignal);
  if (input.operation !== "view") assert.equal(input.filename, null);
  if (input.operation === "submit") { validateSubmit(input.body, id); method = "POST"; pathname = "/prompt"; body = Buffer.from(input.body); }
  else if (input.operation === "upload") {
    assert.ok(Buffer.isBuffer(input.body) && input.body.length >= 33 && input.body.length <= MAX_IMAGE);
    assert.equal(input.body.subarray(0, 8).toString("hex"), "89504e470d0a1a0a"); assert.equal(input.body.readUInt32BE(16), 512); assert.equal(input.body.readUInt32BE(20), 512);
    const boundary = `studioimage${id.replaceAll("-", "")}`; contentType = `multipart/form-data; boundary=${boundary}`; method = "POST"; pathname = "/upload/image";
    body = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="type"\r\n\r\ninput\r\n--${boundary}\r\nContent-Disposition: form-data; name="overwrite"\r\n\r\nfalse\r\n--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="studio-image-${id}-input.png"\r\nContent-Type: image/png\r\n\r\n`), input.body, Buffer.from(`\r\n--${boundary}--\r\n`)]);
  } else if (input.operation === "delete") { assert.equal(input.body, null); method = "POST"; pathname = "/queue"; body = Buffer.from(JSON.stringify({ delete: [id] })); }
  else {
    assert.equal(input.body, null);
    if (input.operation === "queue") pathname = "/queue";
    else if (input.operation === "history") pathname = `/history/${id}`;
    else if (input.operation === "health") pathname = "/system_stats";
    else if (input.operation === "checkpoint") pathname = "/object_info/CheckpointLoaderSimple";
    else if (input.operation === "view") { assert.equal(typeof input.filename, "string"); assert.match(input.filename, new RegExp(`^studio-image-${id}_[0-9]{5,9}_\\.png$`, "u")); pathname = `/view?filename=${encodeURIComponent(input.filename)}&subfolder=&type=output`; maximumBytes = MAX_IMAGE; }
    else assert.fail("Unsupported image capability operation");
  }
  return { method, pathname, body, contentType, maximumBytes };
}
function makeRequester(configuration, network) {
  const config = validateConfiguration(configuration), port = Number(new URL(config.origin).port);
  return async function request(input) {
    const wire = validateWireRequest(input), signal = input.signal; signal?.throwIfAborted();
    const agent = new http.Agent({ keepAlive: false, maxSockets: 1 });
    agent.createConnection = options => { assert.equal(options.host, "127.0.0.1"); assert.equal(Number(options.port), port); const socket = new net.Socket(); Reflect.apply(network.connect, socket, [{ host: "127.0.0.1", port }]); return socket; };
    return new Promise((resolve, reject) => {
      let settled = false, handle;
      const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener("abort", cancel); agent.destroy(); if (error) reject(error); else resolve(value); };
      const fail = code => { if (settled) return; const error = Object.assign(new Error("The bounded local image request did not complete. No retry was made."), { code }); handle?.destroy(error); finish(error); };
      const cancel = () => fail("IMAGE_REQUEST_CANCELLED"); const timer = setTimeout(() => fail("IMAGE_REQUEST_TIMEOUT"), config.requestTimeoutMs);
      try {
        handle = Reflect.apply(network.request, http, [{ hostname: "127.0.0.1", port, path: wire.pathname, method: wire.method, agent, headers: wire.body ? { Accept: "application/json", "Content-Type": wire.contentType, "Content-Length": wire.body.length } : { Accept: input.operation === "view" ? "image/png" : "application/json" } }, response => {
          const chunks = []; let bytes = 0;
          if (response.statusCode !== 200) { response.resume(); fail("IMAGE_HTTP_ERROR"); return; }
          const declared = Number(response.headers["content-length"]); if (Number.isFinite(declared) && declared > wire.maximumBytes) { response.destroy(); fail("IMAGE_RESPONSE_TOO_LARGE"); return; }
          response.on("data", chunk => { bytes += chunk.length; if (bytes > wire.maximumBytes) { response.destroy(); fail("IMAGE_RESPONSE_TOO_LARGE"); } else chunks.push(Buffer.from(chunk)); });
          response.once("error", () => fail("IMAGE_RESPONSE_FAILED")); response.once("aborted", () => fail("IMAGE_RESPONSE_INCOMPLETE"));
          response.once("end", () => response.complete ? finish(null, { statusCode: 200, body: Buffer.concat(chunks), contentType: String(response.headers["content-type"] ?? ""), responseBytes: bytes }) : fail("IMAGE_RESPONSE_INCOMPLETE"));
        }]);
        handle.once("error", () => fail("IMAGE_CONNECTION_FAILED")); signal?.addEventListener("abort", cancel, { once: true }); if (signal?.aborted) return cancel(); handle.end(wire.body ?? undefined);
      } catch { fail("IMAGE_CONNECTION_FAILED"); }
    });
  };
}
function installCapability(configuration, network) {
  assert.notEqual(process.env.STUDIO_VALIDATION_STAGE, "build"); assert.equal(Object.hasOwn(process, CAPABILITY), false);
  const config = validateConfiguration(configuration); Object.defineProperty(process, CAPABILITY, { value: Object.freeze({ configuration: config, request: makeRequester(config, network) }), enumerable: false, configurable: false, writable: false });
}
module.exports = { CAPABILITY, validateConfiguration, readConfigurationFile, validateSubmit, validateWireRequest, installCapability, makeRequester };
