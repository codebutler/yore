// js/chirp/media.js
// Media preparation for Chirp posts. Images are downscaled + recompressed to a
// bounded JPEG; video and audio are passed through verbatim (browsers can't
// transcode in-page) but bounded by MAX_MEDIA_BYTES. Either way the result is
// content-hashed — the hash is the media's identity (the `media.hash` ref on a
// post event); bytes are stored/served separately and fetched on demand.
//
// `hashBlob` and `mediaKind` are pure leaves (crypto.subtle + Blob only) →
// bun-testable, as is `prepareMedia`'s video/audio pass-through branch.
// `prepareImage` needs createImageBitmap + canvas, so the image branch runs in
// the browser and is exercised via Playwright, not bun.

import { bytesToHex } from "../identity.ts";

// Cap on a single attachment's transferred bytes. Images are downscaled well
// under this; video/audio are passed through, so this is the real ceiling on
// what Chirp will move over a WebRTC data channel (the whole blob is buffered
// in memory on both ends, so keep it modest).
export const MAX_MEDIA_BYTES = 8 * 1024 * 1024; // 8 MB

// Which renderer a mime maps to: "image" | "video" | "audio" | null
// (null = unsupported / unknown). Used both to pick the prepare path and the
// <img>/<video>/<audio> element when rendering a post.
export function mediaKind(mime: string) {
  if (typeof mime !== "string") return null;
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return null;
}

// Thrown by prepareMedia when a pass-through (video/audio) attachment exceeds
// the byte cap, so the composer can show a friendly "too large" message.
export class MediaTooLargeError extends Error {
  bytes: number;
  max: number;
  constructor(bytes: number, max: number) {
    super(`media is ${bytes} bytes, over the ${max}-byte limit`);
    this.name = "MediaTooLargeError";
    this.bytes = bytes;
    this.max = max;
  }
}

export async function hashBlob(blob: Blob) {
  const buf = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return bytesToHex(new Uint8Array(digest));
}

// Prepare any supported attachment for a post. Dispatches on the file's mime:
//   image → downscale + re-encode (prepareImage), returns { blob, mime, w, h, hash }
//   video/audio → pass through verbatim under the byte cap, returns { blob, mime, hash }
// Throws MediaTooLargeError for an oversized A/V file, or a plain Error for an
// unsupported type.
export async function prepareMedia(
  fileOrBlob: Blob,
  { maxDim = 1600, maxBytes = MAX_MEDIA_BYTES } = {},
) {
  const kind = mediaKind(fileOrBlob.type);
  if (kind === "image") return prepareImage(fileOrBlob, maxDim);
  if (kind === "video" || kind === "audio") {
    if (fileOrBlob.size > maxBytes) throw new MediaTooLargeError(fileOrBlob.size, maxBytes);
    const hash = await hashBlob(fileOrBlob);
    return { blob: fileOrBlob, mime: fileOrBlob.type, hash };
  }
  throw new Error(`unsupported media type: ${fileOrBlob.type || "unknown"}`);
}

// Downscale so the longest edge is <= maxDim, re-encode as JPEG q0.85,
// and hash the encoded bytes. Returns the ref fields + the blob to store.
export async function prepareImage(fileOrBlob: ImageBitmapSource, maxDim = 1600) {
  const bitmap = await createImageBitmap(fileOrBlob);
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2d canvas context unavailable");
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  const mime = "image/jpeg";
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, 0.85));
  if (!blob) throw new Error("image encode failed");
  const hash = await hashBlob(blob);
  return { blob, mime, w, h, hash };
}
