import "server-only";
import { inflateSync } from "node:zlib";
import { hashJarvisChatCanonicalJson as digest, hashJarvisChatSha256 as sha } from "../jarvis-chat/jarvis-chat-crypto";
import { PHOTOSHOP_LIMITS, photoshopFail, type PhotoshopCanvas, type PhotoshopVerification } from "./photoshop-contract";

function crc32(bytes: Buffer): number { let crc = 0xffffffff; for (const byte of bytes) { crc ^= byte; for (let n = 0; n < 8; n++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); } return (crc ^ 0xffffffff) >>> 0; }
/** Strict bounded RGB8/RGBA8 PNG structural/decompression check; native pixel and
 * layer preservation are separately bound by the qualified adapter evidence. */
export function assertPhotoshopPng(bytes: Buffer, canvas: PhotoshopCanvas): void {
  if (!Buffer.isBuffer(bytes) || bytes.length < 57 || bytes.length > PHOTOSHOP_LIMITS.pngBytes || !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) photoshopFail("PHOTOSHOP_PNG_INVALID");
  let offset = 8, count = 0, idat = false, endedIdat = false, ended = false, channels = 0; const compressed: Buffer[] = [];
  while (offset < bytes.length) {
    if (++count > 1024 || bytes.length - offset < 12) photoshopFail("PHOTOSHOP_PNG_INVALID"); const length = bytes.readUInt32BE(offset), end = offset + 12 + length;
    if (end > bytes.length) photoshopFail("PHOTOSHOP_PNG_INVALID"); const type = bytes.toString("ascii", offset + 4, offset + 8), payload = bytes.subarray(offset + 8, end - 4);
    if (!/^[A-Za-z]{4}$/u.test(type) || bytes.readUInt32BE(end - 4) !== crc32(bytes.subarray(offset + 4, end - 4))) photoshopFail("PHOTOSHOP_PNG_INVALID");
    if (count === 1) { if (type !== "IHDR" || length !== 13 || payload.readUInt32BE(0) !== canvas.width || payload.readUInt32BE(4) !== canvas.height || payload[8] !== 8 || ![2,6].includes(payload[9]) || payload[10] || payload[11] || payload[12]) photoshopFail("PHOTOSHOP_PNG_INVALID"); channels = payload[9] === 2 ? 3 : 4; }
    else if (type === "IHDR") photoshopFail("PHOTOSHOP_PNG_INVALID");
    else if (type === "IDAT") { if (endedIdat || !length) photoshopFail("PHOTOSHOP_PNG_INVALID"); idat = true; compressed.push(payload); }
    else { if (idat) endedIdat = true; if (type === "IEND") { if (length || !idat || end !== bytes.length) photoshopFail("PHOTOSHOP_PNG_INVALID"); ended = true; } else if (type[0] === type[0].toUpperCase() && type !== "PLTE") photoshopFail("PHOTOSHOP_PNG_INVALID"); }
    offset = end;
  }
  if (!ended || !channels) photoshopFail("PHOTOSHOP_PNG_INVALID"); const row = 1 + canvas.width * channels, expected = row * canvas.height;
  let decoded: Buffer; try { decoded = inflateSync(Buffer.concat(compressed), { maxOutputLength: expected }); } catch { return photoshopFail("PHOTOSHOP_PNG_INVALID"); }
  if (decoded.length !== expected) photoshopFail("PHOTOSHOP_PNG_INVALID"); for (let y = 0; y < canvas.height; y++) if (decoded[y * row] > 4) photoshopFail("PHOTOSHOP_PNG_INVALID");
}
export function assertPhotoshopPsd(bytes: Buffer, canvas: PhotoshopCanvas): void {
  if (!Buffer.isBuffer(bytes) || bytes.length < 26 || bytes.length > PHOTOSHOP_LIMITS.psdBytes || bytes.toString("ascii", 0, 4) !== "8BPS" || bytes.readUInt16BE(4) !== 1 || !bytes.subarray(6, 12).equals(Buffer.alloc(6)) || ![3,4].includes(bytes.readUInt16BE(12)) || bytes.readUInt32BE(14) !== canvas.height || bytes.readUInt32BE(18) !== canvas.width || bytes.readUInt16BE(22) !== 8 || bytes.readUInt16BE(24) !== 3) photoshopFail("PHOTOSHOP_PSD_INVALID");
}
export function assertPhotoshopOutputBuffers(psd: Buffer, png: Buffer, proof: PhotoshopVerification): void {
  if (psd.length !== proof.outputBytes || sha(psd) !== proof.outputSha256 || png.length !== proof.pngBytes || sha(png) !== proof.pngSha256) photoshopFail("PHOTOSHOP_OUTPUT_BYTES_CHANGED"); assertPhotoshopPsd(psd, proof.canvas); assertPhotoshopPng(png, proof.canvas);
}
export const photoshopSame = (a: unknown, b: unknown): boolean => digest(a) === digest(b);
