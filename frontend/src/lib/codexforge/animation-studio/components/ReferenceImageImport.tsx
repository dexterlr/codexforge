"use client";

import { useEffect, useRef, useState } from "react";
import { validateStudioChatImageReference, type StudioChatImageReference } from "../studio-chat-contract";
import { referenceAssetId, validReferenceLabel } from "../reference-image-contract";

const endpoint = "/api/codexforge/animation-studio/reference-image";
const MAX_BYTES = 4 * 1024 * 1024;
type Candidate = { file: File; sha256: string; width: number; height: number; url: string };
type Props = {
  id: string; projectId: string; disabled: boolean; canCheck: boolean; request: typeof fetch;
  onBusy: (busy: boolean) => void;
  onRead: (image: StudioChatImageReference | null) => Promise<boolean>;
};

// Check before asking the browser to decode a preview. The server independently
// fully decodes the ORIGINAL bytes and makes the authoritative fitted picture.
async function inspect(file: File) {
  if (!file.size || file.size > MAX_BYTES || (file.type && file.type !== "image/png")) throw Error("Choose a single PNG up to 4 MiB.");
  const bytes = new Uint8Array(await file.arrayBuffer()), dv = new DataView(bytes.buffer);
  if (bytes.length < 45 || dv.getUint32(0) !== 0x89504e47 || dv.getUint32(4) !== 0x0d0a1a0a || dv.getUint32(8) !== 13 || dv.getUint32(12) !== 0x49484452) throw Error("This file is not a supported PNG.");
  const width = dv.getUint32(16), height = dv.getUint32(20);
  if (!width || !height || width > 4096 || height > 4096 || width * height > 8388608) throw Error("Use a PNG within 4096 pixels per side and 8 megapixels total.");
  let end = false, seenData = false;
  for (let at = 8; at < bytes.length;) {
    if (bytes.length - at < 12) break;
    const length = dv.getUint32(at), kind = dv.getUint32(at + 4);
    if (length > bytes.length - at - 12) break;
    if ([0x6163544c, 0x6663544c, 0x66644154].includes(kind)) throw Error("Choose a still PNG, not an animation.");
    if (kind === 0x65584966) throw Error("Export a plain PNG without EXIF orientation metadata so the preview and the saved frame match.");
    at += 12 + length;
    if (kind === 0x49444154) seenData = true;
    if (kind === 0x49454e44) { end = length === 0 && at === bytes.length; break; }
  }
  if (!end || !seenData) throw Error("The PNG is incomplete or has unexpected data.");
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return { sha256: Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join(""), width, height };
}

async function readReceipt(response: Response, selected: Candidate): Promise<StudioChatImageReference> {
  if (response.redirected || !response.headers.get("content-type")?.toLowerCase().startsWith("application/json") || !response.body) throw Error("Receipt unavailable.");
  const reader = response.body.getReader(), decoder = new TextDecoder("utf-8", { fatal: true });
  let body = "", size = 0;
  try {
    for (;;) {
      const part = await reader.read(); if (part.done) break;
      size += part.value.byteLength;
      if (size > 8192) { void reader.cancel(); throw Error("Receipt too large."); }
      body += decoder.decode(part.value, { stream: true });
    }
    body += decoder.decode();
  } finally { reader.releaseLock(); }
  const data = JSON.parse(body);
  if (data?.ok !== true || data.original?.sha256 !== selected.sha256 || data.original.width !== selected.width || data.original.height !== selected.height ||
      data.image?.assetId !== referenceAssetId(selected.sha256) || data.image.width !== 512 || data.image.height !== 512 || typeof data.replayed !== "boolean") throw Error("Receipt does not match this picture.");
  return validateStudioChatImageReference({ assetId: data.image.assetId, version: data.image.version, contentHash: data.image.contentHash });
}

function validLabel(label: string) {
  return validReferenceLabel(label.trim());
}

