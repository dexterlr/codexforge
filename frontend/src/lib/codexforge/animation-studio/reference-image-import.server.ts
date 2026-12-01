import "server-only";
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import sharp from "sharp";

export const REFERENCE_MAX_BYTES = 4 * 1024 * 1024;
const MAX_PIXELS = 8 * 1024 * 1024;
const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");
export class ReferenceImageInputError extends Error {}
const invalid = (why: string): never => { throw new ReferenceImageInputError(why); };
export type QualifiedReferenceImage = {
  original: Buffer; originalSha256: string; width: number; height: number; prepared: Buffer; preparedSha256: string;
};

// Inspect framing before native decoding, including ancillary data. Compressed
// profiles/text and arbitrary ancillary payloads are not inputs to this v1 path.
function dimensions(bytes: Buffer): [number, number] {
  if (!Buffer.isBuffer(bytes) || bytes.length < 45 || bytes.length > REFERENCE_MAX_BYTES ||
      bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return invalid("Choose a static PNG up to 4 MiB.");
  let at = 8, count = 0, width = 0, height = 0, idat = false, afterIdat = false;
  while (at < bytes.length) {
    if (++count > 8192 || bytes.length - at < 12) return invalid("The PNG is incomplete or has too many chunks.");
    const length = bytes.readUInt32BE(at), end = at + length + 12;
    if (end > bytes.length) return invalid("The PNG is incomplete.");
    const name = bytes.toString("latin1", at + 4, at + 8);
    if (crc32(bytes.subarray(at + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) return invalid("The PNG failed its integrity check.");
    if (name === "IHDR") {
      if (count !== 1 || length !== 13) return invalid("Invalid PNG header.");
      width = bytes.readUInt32BE(at + 8); height = bytes.readUInt32BE(at + 12);
      if (width < 1 || height < 1 || width > 4096 || height > 4096 || width * height > MAX_PIXELS)
        return invalid("Use a PNG up to 4096 pixels per side and 8 megapixels total.");
    } else if (count === 1) return invalid("Invalid PNG header.");
    else if (name === "IEND") {
      if (length !== 0 || end !== bytes.length || !idat) return invalid("The PNG has missing pixels or extra data.");
      return [width, height];
    } else if (name === "IDAT") {
      if (afterIdat) return invalid("Invalid PNG image data ordering.");
      idat = true;
    } else {
      if (idat) afterIdat = true;
      if (!["PLTE","tRNS","sRGB","gAMA","cHRM","pHYs","sBIT","bKGD","tIME","tEXt"].includes(name) || length > 65536)
        return invalid("Use a single-frame PNG without compressed profiles, embedded documents or unsupported metadata.");
    }
    at = end;
  }
  return invalid("The PNG has no complete ending.");
}

export async function qualifyReferenceImage(original: Buffer): Promise<QualifiedReferenceImage> {
  const [width, height] = dimensions(original);
  try {
    const decoded = await sharp(original, { limitInputPixels: MAX_PIXELS, sequentialRead: true, failOn: "warning" })
      .toColourspace("srgb").flatten({ background: "#000000" }).removeAlpha().raw({ depth: "uchar" }).toBuffer({ resolveWithObject: true });
    if (decoded.info.width !== width || decoded.info.height !== height || decoded.info.channels !== 3 || decoded.data.length !== width * height * 3)
      return invalid("The complete PNG did not decode as one image.");
    const prepared = await sharp(decoded.data, { raw: { width, height, channels: 3 } })
      .resize(512, 512, { fit: "contain", position: "centre", background: "#000000", kernel: "lanczos3" })
      .png({ palette: false }).toBuffer();
    if (prepared.length > 1024 * 1024) return invalid("The fitted reference exceeds the local image asset size limit.");
    return { original, originalSha256: sha(original), width, height, prepared, preparedSha256: sha(prepared) };
  } catch (error) {
    if (error instanceof ReferenceImageInputError) throw error;
    return invalid("The complete PNG could not be decoded. No reference was saved.");
  }
}
