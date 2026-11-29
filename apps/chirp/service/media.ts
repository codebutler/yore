// apps/chirp/service/media.ts
// Media preparation for Chirp posts. Images are downscaled + recompressed to a
// bounded JPEG; video and audio are passed through verbatim (browsers can't
// transcode in-page) but bounded by MAX_MEDIA_BYTES. Either way the result is
// content-hashed — the hash is the media's identity (the `media.hash` ref on a
// post event); bytes are stored/served separately and fetched on demand.
//
// `hashBlob` and `mediaKind` are pure leaves (crypto.subtle + Blob only) →
// bun-testable, as is `prepareMedia`'s video/audio pass-through branch.
// `prepareImage` decodes and re-encodes through sdk/system/images.ts's `scaleImage`
// (createImageBitmap + OffscreenCanvas), so the image branch runs in the
// browser and is exercised there, not in bun.

import { bytesToHex } from "../../../sdk/std/hex.ts";
import { scaleImage } from "../../../sdk/system/images.ts";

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
    super(`media is ${String(bytes)} bytes, over the ${String(max)}-byte limit`);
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
export async function prepareImage(fileOrBlob: Blob, maxDim = 1600) {
  const mime = "image/jpeg";
  const {
    blob,
    width: w,
    height: h,
  } = await scaleImage(fileOrBlob, {
    maxDim,
    type: mime,
    quality: 0.85,
  });
  const hash = await hashBlob(blob);
  return { blob, mime, w, h, hash };
}
