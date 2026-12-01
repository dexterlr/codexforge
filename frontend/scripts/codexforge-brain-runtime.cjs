"use strict";

// The local Brain processes run the same TypeScript modules as the Next server.
// Source paths are relative to this installation. Storage is relative to the worker's cwd.
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");

const source = path.resolve(__dirname, "..", "src");
const resolve = Module._resolveFilename;
Module._resolveFilename = function(request, ...args) {
  return resolve.call(this, request.startsWith("@/") ? path.join(source, request.slice(2)) : request, ...args);
};
const load = Module._load;
Module._load = function(request, ...args) {
  return request === "server-only" ? {} : load.call(this, request, ...args);
};
function compileTypeScript(sourceText, filename) {
  const ts = require("typescript");
  return ts.transpileModule(sourceText, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  }).outputText;
}
let compile = compileTypeScript;
// A Desktop prompt starts a fresh process with a five-second deadline. Use the
// Windows compiler shipped with this installation of Next when it is available.
function usePromptCompiler() {
  if (process.platform !== "win32" || compile !== compileTypeScript) return;
  let swc;
  try { swc = require("@next/swc-win32-" + process.arch + "-msvc"); }
  catch { return; }
  const options = Buffer.from(JSON.stringify({ jsc: { parser: { syntax: "typescript" }, target: "es2022" }, module: { type: "commonjs" } }));
  compile = sourceText => swc.transformSync(sourceText, false, options).code;
}
module.exports = { usePromptCompiler };
require.extensions[".ts"] = function(module, filename) {
  module._compile(compile(fs.readFileSync(filename, "utf8"), filename), filename);
};
