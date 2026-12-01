import type { Asset, StudioId } from "./domain";

export const REFERENCE_ADAPTER = "studio-import-reference-png-v1";
export const REFERENCE_RECIPE = "srgb-black-contain-512-lanczos3-v1";
export const validReferenceLabel = (value: string) => value === value.trim() && value.length >= 1 && value.length <= 80 &&
  !/[\p{C}/\\:<>`]/u.test(value);
/** Records and their immutable file paths are project-scoped by the normal asset contract. */
export const referenceAssetId = (sourceSha256: string): StudioId<"asset"> => `asset_reference_${sourceSha256}`;
export function validReferenceProvenance(a: Asset): boolean {
  const p = a.provenance, m = p.adapterMetadata, s = m?.settings;
  if (!s || !m || m.adapterId !== REFERENCE_ADAPTER || m.provider !== null || m.model !== null || m.providerJobId !== null || m.externalGenerationId !== null ||
      a.assetType !== "IMAGE" || a.version !== 1 || a.approvalState !== "DRAFT" || a.rights.status !== "UNKNOWN" || a.rights.evidence !== null || a.rights.license !== null ||
      a.lineage.length || a.dependencies.length || a.supersededBy !== null || p.jobId !== null || p.promptId !== null || p.negativePrompt !== null ||
      p.parentAssets.length || p.referenceAssets.length || p.rejectionReason !== null || p.cost.minorUnits !== 0 ||
      Object.keys(s).sort().join() !== "byteLength,contentType,height,recipe,sourceByteLength,sourceHeight,sourceLabel,sourceSha256,sourceWidth,width") return false;
  const bound = (n:unknown,min:number,max:number) => typeof n === "number" && Number.isInteger(n) && n >= min && n <= max;
  return typeof s.sourceSha256 === "string" && /^[a-f0-9]{64}$/u.test(s.sourceSha256) && a.assetId === referenceAssetId(s.sourceSha256) &&
    typeof s.sourceLabel === "string" && validReferenceLabel(s.sourceLabel) && s.recipe === REFERENCE_RECIPE && s.contentType === "image/png" &&
    s.width === 512 && s.height === 512 && bound(s.sourceByteLength,45,4*1024*1024) && bound(s.byteLength,45,1024*1024) &&
    bound(s.sourceWidth,1,4096) && bound(s.sourceHeight,1,4096) && Number(s.sourceWidth)*Number(s.sourceHeight) <= 8388608;
}
