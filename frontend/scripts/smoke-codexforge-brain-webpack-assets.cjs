"use strict";

const assert = require("node:assert/strict");
const { Script } = require("node:vm");

// Run against a local Next development server started with --webpack.
async function checkAssets() {
  const url = new URL("/brain", process.argv[2] || "http://127.0.0.1:3000");
  const response = await fetch(url);
  assert.equal(response.status, 200, "The Brain route must load");
  const html = await response.text();
  const scripts = new Set(Array.from(html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g),
    match => new URL(match[1].replaceAll("&amp;", "&"), url).href));
  const chunks = new Map();
  for (const src of scripts) {
    const path = new URL(src).pathname;
    if (!path.startsWith("/_next/static/chunks/")) continue;
    const asset = await fetch(src, { headers: { "Accept-Encoding": "gzip, deflate, br" } });
    assert.equal(asset.status, 200, path);
    const body = await asset.text();
    try {
      new Script(body, { filename: path });
    } catch (error) {
      throw new Error(path + " contains incomplete or invalid JavaScript: " + error.message);
    }
    chunks.set(path, body);
  }
  const prefix = "/_next/static/chunks/";
  const pagePaths = [...chunks.keys()].filter(path =>
    /^\/_next\/static\/chunks\/app\/brain\/page-[0-9a-f]+\.js$/.test(path));
  assert.equal(pagePaths.length, 1, "Expected one development Brain page script with a content hash");
  const page = chunks.get(pagePaths[0]);
  for (const [chunk, module] of [
    ["navigation-registry.js", "navigation-shell/navigation-route-registry.ts"],
    ["command-registry.js", "command-palette/command-registry.ts"],
  ]) {
    const definition = '/***/ "(app-pages-browser)/./src/lib/codexforge/' + module + '":';
    assert(chunks.get(prefix + chunk)?.includes(definition), chunk + " must supply its registry");
    assert(!page.includes(definition), "The Brain page must not duplicate " + module);
  }
  console.log("PASS all initial Brain scripts parsed, including the versioned page and both shared registries");
}

checkAssets().catch(error => { console.error(error); process.exitCode = 1; });
