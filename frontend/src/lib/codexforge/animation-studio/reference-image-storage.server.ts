import "server-only";
import { randomBytes } from "node:crypto";
import type { CreatorNativeRoot } from "@/lib/codexforge/creator/creator-native-filesystem.server";
import { hashJarvisChatSha256 as sha } from "../jarvis-chat/jarvis-chat-crypto";
import type { Asset, StudioId } from "./domain";
import { readStudioFootage, writeStudioFootageSource } from "./footage-storage.server";
import type { QualifiedReferenceImage } from "./reference-image-import.server";
import { validateAssetManifest } from "./validation";
import { resolveAssetPath, resolveStudioPath } from "./workspace";

import { REFERENCE_ADAPTER, REFERENCE_RECIPE as recipe, validReferenceLabel, referenceAssetId } from "./reference-image-contract";
const hashPattern = /^[a-f0-9]{64}$/u;
const invalid = (): never => { throw new Error("Reference image binding unavailable."); };
const sourcePath = (projectId: StudioId<"project">, sha256: string) => {
  if (!hashPattern.test(sha256)) return invalid();
  return resolveStudioPath(projectId, "generation") + "/reference-originals/" + sha256 + ".png.json";
};
export function makeReferenceAsset(projectId: StudioId<"project">, currency: string, q: QualifiedReferenceImage, label: string, at: string): Asset {
  if (!validReferenceLabel(label) || ![q.width,q.height].every(n => Number.isInteger(n) && n >= 1 && n <= 4096) || q.width*q.height > 8388608 ||
      q.original.length < 45 || q.original.length > 4*1024*1024 || q.prepared.length < 45 || q.prepared.length > 1024*1024 ||
      q.original.readUInt32BE(16) !== q.width || q.original.readUInt32BE(20) !== q.height ||
      q.prepared.readUInt32BE(16) !== 512 || q.prepared.readUInt32BE(20) !== 512 ||
      sha(q.original) !== q.originalSha256 || sha(q.prepared) !== q.preparedSha256) return invalid();
  const ref = { assetId: referenceAssetId(q.originalSha256), version: 1 };
  return validateAssetManifest({
    schemaVersion: 1, projectId, ...ref, assetType: "IMAGE", contentHash: q.preparedSha256,
    sourcePath: resolveAssetPath(projectId, ref, "IMAGE", q.preparedSha256), createdAt: at,
    rights: { status: "UNKNOWN", license: null, evidence: null }, approvalState: "DRAFT", supersededBy: null, dependencies: [], lineage: [],
    provenance: { adapterMetadata: { adapterId: REFERENCE_ADAPTER, provider: null, model: null, providerJobId: null, externalGenerationId: null,
      settings: { sourceLabel: label, sourceSha256: q.originalSha256, sourceWidth: q.width, sourceHeight: q.height,
        sourceByteLength: q.original.length, byteLength: q.prepared.length, width: 512, height: 512, contentType: "image/png", recipe } },
      promptId: null, negativePrompt: null, referenceAssets: [], timestamp: at, cost: { currency, minorUnits: 0 },
      contentHash: q.preparedSha256, parentAssets: [], jobId: null, approvalState: "DRAFT", rejectionReason: null },
  });
}
export function referenceOriginal(root: CreatorNativeRoot, asset: Asset): Buffer {
  const m = asset.provenance.adapterMetadata, s = m?.settings;
  if (m?.adapterId !== REFERENCE_ADAPTER || !s || typeof s.sourceSha256 !== "string" ||
      asset.assetId !== referenceAssetId(s.sourceSha256) || s.recipe !== recipe ||
      typeof s.sourceByteLength !== "number" || !Number.isInteger(s.sourceByteLength) || s.sourceByteLength < 45 || s.sourceByteLength > 4*1024*1024) return invalid();
  return readStudioFootage(root, sourcePath(asset.projectId, s.sourceSha256), s.sourceSha256, s.sourceByteLength);
}
export function writeReferenceFiles(root: CreatorNativeRoot, asset: Asset, q: QualifiedReferenceImage) {
  writeStudioFootageSource(root, sourcePath(asset.projectId, q.originalSha256), {
    contentHash: q.originalSha256, byteLength: q.original.length, read: (at, n) => q.original.subarray(at, at+n),
  });
  // The chat-ready RGB copy fits the ordinary 1 MiB project IMAGE pathway;
  // unlike the original its path contains raw PNG bytes, not a chunk index.
  const target = asset.sourcePath.split("/");
  try { root.writeAtomicExclusive(target, `reference-${randomBytes(12).toString("hex")}.tmp`, q.prepared); }
  catch (error) { if ((error as {code?:string}).code !== "already_exists" || !root.readFile(target, 1024*1024).equals(q.prepared)) throw error; }
}
