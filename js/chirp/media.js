// js/chirp/media.js
// Image preparation for Chirp posts: downscale + recompress to a bounded
// JPEG, and content-hash the result. The hash is the media's identity (the
// `media.hash` ref on a post event); bytes are stored/served separately.
//
// `hashBlob` is a pure leaf (crypto.subtle + Blob only) → bun-testable.
// `prepareImage` needs createImageBitmap + canvas, so it runs in the browser
// and is exercised via Playwright, not bun.

import { bytesToHex } from "../identity.js";

export async function hashBlob(blob) {
  const buf = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return bytesToHex(new Uint8Array(digest));
}

// Downscale so the longest edge is <= maxDim, re-encode as JPEG q0.85,
// and hash the encoded bytes. Returns the ref fields + the blob to store.
export async function prepareImage(fileOrBlob, maxDim = 1600) {
  const bitmap = await createImageBitmap(fileOrBlob);
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  const mime = "image/jpeg";
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, mime, 0.85));
  if (!blob) throw new Error("image encode failed");
  const hash = await hashBlob(blob);
  return { blob, mime, w, h, hash };
}
