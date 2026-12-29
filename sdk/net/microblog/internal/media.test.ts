import { test, expect } from "bun:test";
import { hashBlob, mediaKind, prepareMedia, MediaTooLargeError } from "./media.ts";

test("hashBlob is a stable sha-256 hex of the bytes", async () => {
  const a = new Blob([new Uint8Array([1, 2, 3, 4])]);
  const b = new Blob([new Uint8Array([1, 2, 3, 4])]);
  const c = new Blob([new Uint8Array([1, 2, 3, 5])]);
  const ha = await hashBlob(a);
  expect(ha).toMatch(/^[0-9a-f]{64}$/);
  expect(await hashBlob(b)).toBe(ha); // same bytes → same hash
  expect(await hashBlob(c)).not.toBe(ha); // different bytes → different hash
});

test("mediaKind maps a mime to its renderer", () => {
  expect(mediaKind("image/jpeg")).toBe("image");
  expect(mediaKind("image/png")).toBe("image");
  expect(mediaKind("video/mp4")).toBe("video");
  expect(mediaKind("audio/mpeg")).toBe("audio");
  expect(mediaKind("application/pdf")).toBe(null);
  expect(mediaKind("")).toBe(null);
  expect(mediaKind(undefined)).toBe(null);
});

test("prepareMedia passes video/audio through verbatim and content-hashes it", async () => {
  const bytes = new Uint8Array([9, 8, 7, 6, 5]);
  const clip = new Blob([bytes], { type: "audio/mpeg" });
  const prepared = await prepareMedia(clip);
  expect(prepared.mime).toBe("audio/mpeg");
  expect(prepared.blob).toBe(clip); // not re-encoded
  expect(prepared.hash).toBe(await hashBlob(clip)); // hash commits to the bytes
  expect(prepared.w).toBeUndefined(); // no dimensions for A/V
});

test("prepareMedia rejects an oversized A/V attachment", async () => {
  const big = new Blob([new Uint8Array(64)], { type: "video/mp4" });
  expect(prepareMedia(big, { maxBytes: 16 })).rejects.toBeInstanceOf(MediaTooLargeError);
  await Promise.resolve();
});

test("prepareMedia rejects an unsupported type", async () => {
  const doc = new Blob([new Uint8Array([1])], { type: "application/pdf" });
  expect(prepareMedia(doc)).rejects.toThrow(/not a picture, a video or a sound/);
  await Promise.resolve();
});
