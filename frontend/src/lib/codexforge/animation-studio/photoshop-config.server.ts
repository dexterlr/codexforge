import "server-only";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, readdirSync, statfsSync, type Stats } from "node:fs";
import path from "node:path";
import { parseStudioJson } from "./store.server";
import { PHOTOSHOP_LIMITS, photoshopExact, photoshopHash, photoshopInteger, photoshopObject, photoshopFail } from "./photoshop-contract";

export type PhotoshopCatalogueSource = { sourceId: string; label: string; path: string; sha256: string; byteLength: number; lineageReceipt: string; lineageReceiptSha256: string };
export type PhotoshopConfiguration = {
  format: "studio-photoshop-configuration-v1";
  photoshop: { path: string; sha256: string; version: string };
  worker: { path: string; sha256: string }; script: { path: string; sha256: string };
  owner: { path: string; sha256: string }; workRoot: string;
  sources: PhotoshopCatalogueSource[];
};
const invalid = (): never => photoshopFail("PHOTOSHOP_CONFIGURATION_INVALID", "The pinned Photoshop configuration is unavailable or has changed. No native edit can start.");
const stamp = (s: Stats) => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join();
/** Hash and parse the same bounded buffer; reject links, aliases and mid-read changes. */
export function readPhotoshopFile(filename: string, maximum: number) {
  if (typeof filename !== "string" || !/^c:[\\/]/iu.test(filename) || filename.includes("\0")) return invalid();
  const resolved = path.resolve(filename), before = lstatSync(resolved);
  if (!before.isFile() || before.isSymbolicLink() || before.size < 1 || before.size > maximum || realpathSync.native(resolved).toLowerCase() !== resolved.toLowerCase()) return invalid();
  const fd = openSync(resolved, constants.O_RDONLY), bytes = Buffer.alloc(before.size); let offset = 0;
  try {
    if (stamp(fstatSync(fd)) !== stamp(before)) return invalid();
    while (offset < bytes.length) { const count = readSync(fd, bytes, offset, bytes.length - offset, null); if (!count) return invalid(); offset += count; }
    if (stamp(fstatSync(fd)) !== stamp(before)) return invalid();
  } finally { closeSync(fd); }
  if (stamp(lstatSync(resolved)) !== stamp(before) || realpathSync.native(resolved).toLowerCase() !== resolved.toLowerCase()) return invalid();
  return { path: resolved, bytes, byteLength: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}
function pinned(value: unknown, extension: string, maximum: number) {
  const v = photoshopObject(value); photoshopExact(v, "path,sha256"); photoshopHash(v.sha256);
  if (typeof v.path !== "string" || path.extname(v.path).toLowerCase() !== extension) return invalid();
  const file = readPhotoshopFile(v.path, maximum); if (file.sha256 !== v.sha256) return invalid();
  return { path: file.path, sha256: file.sha256 };
}
export function readPhotoshopConfiguration(environment: NodeJS.ProcessEnv = process.env): PhotoshopConfiguration {
  if (environment.CODEXFORGE_STUDIO_PHOTOSHOP_ENABLED !== "1") return photoshopFail("PHOTOSHOP_DISABLED", "Photoshop text editing is not configured on this Studio runtime.");
  const filename = environment.CODEXFORGE_STUDIO_PHOTOSHOP_CONFIG, expected = environment.CODEXFORGE_STUDIO_PHOTOSHOP_CONFIG_SHA256;
  if (!filename || !expected) return invalid(); photoshopHash(expected);
  const file = readPhotoshopFile(filename, 32768); if (file.sha256 !== expected) return invalid();
  const v = photoshopObject(parseStudioJson(new TextDecoder("utf-8", { fatal: true }).decode(file.bytes)));
  photoshopExact(v, "format,photoshop,worker,script,owner,workRoot,sources"); if (v.format !== "studio-photoshop-configuration-v1") return invalid();
  const tool = photoshopObject(v.photoshop); photoshopExact(tool, "path,sha256,version");
  if (typeof tool.version !== "string" || !tool.version.trim() || tool.version.length > 80 || /[\u0000-\u001f]/u.test(tool.version)) return invalid();
  const executable = pinned({ path: tool.path, sha256: tool.sha256 }, ".exe", 256 * 1024 ** 2);
  if (path.basename(executable.path).toLowerCase() !== "photoshop.exe") return invalid();
  const worker = pinned(v.worker, ".ps1", 1024 ** 2), script = pinned(v.script, ".jsx", 1024 ** 2), owner = pinned(v.owner, ".json", 16384);
  if (typeof v.workRoot !== "string" || !/^c:[\\/]/iu.test(v.workRoot)) return invalid();
  const workRoot = path.resolve(v.workRoot), ws = lstatSync(workRoot);
  if (!ws.isDirectory() || ws.isSymbolicLink() || workRoot === path.parse(workRoot).root || realpathSync.native(workRoot).toLowerCase() !== workRoot.toLowerCase()) return invalid();
  if (!Array.isArray(v.sources) || !v.sources.length || v.sources.length > 8) return invalid();
  const ids = new Set<string>();
  const sources = v.sources.map(raw => {
    const source = photoshopObject(raw); photoshopExact(source, "sourceId,label,path,sha256,byteLength,lineageReceipt,lineageReceiptSha256");
    if (typeof source.sourceId !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/u.test(source.sourceId) || ids.has(source.sourceId) || typeof source.label !== "string" || !source.label.trim() || source.label.length > 160 || /[\u0000-\u001f\u007f]/u.test(source.label) || typeof source.path !== "string" || !/^c:[\\/]/iu.test(source.path) || path.extname(source.path).toLowerCase() !== ".psd") return invalid();
    photoshopHash(source.sha256); photoshopInteger(source.byteLength, 26, PHOTOSHOP_LIMITS.psdBytes); ids.add(source.sourceId);
    pinned({ path: source.lineageReceipt, sha256: source.lineageReceiptSha256 }, ".json", 1024 ** 2);
    return source as unknown as PhotoshopCatalogueSource;
  });
  return { format: "studio-photoshop-configuration-v1", photoshop: { ...executable, version: tool.version }, worker, script, owner, workRoot, sources };
}
export function verifyPhotoshopSource(source: PhotoshopCatalogueSource) {
  const file = readPhotoshopFile(source.path, PHOTOSHOP_LIMITS.psdBytes);
  if (file.sha256 !== source.sha256 || file.byteLength !== source.byteLength) return photoshopFail("PHOTOSHOP_SOURCE_CHANGED", "The saved PSD has changed. Inspect and approve a fresh source version; the old text proposal cannot execute.");
  if (file.bytes.toString("ascii", 0, 4) !== "8BPS" || file.bytes.readUInt16BE(4) !== 1) return photoshopFail("PHOTOSHOP_NOT_PSD", "Select a genuine layered PSD source.");
  const receipt = readPhotoshopFile(source.lineageReceipt, 1024 ** 2);
  if (receipt.sha256 !== source.lineageReceiptSha256) return photoshopFail("PHOTOSHOP_SOURCE_LINEAGE_CHANGED");
  return file;
}
/** Cooperative task-retention guard, in addition to the qualified whole-milestone supervisor. */
export function checkPhotoshopWorkCapacity(root: string) {
  let bytes = 0, entries = 0;
  const visit = (directory: string) => {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      if (++entries > 10000 || item.isSymbolicLink()) return invalid();
      const filename = path.join(directory, item.name), s = lstatSync(filename);
      if (s.isSymbolicLink()) return invalid();
      if (s.isDirectory()) visit(filename); else if (s.isFile()) bytes += s.size; else return invalid();
      if (bytes + 512 * 1024 ** 2 > 2 * 1024 ** 3) return photoshopFail("PHOTOSHOP_WORK_CAPACITY", "Preserved native work has reached this isolated operation's storage limit.");
    }
  };
  visit(root); const free = statfsSync(root, { bigint: true });
  if (free.bavail * free.bsize < BigInt(4 * 1024 ** 3)) return photoshopFail("PHOTOSHOP_DISK_RESERVE", "The local free-space reserve is unavailable.");
  return bytes;
}
