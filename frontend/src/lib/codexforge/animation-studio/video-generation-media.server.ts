import "server-only";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync, openSync, closeSync, fsyncSync, writeSync } from "node:fs";
import path from "node:path";
import { hashJarvisChatCanonicalJson as digest } from "../jarvis-chat/jarvis-chat-crypto";
import { readStudioRenderConfiguration, type StudioRenderConfiguration } from "./editorial-v2-render-config.server";
import { qualifyStudioMediaImportFile, type StagedStudioMediaImport } from "./footage-import.server";
import type { StudioFootageByteSource } from "./footage-storage.server";
import { VIDEO_MAXIMUM_BYTES, VIDEO_WORKFLOW_DIGEST, buildVideoGenerationWorkflow, videoGenerationProposalDigest, validateVideoGenerationProposal, validateVideoGenerationPromptId, videoGenerationFailure, type VideoGenerationProposal } from "./video-generation-contract";
import type { VideoGenerationOutput } from "./video-generation-engine.server";

export const VIDEO_CONVERSION_FILTER = "fps=25:round=near:eof_action=round,scale=in_color_matrix=bt601:out_color_matrix=bt709:in_range=tv:out_range=tv,setsar=1,format=yuv420p,setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709";
export type VideoNativeTechnical = { width: 512; height: 512; frames: 81; fps: 24; duration: { numerator: 81; denominator: 24 }; audio: false };
export type VideoEditorialConversion = { format: "studio-video-editorial-conversion-v1"; nativeSha256: string; editorialSha256: string; nativeFrames: 81; nativeFps: 24; editorialFrames: 84; editorialFps: 25; width: 512; height: 512; audio: false; sourceMatrix: "bt601-limited"; outputMatrix: "bt709-limited"; primariesTransfer: "SDR-BT709-assumption"; method: "frame-resample-no-speed-relabel"; proofDigest: string };
export interface QualifiedVideoGenerationOutput {
  readonly promptId: string; readonly proposalDigest: string; readonly workflowDigest: typeof VIDEO_WORKFLOW_DIGEST;
  readonly native: StudioFootageByteSource & { readonly technical: VideoNativeTechnical };
  readonly editorial: StagedStudioMediaImport; readonly conversion: Readonly<VideoEditorialConversion>;
}
const qualified = new WeakSet<object>();
export function assertQualifiedVideoOutput(value: QualifiedVideoGenerationOutput): void {
  if (!value || !qualified.has(value)) videoGenerationFailure("VIDEO_OUTPUT_UNQUALIFIED", "Only independently decoded and canonically qualified output can be published.");
}
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
function ordinary(file: string, directory = false): void {
  assert.match(file, /^C:\\/iu); assert.equal(path.resolve(file), file);
  const st = lstatSync(file); assert.equal(st.isSymbolicLink(), false); assert.equal(realpathSync.native(file).toLowerCase(), file.toLowerCase());
  assert.ok(directory ? st.isDirectory() : st.isFile()); if (!directory) assert.equal(st.nlink, 1);
}
function within(root: string, file: string): void { const relative = path.relative(root, file); assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative)); }
function fileBytes(file: string): Buffer { ordinary(file); assert.ok(lstatSync(file).size > 0 && lstatSync(file).size <= VIDEO_MAXIMUM_BYTES); return readFileSync(file); }
function durable(file: string, bytes: Buffer): void {
  ordinary(path.dirname(file), true); const fd = openSync(file, "wx", 0o600);
  try { let written = 0; while (written < bytes.length) { const count = writeSync(fd, bytes, written, bytes.length - written); assert.ok(count > 0); written += count; } fsyncSync(fd); } finally { closeSync(fd); }
}
function writeRecord(file: string, value: unknown): void { const bytes = Buffer.from(JSON.stringify(value) + "\n"); assert.ok(bytes.length <= 1024 * 1024); durable(file, bytes); }
function sameConfiguration(config: StudioRenderConfiguration): void { assert.equal(digest(readStudioRenderConfiguration()), digest(config)); }
async function run(config: StudioRenderConfiguration, folder: string, tool: "ffmpeg" | "ffprobe", args: string[]): Promise<string> {
  sameConfiguration(config);
  const env: NodeJS.ProcessEnv = { NODE_ENV: "production", PATH: path.dirname(config[tool].path), TEMP: folder, TMP: folder, AV_LOG_FORCE_NOCOLOR: "1" };
  for (const key of ["SystemRoot", "WINDIR"]) if (process.env[key]) env[key] = process.env[key];
  const record = { tool: config[tool], args, startedAt: new Date().toISOString(), endedAt: "", exitCode: null as number | null, stdout: "", stderr: "", error: null as string | null };
  return await new Promise<string>((resolve, reject) => {
    const child = spawn(config[tool].path, args, { cwd: folder, env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let done = false, output = 0, errors = 0;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = (reason: string) => {
      if (!record.error) {
        record.error = reason;
        try { child.kill("SIGKILL"); } catch { /* This exact spawned child remains an unconfirmed owned process; never target another PID. */ }
        killTimer = setTimeout(() => settle(new Error(`${reason}; owned media process closure was not confirmed within the five-second settlement bound`)), 5000);
      }
    };
    const timer = setTimeout(() => stop("Bounded media command exceeded 120 seconds"), 120000);
    const settle = (error?: Error) => { if (done) return; done = true; clearTimeout(timer); if (killTimer) clearTimeout(killTimer); record.endedAt = new Date().toISOString(); if (error) record.error = error.message;
      try { writeRecord(path.join(folder, `media-command-${randomBytes(8).toString("hex")}.json`), record); sameConfiguration(config); } catch (e) { reject(e); return; }
      if (record.error) reject(new Error(record.error)); else resolve(record.stdout);
    };
    child.stdout.on("data", (chunk: Buffer) => { output += chunk.length; if (output > 512 * 1024) stop("Bounded media output exceeded limit"); else record.stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { errors += chunk.length; if (errors > 64 * 1024) stop("Bounded media diagnostics exceeded limit"); else record.stderr += chunk.toString("utf8"); });
    child.once("error", settle); child.once("close", code => { record.exitCode = code; settle(code === 0 ? undefined : new Error(record.error ?? "Media command failed")); });
  });
}
type Probe = { streams: Array<Record<string, unknown>>; frames: Array<Record<string, unknown>>; format: { size: string; duration: string; format_name: string; tags?: { prompt?: string } } };
/** Pure exact-clock check also exercised with synthetic negative probes. */
export function assertVideoProbe(value: Probe, bytes: number, fps: 24 | 25, frames: 81 | 84): void {
  assert.equal(value.streams.length, 1); const s = value.streams[0];
  assert.equal(s.codec_type, "video"); assert.equal(s.codec_name, "h264"); assert.equal(s.pix_fmt, "yuv420p"); assert.equal(s.width, 512); assert.equal(s.height, 512);
  assert.equal(s.r_frame_rate, `${fps}/1`); assert.equal(s.avg_frame_rate, `${fps}/1`); assert.equal(Number(s.start_pts), 0);
  assert.equal(Number(s.nb_read_frames), frames); assert.equal(value.frames.length, frames); assert.equal(value.format.size, String(bytes));
  assert.equal(value.format.format_name, "mov,mp4,m4a,3gp,3g2,mj2"); assert.ok(Math.abs(Number(value.format.duration) - frames / fps) < 0.000001);
  const time = /^([1-9][0-9]*)\/([1-9][0-9]*)$/u.exec(String(s.time_base)); assert.ok(time); const n = BigInt(time[1]), d = BigInt(time[2]);
  value.frames.forEach((frame, i) => { assert.match(String(frame.best_effort_timestamp), /^(0|[1-9][0-9]*)$/u); assert.equal(BigInt(String(frame.best_effort_timestamp)) * n * BigInt(fps), BigInt(i) * d); if (frame.pkt_duration !== undefined) assert.equal(BigInt(String(frame.pkt_duration)) * n * BigInt(fps), d); });
  assert.equal(BigInt(String(s.duration_ts)) * n * BigInt(fps), BigInt(frames) * d);
  assert.ok(s.sample_aspect_ratio === "1:1" || fps === 24 && s.sample_aspect_ratio === undefined);
  if (fps === 24) {
    assert.ok([undefined, "unknown", "unspecified", "smpte170m", "bt470bg"].includes(s.color_space as string));
    assert.ok([undefined, "unknown", "unspecified", "tv"].includes(s.color_range as string));
    for (const key of ["color_primaries", "color_transfer"]) assert.ok([undefined, "unknown", "unspecified", "bt709"].includes(s[key] as string));
  } else { for (const key of ["color_space", "color_primaries", "color_transfer"]) assert.equal(s[key], "bt709"); assert.equal(s.color_range, "tv"); }
}
async function probe(config: StudioRenderConfiguration, folder: string, file: string, fps: 24 | 25, frames: 81 | 84): Promise<Probe> {
  const fields = "stream=index,codec_type,codec_name,pix_fmt,width,height,r_frame_rate,avg_frame_rate,time_base,start_pts,duration_ts,nb_read_frames,sample_aspect_ratio,color_range,color_space,color_transfer,color_primaries:format=format_name,duration,size,start_time:format_tags=prompt:frame=best_effort_timestamp,pkt_duration";
  const value = JSON.parse(await run(config, folder, "ffprobe", ["-v", "error", "-hide_banner", "-protocol_whitelist", "file,pipe", "-count_frames", "-show_streams", "-show_format", "-show_frames", "-show_entries", fields, "-of", "json", file])) as Probe;
  assertVideoProbe(value, fileBytes(file).length, fps, frames); return value;
}
async function decode(config: StudioRenderConfiguration, folder: string, file: string, frames: number): Promise<string> {
  const text = await run(config, folder, "ffmpeg", ["-hide_banner", "-v", "error", "-xerror", "-nostdin", "-threads", "1", "-err_detect", "explode", "-protocol_whitelist", "file,pipe", "-i", file, "-map", "0:v:0", "-an", "-sn", "-dn", "-fps_mode", "passthrough", "-f", "framemd5", "-hash", "sha256", "pipe:1"]);
  const rows = text.split(/\r?\n/u).filter(line => line.trim() && !line.startsWith("#")); assert.equal(rows.length, frames);
  for (const row of rows) { const fields = row.split(",").map(v => v.trim()); assert.equal(fields.length, 6); assert.match(fields[5], /^[a-f0-9]{64}$/u); }
  return sha(text);
}
/** Retains native bytes; the only editorial conversion is fixed numerical matrix conversion and 24→25 resampling. */
export async function qualifyVideoGenerationOutput(output: VideoGenerationOutput, input: VideoGenerationProposal): Promise<QualifiedVideoGenerationOutput> {
  const proposal = validateVideoGenerationProposal(input), id = validateVideoGenerationPromptId(output.promptId), config = readStudioRenderConfiguration(process.env, { forceHash: true });
  assert.equal(output.proposalDigest, videoGenerationProposalDigest(proposal)); assert.equal(output.graphDigest, digest(buildVideoGenerationWorkflow(proposal, id)));
  assert.equal(output.mime, "video/mp4"); assert.ok(Buffer.isBuffer(output.bytes) && output.bytes.length > 0 && output.bytes.length <= VIDEO_MAXIMUM_BYTES); assert.equal(sha(output.bytes), output.sha256);
  ordinary(config.workRoot, true); const folder = path.join(config.workRoot, `video-generation-${id}`); within(config.workRoot, folder);
  if (!existsSync(folder)) mkdirSync(folder, { recursive: false }); ordinary(folder, true);
  const nativeFile = path.join(folder, "native.mp4"), editorialFile = path.join(folder, "source.mp4"), intentFile = path.join(folder, "intent.json"), failure = path.join(folder, "failure.json");
  if (existsSync(failure)) videoGenerationFailure("VIDEO_MEDIA_REVIEW_REQUIRED", "A retained media qualification failed; it was not automatically retried or overwritten.");
  const intent = { format: "studio-video-media-intent-v1", promptId: id, proposalDigest: output.proposalDigest, graphDigest: output.graphDigest, nativeSha256: output.sha256, nativeBytes: output.bytes.length, tools: { ffmpeg: config.ffmpeg, ffprobe: config.ffprobe }, filter: VIDEO_CONVERSION_FILTER };
  if (existsSync(intentFile)) { ordinary(intentFile); assert.equal(digest(JSON.parse(readFileSync(intentFile, "utf8"))), digest(intent)); } else writeRecord(intentFile, intent);
  let staged: StagedStudioMediaImport | null = null;
  try {
    if (existsSync(nativeFile)) assert.equal(sha(fileBytes(nativeFile)), output.sha256); else durable(nativeFile, output.bytes);
    const nativeBytes = Buffer.from(fileBytes(nativeFile)); assert.equal(nativeBytes.length, output.bytes.length); assert.equal(sha(nativeBytes), output.sha256);
    const nativeProbe = await probe(config, folder, nativeFile, 24, 81);
    assert.equal(typeof nativeProbe.format.tags?.prompt, "string"); assert.equal(digest(JSON.parse(nativeProbe.format.tags!.prompt!)), output.graphDigest);
    const nativeDecodeDigest = await decode(config, folder, nativeFile, 81);
    if (!existsSync(editorialFile)) {
      const conversionIntent = path.join(folder, "conversion-intent.json");
      if (existsSync(conversionIntent)) videoGenerationFailure("VIDEO_MEDIA_REVIEW_REQUIRED", "An interrupted conversion is retained; no automatic conversion retry was made.");
      writeRecord(conversionIntent, { promptId: id, nativeSha256: output.sha256, filter: VIDEO_CONVERSION_FILTER });
      await run(config, folder, "ffmpeg", ["-hide_banner", "-v", "error", "-xerror", "-nostdin", "-n", "-threads", "1", "-protocol_whitelist", "file,pipe", "-i", nativeFile, "-map", "0:v:0", "-map_metadata", "-1", "-map_chapters", "-1", "-an", "-sn", "-dn", "-vf", VIDEO_CONVERSION_FILTER, "-c:v", "libx264", "-threads", "2", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-fps_mode", "cfr", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv", "-movflags", "+faststart+write_colr", "-fs", String(VIDEO_MAXIMUM_BYTES), editorialFile]);
    }
    const editorialBytes = fileBytes(editorialFile), editorialHash = sha(editorialBytes), editorialProbe = await probe(config, folder, editorialFile, 25, 84), editorialDecodeDigest = await decode(config, folder, editorialFile, 84);
    assert.equal(editorialProbe.format.tags?.prompt, undefined);
    const editorial = await qualifyStudioMediaImportFile({ sourcePath: editorialFile, mediaType: "VIDEO", expectedBytes: editorialBytes.length, expectedHash: editorialHash }); staged = editorial;
    assert.equal(editorial.technical.sourceUnits, 84); assert.deepEqual(editorial.technical.duration, { numerator: 84, denominator: 25 });
    assert.equal(sha(fileBytes(nativeFile)), output.sha256); sameConfiguration(config);
    const proof = { ...intent, nativeProbe, editorialProbe, nativeDecodeDigest, editorialDecodeDigest, editorialHash, technical: editorial.technical, nativeSeconds: 3.375, editorialSeconds: 3.36, durationDifferenceSeconds: -0.015, matrixEvidence: "Installed PyAV 14.2 RGB-primary probe establishes BT.601 limited default conversion; native VUI is unspecified.", primariesTransfer: "SDR BT.709 assumption, not a measured native property", creativeQuality: "NOT_REVIEWED" };
    const proofDigest = digest(proof), proofFile = path.join(folder, "proof.json");
    if (existsSync(proofFile)) { ordinary(proofFile); assert.equal(digest(JSON.parse(readFileSync(proofFile, "utf8"))), proofDigest); } else writeRecord(proofFile, proof);
    const technical: VideoNativeTechnical = { width: 512, height: 512, frames: 81, fps: 24, duration: { numerator: 81, denominator: 24 }, audio: false };
    const native = Object.freeze({ byteLength: nativeBytes.length, contentHash: output.sha256, technical: Object.freeze(technical), read(offset: number, length: number) { assert.ok(Number.isSafeInteger(offset) && Number.isSafeInteger(length) && offset >= 0 && length > 0 && offset + length <= nativeBytes.length); return Buffer.from(nativeBytes.subarray(offset, offset + length)); } });
    const conversion: VideoEditorialConversion = { format: "studio-video-editorial-conversion-v1", nativeSha256: output.sha256, editorialSha256: editorialHash, nativeFrames: 81, nativeFps: 24, editorialFrames: 84, editorialFps: 25, width: 512, height: 512, audio: false, sourceMatrix: "bt601-limited", outputMatrix: "bt709-limited", primariesTransfer: "SDR-BT709-assumption", method: "frame-resample-no-speed-relabel", proofDigest };
    const result = Object.freeze({ promptId: id, proposalDigest: output.proposalDigest, workflowDigest: VIDEO_WORKFLOW_DIGEST, native, editorial, conversion: Object.freeze(conversion) }); qualified.add(result); return result;
  } catch (error) {
    try { staged?.close(); } catch { /* Preserve the original qualification failure and all retained files. */ }
    if (!existsSync(failure)) writeFileSync(failure, JSON.stringify({ error: error instanceof Error ? error.message : "Media qualification failed", automaticRetry: false }), { flag: "wx" });
    throw error;
  }
}