export function ReferenceImageImport({ id, projectId, disabled, canCheck, request, onBusy, onRead }: Props) {
  const [chosen, setChosen] = useState<Candidate | null>(null), [previewed, setPreviewed] = useState(false);
  const [label, setLabel] = useState(""), [status, setStatus] = useState(""), [error, setError] = useState("");
  const [pending, setPending] = useState(false), [uncertain, setUncertain] = useState(false);
  const seq = useRef(0), currentUrl = useRef(""), active = useRef(false), controller = useRef<AbortController | null>(null);
  const receipt = useRef<StudioChatImageReference | null>(null), picker = useRef<HTMLInputElement | null>(null);
  const live = useRef(true);
  useEffect(() => {
    const selectionSequence = seq;
    live.current = true;
    return () => { live.current = false; selectionSequence.current++; controller.current?.abort(); if (currentUrl.current) URL.revokeObjectURL(currentUrl.current); onBusy(false); };
  }, [onBusy]);
  function clearPreview() {
    if (currentUrl.current) URL.revokeObjectURL(currentUrl.current);
    currentUrl.current = ""; setChosen(null); setPreviewed(false);
  }
  async function choose(file?: File) {
    if (disabled || active.current || uncertain) return;
    const token = ++seq.current;
    clearPreview(); setError(""); setStatus(""); setLabel(""); receipt.current = null;
    if (!file) return;
    try {
      const details = await inspect(file);
      if (!live.current || token !== seq.current) return;
      const url = URL.createObjectURL(file); currentUrl.current = url;
      setLabel(file.name.replace(/\.png$/iu, "").replace(/[^\p{L}\p{N} _-]/gu, " ").trim().slice(0, 80) || "Reference picture");
      setChosen({ file, ...details, url });
    } catch (cause) { if (live.current && token === seq.current) setError(cause instanceof Error ? cause.message : "Could not preview that PNG."); }
  }
  function finish() {
    clearPreview(); if (picker.current) picker.current.value = ""; receipt.current = null;
    setUncertain(false); setError(""); setStatus("Reference saved and selected. The original is kept. No AI job has started.");
  }
  async function save() {
    if (disabled || !chosen || !previewed || !validLabel(label) || uncertain || active.current) return;
    active.current = true; setPending(true); onBusy(true); setError(""); setStatus("Saving this reference to the project…");
    const abort = new AbortController(); controller.current = abort;
    const timer = window.setTimeout(() => abort.abort(), 30000);
    try {
      const response = await request(endpoint + "?" + new URLSearchParams({ projectId, label: label.trim() }), {
        method: "POST", body: chosen.file, headers: { "Content-Type": "image/png", "X-CodexForge-Animation-Studio": "local-operator-v1" },
        credentials: "same-origin", redirect: "error", cache: "no-store", signal: abort.signal,
      });
      if (!live.current) return;
      if (!response.ok && [400, 403, 404, 409, 411, 413, 415, 422].includes(response.status)) {
        setStatus(""); setError(response.status === 409 ? "The project is busy or its reference list is full. Check the saved images before importing again." :
          response.status === 403 || response.status === 404 ? "Import is unavailable in this project or Studio version." : response.status === 415 ? "Use a still PNG without embedded profiles or extra metadata. Re-export a plain RGB PNG if necessary." : "Studio rejected this file or label. Use a plain name and a single supported PNG."); return;
      }
      if (!response.ok) throw Error("No confirmed receipt.");
      const image = await readReceipt(response, chosen); if (!live.current) return;
      receipt.current = image;
      if (!await onRead(image)) throw Error("Import not confirmed in this selection.");
      if (live.current) finish();
    } catch {
      if (live.current) { setStatus(""); setUncertain(true); setError("The save or selection could not be confirmed. Check saved images before doing anything else. Nothing was retried."); }
    } finally {
      window.clearTimeout(timer); active.current = false; controller.current = null;
      if (live.current) { setPending(false); onBusy(false); }
    }
  }
  async function checkSaved() {
    if (active.current || !uncertain || !canCheck) return;
    active.current = true; setPending(true); onBusy(true);
    try {
      const confirmed = await onRead(receipt.current);
      if (!live.current) return;
      if (confirmed && receipt.current) finish();
      else if (confirmed) {
        setUncertain(false); clearPreview(); if (picker.current) picker.current.value = ""; setError("");
        setStatus("Saved images refreshed. No receipt was available to match this file automatically. Inspect the list and select the right image yourself.");
      } else setError("Could not confirm the reference in this project. No second import was sent.");
    } finally { active.current = false; if (live.current) { setPending(false); onBusy(false); } }
  }
  return <fieldset disabled={pending} aria-busy={pending}>
    <legend>Import a reference image</legend>
    <p id={id + "-help"}>Choose a PNG from your computer. Studio keeps the original and makes a square copy for AI, with black padding instead of cropping. Importing uses no AI allowance.</p>
    <label htmlFor={id + "-file"}>Reference PNG (up to 4 MiB)</label>
    <input id={id + "-file"} ref={picker} type="file" accept="image/png,.png" disabled={disabled || uncertain} aria-describedby={id + "-help"} onChange={e => { void choose(e.target.files?.[0]); }}/>
    {chosen && <figure style={{ margin: "0.5rem 0", maxWidth: "100%" }}>
      {/* Local blob preview; never put a user's file into the Next image optimizer. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img key={chosen.url} src={chosen.url} alt="Preview of the complete picture fitted into a square with black padding" style={{ display: "block", width: "min(12rem, 100%)", aspectRatio: "1", objectFit: "contain", height: "auto", background: "#000" }}
        onLoad={e => { if (chosen.url === currentUrl.current) { const good = e.currentTarget.naturalWidth === chosen.width && e.currentTarget.naturalHeight === chosen.height; setPreviewed(good); if (!good) setError("The picture preview does not match its declared dimensions."); } }}
        onError={() => { if (chosen.url === currentUrl.current) { setPreviewed(false); setError("This PNG could not be previewed. Choose another file."); } }}/>
      <figcaption>Original: {chosen.width} × {chosen.height}. AI copy: 512 × 512. Full frame, no crop.</figcaption>
    </figure>}
    {chosen && <><label htmlFor={id + "-label"}>Name in this project</label><input id={id + "-label"} value={label} maxLength={80} disabled={disabled || uncertain} aria-invalid={!validLabel(label)} aria-describedby={!validLabel(label) ? id + "-label-help" : undefined} onChange={e => setLabel(e.target.value)}/>
      {!validLabel(label) && <p id={id + "-label-help"}>Give this picture a plain name, without a file path.</p>}
      <button type="button" disabled={disabled || uncertain || !previewed || !validLabel(label)} onClick={() => void save()}>Import and select reference</button></>}
    {uncertain && <button type="button" disabled={!canCheck} onClick={() => void checkSaved()}>Check saved images</button>}
    {status && <p role="status">{status}</p>}{error && <p role="alert">{error}</p>}
  </fieldset>;
}
