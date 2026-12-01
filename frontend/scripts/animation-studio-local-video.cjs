"use strict";
// Exact local video capability. No general HTTP/socket exception is granted.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const net = require("node:net");
const CAPABILITY = Symbol.for("codexforge.studio.local-video-generation.v1");
const ENGINE = "comfyui-0.6.0-core-wan22-ti2v5b-v1";
const WORKFLOW = "a6b5d81177a571729f20b47ff7a5405af755de4c63ca2d8b9e79c89f391aca9b";
const MODELS = [
 {role:"diffusion",name:"wan2.2_ti2v_5B_fp16.safetensors",bytes:9999658848,sha256:"456f901338bd9eadbded3828b819109a9b68e8a525ca5cf8d0049a69fcfeca1e"},
 {role:"textEncoder",name:"umt5_xxl_fp8_e4m3fn_scaled.safetensors",bytes:6735906897,sha256:"c3355d30191f1f066b26d93fba017ae9809dce6c627dda5f6a66eaa651204f68"},
 {role:"vae",name:"wan2.2_vae.safetensors",bytes:1409400960,sha256:"e40321bd36b9709991dae2530eb4ac303dd168276980d3e9bc4b6e2b75fed156"}
];
const MAX_IMAGE = 4 * 1024 * 1024, MAX_VIDEO = 128 * 1024 * 1024;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
function exact(v, keys) { assert.ok(v && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype); assert.deepEqual(Object.keys(v).sort(), [...keys].sort()); return v; }
function canonical(v) { if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`; if (v && typeof v === "object") return `{${Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + canonical(v[k])).join(",")}}`; return JSON.stringify(v); }
function hash(value) { return crypto.createHash("sha256").update(value).digest("hex"); }
function absolute(value) { assert.equal(typeof value, "string"); assert.match(value, /^C:\\/iu); assert.ok(!value.includes("\0")); assert.equal(path.resolve(value), value); assert.notEqual(path.parse(value).root, value); }
function validateConfiguration(input) {
  const value = { ...input }; delete value.identityDigest;
  exact(value, ["schemaVersion", "enabled", "origin", "engineId", "engineVersion", "engineEntrypoint", "engineArgumentsSha256", "workflowDigest", "models", "workRoot", "policyRoot", "allowedProjectId", "maximumJobs", "requestTimeoutMs"]);
  assert.equal(value.schemaVersion, 1); assert.equal(value.enabled, true); assert.equal(value.engineId, ENGINE); assert.equal(value.engineVersion, "0.6.0");
  assert.equal(value.workflowDigest, WORKFLOW); assert.ok([4, 5].includes(value.maximumJobs), "Only the separately authorized test or personal video allowance is supported.");
  assert.ok(Array.isArray(value.models) && value.models.length === 3); value.models.forEach((model,index) => { exact(model, ["role","name","bytes","sha256","path"]); const {path: filename,...identity} = model; assert.deepEqual(identity,MODELS[index]); absolute(filename); assert.equal(path.basename(filename),model.name); });
  exact(value.engineEntrypoint, ["path", "sha256"]); absolute(value.engineEntrypoint.path); assert.equal(path.basename(value.engineEntrypoint.path), "main.py"); assert.match(value.engineEntrypoint.sha256, /^[a-f0-9]{64}$/u); assert.match(value.engineArgumentsSha256, /^[a-f0-9]{64}$/u);
  const url = new URL(value.origin); assert.equal(url.protocol, "http:"); assert.equal(url.hostname, "127.0.0.1"); assert.equal(url.origin, value.origin); assert.equal(url.pathname, "/"); assert.equal(url.username + url.password + url.search + url.hash, "");
  assert.equal(value.origin, "http://127.0.0.1:3396");
  for (const name of ["workRoot", "policyRoot"]) absolute(value[name]);
  assert.ok(value.allowedProjectId === null || typeof value.allowedProjectId === "string" && /^project_[a-z0-9]+(?:_[a-z0-9]+)*$/u.test(value.allowedProjectId) && value.allowedProjectId.length <= 128);
  assert.ok(Number.isSafeInteger(value.requestTimeoutMs) && value.requestTimeoutMs >= 1000 && value.requestTimeoutMs <= 15000);
  const identityDigest = hash(canonical(value)); if (Object.hasOwn(input, "identityDigest")) assert.equal(input.identityDigest, identityDigest);
  return Object.freeze({ ...value, engineEntrypoint: Object.freeze({ ...value.engineEntrypoint }), models: Object.freeze(value.models.map(model => Object.freeze({...model}))), identityDigest });
}
function canonicalEntry(value, directory) {
  absolute(value); const stat = fs.lstatSync(value); assert.ok(directory ? stat.isDirectory() : stat.isFile()); assert.equal(stat.isSymbolicLink(), false);
  assert.equal(fs.realpathSync.native(value).toLowerCase(), value.toLowerCase()); return stat;
}
const modelCache = new Map();
function verifyModel(value) {
  const stat = canonicalEntry(value.path, false); assert.equal(stat.size, value.bytes);
  const fingerprint = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs, stat.birthtimeMs].join(":");
  if (modelCache.get(value.path) !== fingerprint) {
    const fd = fs.openSync(value.path, "r"), buffer = Buffer.alloc(1024 * 1024), digest = crypto.createHash("sha256");
    try { let size; while ((size = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) digest.update(buffer.subarray(0, size)); } finally { fs.closeSync(fd); }
    assert.equal(digest.digest("hex"), value.sha256); const after = canonicalEntry(value.path, false);
    assert.equal([after.dev, after.ino, after.size, after.mtimeMs, after.ctimeMs, after.birthtimeMs].join(":"), fingerprint); modelCache.set(value.path, fingerprint);
  }
}
function readConfigurationFile(filename, expectedSha256) {
  assert.match(expectedSha256, /^[a-f0-9]{64}$/u); const stat = canonicalEntry(filename, false); assert.ok(stat.size > 0 && stat.size <= 16384);
  const bytes = fs.readFileSync(filename); assert.equal(hash(bytes), expectedSha256);
  const value = validateConfiguration(JSON.parse(bytes.toString("utf8")));
  const entrypoint = canonicalEntry(value.engineEntrypoint.path, false); assert.ok(entrypoint.size > 0 && entrypoint.size <= 1024 * 1024); assert.equal(hash(fs.readFileSync(value.engineEntrypoint.path)), value.engineEntrypoint.sha256);
  canonicalEntry(value.workRoot, true); canonicalEntry(value.policyRoot, true); value.models.forEach(verifyModel); return value;
}
function promptText(value, empty) { assert.equal(typeof value, "string"); assert.ok((empty || value.trim().length > 0) && value.length <= 2080 && !/[\u0000-\u001f\u007f<>`]/u.test(value) && !/(?:[a-z]:[\\/]|\\\\|(?:https?|file):\/\/|(?:^|\s)\/(?:home|users|mnt|tmp|etc|var)\/)/iu.test(value)); }
function validateSubmit(body, id) {
  assert.equal(typeof body, "string"); assert.ok(Buffer.byteLength(body) <= 16384);
  const b = exact(JSON.parse(body), ["prompt_id", "client_id", "prompt"]); assert.equal(b.prompt_id, id); assert.equal(b.client_id, id);
  const g = b.prompt; exact(g, Array.from({length:12},(_,i)=>String(i+1)));
  for (const node of Object.values(g)) exact(node, ["class_type","inputs"]);
  const positive=g["4"].inputs.text, negative=g["5"].inputs.text, seed=g["9"].inputs.seed;
  promptText(positive,false); promptText(negative,true); assert.ok(Number.isSafeInteger(seed)&&seed>=0&&seed<=4294967295);
  const expected = {
 "1": {class_type:"UNETLoader",inputs:{unet_name:MODELS[0].name,weight_dtype:"default"}},
 "2": {class_type:"CLIPLoader",inputs:{clip_name:MODELS[1].name,type:"wan",device:"default"}},
 "3": {class_type:"VAELoader",inputs:{vae_name:MODELS[2].name}},
 "4": {class_type:"CLIPTextEncode",inputs:{text:positive,clip:["2",0]}},
 "5": {class_type:"CLIPTextEncode",inputs:{text:negative,clip:["2",0]}},
 "6": {class_type:"LoadImage",inputs:{image:`studio-video-${id}-input.png`}},
 "7": {class_type:"Wan22ImageToVideoLatent",inputs:{vae:["3",0],width:512,height:512,length:81,batch_size:1,start_image:["6",0]}},
 "8": {class_type:"ModelSamplingSD3",inputs:{model:["1",0],shift:8}},
 "9": {class_type:"KSampler",inputs:{model:["8",0],positive:["4",0],negative:["5",0],latent_image:["7",0],seed,steps:20,cfg:5,sampler_name:"uni_pc",scheduler:"simple",denoise:1}},
 "10": {class_type:"VAEDecode",inputs:{samples:["9",0],vae:["3",0]}},
 "11": {class_type:"CreateVideo",inputs:{images:["10",0],fps:24}},
 "12": {class_type:"SaveVideo",inputs:{video:["11",0],filename_prefix:`studio-video-${id}`,format:"mp4",codec:"h264"}}
};
  assert.deepEqual(g, expected); return b;
}
function validateWireRequest(input) {
  exact(input, ["operation", "promptId", "body", "filename", "signal"]); assert.match(input.promptId, UUID);
  const id = input.promptId; let method = "GET", pathname, body = null, contentType = "application/json", maximumBytes = 1048576;
  if (input.signal !== undefined) assert.ok(input.signal instanceof AbortSignal);
  if (input.operation !== "view") assert.equal(input.filename, null);
  if (input.operation === "submit") { validateSubmit(input.body, id); method = "POST"; pathname = "/prompt"; body = Buffer.from(input.body); }
  else if (input.operation === "upload") {
    assert.ok(Buffer.isBuffer(input.body) && input.body.length >= 33 && input.body.length <= MAX_IMAGE);
    assert.equal(input.body.subarray(0, 8).toString("hex"), "89504e470d0a1a0a"); assert.equal(input.body.readUInt32BE(16), 512); assert.equal(input.body.readUInt32BE(20), 512);
    const boundary = `studiovideo${id.replaceAll("-", "")}`; contentType = `multipart/form-data; boundary=${boundary}`; method = "POST"; pathname = "/upload/image";
    body = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="type"\r\n\r\ninput\r\n--${boundary}\r\nContent-Disposition: form-data; name="overwrite"\r\n\r\nfalse\r\n--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="studio-video-${id}-input.png"\r\nContent-Type: image/png\r\n\r\n`), input.body, Buffer.from(`\r\n--${boundary}--\r\n`)]);
  } else if (input.operation === "delete") { assert.equal(input.body, null); method = "POST"; pathname = "/queue"; body = Buffer.from(JSON.stringify({ delete: [id] })); }
  else {
    assert.equal(input.body, null);
    if (input.operation === "queue") pathname = "/queue";
    else if (input.operation === "history") pathname = `/history/${id}`;
    else if (input.operation === "health") pathname = "/system_stats";
    else if (input.operation === "checkpoint") pathname = "/object_info/UNETLoader";
    else if (input.operation === "textEncoder") pathname = "/object_info/CLIPLoader";
    else if (input.operation === "vae") pathname = "/object_info/VAELoader";
    else if (input.operation === "view") { assert.equal(typeof input.filename, "string"); assert.match(input.filename, new RegExp(`^studio-video-${id}_[0-9]{5,9}_\\.mp4$`, "u")); pathname = `/view?filename=${encodeURIComponent(input.filename)}&subfolder=&type=output`; maximumBytes = MAX_VIDEO; }
    else assert.fail("Unsupported video capability operation");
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
      const fail = code => { if (settled) return; const error = Object.assign(new Error("The bounded local video request did not complete. No retry was made."), { code }); handle?.destroy(error); finish(error); };
      const cancel = () => fail("VIDEO_REQUEST_CANCELLED"); const timer = setTimeout(() => fail("VIDEO_REQUEST_TIMEOUT"), config.requestTimeoutMs);
      try {
        handle = Reflect.apply(network.request, http, [{ hostname: "127.0.0.1", port, path: wire.pathname, method: wire.method, agent, headers: wire.body ? { Accept: "application/json", "Content-Type": wire.contentType, "Content-Length": wire.body.length } : { Accept: input.operation === "view" ? "video/mp4" : "application/json" } }, response => {
          const chunks = []; let bytes = 0;
          if (response.statusCode !== 200) { response.resume(); fail("VIDEO_HTTP_ERROR"); return; }
          const declared = Number(response.headers["content-length"]); if (Number.isFinite(declared) && declared > wire.maximumBytes) { response.destroy(); fail("VIDEO_RESPONSE_TOO_LARGE"); return; }
          response.on("data", chunk => { bytes += chunk.length; if (bytes > wire.maximumBytes) { response.destroy(); fail("VIDEO_RESPONSE_TOO_LARGE"); } else chunks.push(Buffer.from(chunk)); });
          response.once("error", () => fail("VIDEO_RESPONSE_FAILED")); response.once("aborted", () => fail("VIDEO_RESPONSE_INCOMPLETE"));
          response.once("end", () => response.complete ? finish(null, { statusCode: 200, body: Buffer.concat(chunks), contentType: String(response.headers["content-type"] ?? ""), responseBytes: bytes }) : fail("VIDEO_RESPONSE_INCOMPLETE"));
        }]);
        handle.once("error", () => fail("VIDEO_CONNECTION_FAILED")); signal?.addEventListener("abort", cancel, { once: true }); if (signal?.aborted) return cancel(); handle.end(wire.body ?? undefined);
      } catch { fail("VIDEO_CONNECTION_FAILED"); }
    });
  };
}
function installCapability(configuration, network) {
  assert.notEqual(process.env.STUDIO_VALIDATION_STAGE, "build"); assert.equal(Object.hasOwn(process, CAPABILITY), false);
  const config = validateConfiguration(configuration); Object.defineProperty(process, CAPABILITY, { value: Object.freeze({ configuration: config, request: makeRequester(config, network) }), enumerable: false, configurable: false, writable: false });
}
module.exports = { CAPABILITY, MODELS, WORKFLOW, validateConfiguration, readConfigurationFile, validateSubmit, validateWireRequest, installCapability, makeRequester };
