"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
require("./codexforge-brain-runtime.cjs");
const { memoryStores, controlSegments, storageLocation, verifiedContainer, selectStorage, withStorageMaintenance } =
  require("@/lib/codexforge/brain/learning/brain-storage.server");
const { replayPendingCaptures } = require("@/lib/codexforge/brain/learning/retained-chat-memory.server");
const workspace = process.cwd();

function inventory(container) {
  const hash = createHash("sha256"), counts = {};
  function walk(absolute, relative) {
    const stat = fs.lstatSync(absolute);
    if (path.relative(absolute, fs.realpathSync.native(absolute)) || stat.isSymbolicLink()) throw Error("Redirected Brain data.");
    if (stat.isDirectory()) {
      hash.update("dir\0" + relative + "\0");
      for (const name of fs.readdirSync(absolute).sort()) walk(path.join(absolute, name), relative + "/" + name);
    } else {
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1048576) throw Error("Unexpected Brain data file.");
      const data = fs.readFileSync(absolute);
      hash.update("file\0" + relative + "\0" + createHash("sha256").update(data).digest("hex") + "\0");
      const store = counts[relative.split("/")[0]];
      store.files++; store.bytes += data.length;
    }
  }
  for (const name of memoryStores) {
    counts[name] = { files: 0, bytes: 0 };
    const directory = path.join(container, ...controlSegments, name);
    if (fs.lstatSync(directory, { throwIfNoEntry: false })) walk(directory, name);
  }
  return { sha256: hash.digest("hex"), stores: counts };
}

function overlaps(a, b) {
  const relative = path.relative(a, b);
  return !relative || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
}
function migrate(target) {
  if (!target || !/^[a-z]:[\\/]/i.test(target)) throw Error("Supply a fresh absolute directory on a local drive.");
  const container = path.resolve(target), parent = path.dirname(container);
  if (parent === container || path.relative(parent, fs.realpathSync.native(parent)) || fs.lstatSync(container, { throwIfNoEntry: false })) {
    throw Error("The destination must be a new directory beneath an existing, unredirected parent.");
  }
  replayPendingCaptures();
  return withStorageMaintenance(() => {
    const source = verifiedContainer(storageLocation());
    for (const other of [source, workspace]) if (overlaps(other, container) || overlaps(container, other)) throw Error("Overlapping Brain locations.");
    const before = inventory(source);
    const copied = spawnSync("pwsh.exe", ["-NoProfile", "-NonInteractive", "-File", path.join(__dirname, "copy-codexforge-brain-store.ps1"),
      "-Source", path.join(source, ...controlSegments), "-Container", container, "-Stores", memoryStores.join(",")],
      { encoding: "utf8", windowsHide: true });
    if (copied.error) throw copied.error;
    if (copied.status !== 0) throw Error("Permission-preserving copy failed. The original is still active. " + copied.stderr.trim());
    const after = inventory(container);
    if (after.sha256 !== before.sha256 || inventory(source).sha256 !== before.sha256) throw Error("Memory verification differed. The original is still active.");
    const location = { version: 1, workspace, container, storeId: randomUUID() };
    const marker = fs.openSync(path.join(container, ...controlSegments, "store-id"), "wx");
    try { fs.writeFileSync(marker, location.storeId); fs.fsyncSync(marker); } finally { fs.closeSync(marker); }
    selectStorage(location);
    return { active: path.join(container, ...controlSegments), verified: after };
  });
}

function main(action, value) {
  if (action === "move" && value) return migrate(value);
  if (action === "replay") { replayPendingCaptures(); return { replayed: true }; }
  if (action === "status") {
    return withStorageMaintenance(() => {
      const active = verifiedContainer(storageLocation());
      return { active: path.join(active, ...controlSegments), verified: inventory(active) };
    });
  }
  if (action === "restore-original") return withStorageMaintenance(() => {
    const active = verifiedContainer(storageLocation());
    const original = inventory(workspace);
    if (inventory(active).sha256 !== original.sha256) throw Error("The stores diverged. Move to a fresh recovery directory to preserve newer records.");
    selectStorage(null);
    return { active: path.join(workspace, ...controlSegments), verified: original };
  });
  throw Error("Use status, move <new absolute directory>, replay, or restore-original.");
}
if (require.main === module) {
  try { console.log(JSON.stringify(main(process.argv[2], process.argv[3]))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
