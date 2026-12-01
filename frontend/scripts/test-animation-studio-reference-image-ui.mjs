// Executes the actual TSX event handlers with synthetic React hooks and a local,
// in-memory transport. Not a browser screenshot, inference or personal Studio.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { setImmediate as tick } from "node:timers/promises";
import ts from "typescript";
import { blockStudioTestNetwork, createStudioTestLoader } from "./animation-studio-test-loader.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const attempts = blockStudioTestNetwork(), loader = createStudioTestLoader(root);
const filename = path.join(root, "src/lib/codexforge/animation-studio/components/ReferenceImageImport.tsx");
const contract = loader.load("@/lib/codexforge/animation-studio/studio-chat-contract");
const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), { fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV1kAAAAASUVORK5CYII=", "base64");
const file = bytes => new File([bytes], "Maud.png", { type: "image/png" });
const image = { assetId: "asset_reference_" + createHash("sha256").update(png).digest("hex"), version: 1, contentHash: "b".repeat(64) };
const receipt = { ok: true, original: { width: 1, height: 1, sha256: createHash("sha256").update(png).digest("hex") }, image: { ...image, width: 512, height: 512, label: "Maud" }, replayed: false };
const ok = (body = receipt) => Response.json(body);
const savedWindow = globalThis.window;
globalThis.window = { setTimeout, clearTimeout };

function harness(reply = async () => ok(), read = async () => true) {
  let pointer = 0, tree;
  const slots = [], effects = [], calls = [], reads = [], busy = [];
  const hooks = {
    useState(initial) { const i = pointer++; if (!(i in slots)) slots[i] = initial; return [slots[i], value => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }]; },
    useRef(initial) { const i = pointer++; return (slots[i] ??= { current: initial }); },
    useEffect(fn) { const i = pointer++; if (!(i in slots)) { slots[i] = {}; effects.push(() => { slots[i].cleanup = fn(); }); } },
  };
  const mod = new Module(filename);
  mod.require = id => id === "react" ? hooks : id === "react/jsx-runtime" ? Module.createRequire(filename)(id) :
    id === "../studio-chat-contract" ? contract : id === "../reference-image-contract" ? loader.load("@/lib/codexforge/animation-studio/reference-image-contract") : (() => { throw Error("Unexpected UI dependency: " + id); })();
  mod._compile(compiled, filename);
  const props = { id: "test", projectId: "project_test", disabled: false, canCheck: true, request: (...args) => { calls.push(args); return reply(...args); }, onRead: async ref => { reads.push(ref); return read(ref); }, onBusy: v => busy.push(v) };
  function render() { pointer = 0; tree = mod.exports.ReferenceImageImport(props); while (effects.length) effects.shift()(); }
  const flat = node => Array.isArray(node) ? node.flatMap(flat) : node?.props ? [node, ...flat(node.props.children)] : [];
  const list = () => flat(tree);
  const one = (type, pred = () => true) => { const result = list().filter(n => n.type === type && pred(n)); assert.equal(result.length, 1, `Expected one ${type}`); return result[0]; };
  const button = name => one("button", n => n.props.children === name);
  const action = () => button("Import and select reference");
  async function settle() { for (let i = 0; i < 20; i++) { await tick(); render(); } }
  async function choose(blob = file(png)) { one("input", n => n.props.type === "file").props.onChange({ target: { files: [blob] } }); await settle(); }
  function loaded() { const preview = one("img"); assert.equal(preview.props.style.objectFit, "contain"); assert.equal(preview.props.style.aspectRatio, "1"); assert.match(preview.props.src, /^blob:/); preview.props.onLoad({ currentTarget: { naturalWidth: 1, naturalHeight: 1 } }); render(); }
  function dispose() { for (const slot of slots) slot?.cleanup?.(); }
  render(); return { props, calls, reads, busy, choose, loaded, one, button, action, list, settle, render, dispose };
}
const passed = [];
async function test(name, work) { await work(); passed.push(name); }
try {
  await test("Preview is local; exact original POST only after explicit action; exact receipt and saved reference required", async () => {
    const h = harness(); try {
      const chosen = file(png); await h.choose(chosen); assert.equal(h.calls.length, 0); assert.equal(h.action().props.disabled, true); h.loaded();
      const click = h.action().props.onClick; click(); click(); await h.settle();
      assert.equal(h.calls.length, 1); const [url, init] = h.calls[0];
      assert.equal(url, "/api/codexforge/animation-studio/reference-image?projectId=project_test&label=Maud"); assert.equal(init.method, "POST");
      assert.equal(init.body, chosen); assert.equal(init.redirect, "error"); assert.equal(init.headers["Content-Type"], "image/png");
      assert.deepEqual(h.reads, [image]); assert.deepEqual(h.busy, [true, false]); assert.match(h.one("p", n => n.props.role === "status").props.children, /saved and selected/);
    } finally { h.dispose(); }
  });
  await test("Malformed, oversized and excessive-dimension files never preview or send", async () => {
    const h = harness(); try {
      const huge = Buffer.from(png); huge.writeUInt32BE(12000, 16);
      for (const data of [Buffer.from("not a PNG"), Buffer.alloc(4194305), huge]) { await h.choose(file(data)); assert.equal(h.list().some(n => n.type === "img"), false); h.one("p", n => n.props.role === "alert"); }
      assert.equal(h.calls.length, 0);
    } finally { h.dispose(); }
  });
  await test("Unsafe labels and busy app state cannot start an import", async () => {
    const h = harness(); try {
      await h.choose(); h.loaded(); const field = h.one("input", n => n.props.id === "test-label"); field.props.onChange({ target: { value: "../bad" } }); h.render();
      assert.equal(h.action().props.disabled, true); h.action().props.onClick(); assert.equal(h.calls.length, 0);
      field.props.onChange({ target: { value: "Maud" } }); h.props.disabled = true; h.render(); h.action().props.onClick(); assert.equal(h.calls.length, 0);
    } finally { h.dispose(); }
  });
  await test("Lost or mismatched receipt cannot auto-select or redispatch; manual reconciliation is read-only", async () => {
    for (const reply of [async () => { throw Error("lost"); }, async () => ok({ ...receipt, original: { ...receipt.original, sha256: "c".repeat(64) } })]) {
      const h = harness(reply); try {
        await h.choose(); h.loaded(); h.action().props.onClick(); await h.settle();
        assert.equal(h.reads.length, 0); assert.equal(h.action().props.disabled, true); h.action().props.onClick(); h.button("Check saved images").props.onClick(); await h.settle();
        assert.equal(h.calls.length, 1); assert.deepEqual(h.reads, [null]); assert.match(h.one("p", n => n.props.role === "status").props.children, /select the right image yourself/);
      } finally { h.dispose(); }
    }
  });
  await test("Saved receipt missing from the list uses read-only reconciliation, not another upload", async () => {
    let reads = 0; const h = harness(undefined, async () => ++reads > 1); try {
      await h.choose(); h.loaded(); h.action().props.onClick(); await h.settle(); h.button("Check saved images").props.onClick(); await h.settle();
      assert.equal(h.calls.length, 1); assert.deepEqual(h.reads, [image, image]); assert.match(h.one("p", n => n.props.role === "status").props.children, /saved and selected/);
    } finally { h.dispose(); }
  });
  await test("Leaving the shot before the response aborts waiting and never selects a stale image", async () => {
    let release; const h = harness(() => new Promise(r => { release = r; }));
    await h.choose(); h.loaded(); h.action().props.onClick(); assert.equal(h.calls.length, 1); h.dispose();
    assert.equal(h.calls[0][1].signal.aborted, true); release(ok()); await tick(); assert.equal(h.reads.length, 0);
  });
  assert.deepEqual(attempts, []); console.log(JSON.stringify({ passed: passed.length, checks: passed, actualNetwork: 0, personalWrites: 0, browserAcceptance: false }));
} finally { globalThis.window = savedWindow; }
