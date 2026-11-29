// image-store.test.ts — the pure part-scheme helpers. The part-URL
// derivation MUST match both live consumers of the copy.sh scheme
// (libv86's AsyncXHRPartfileBuffer and qemu-worker.js's createLazyPartsFile);
// the fixtures below are real catalog URLs.

import { describe, expect, test } from "bun:test";
import {
  expectedPartBytes,
  fnv1a,
  imageName,
  imageStoreId,
  isStreamedPartsMedia,
  partCount,
  parseImageManifest,
  partUrlFor,
  pinHttps,
  v86StreamedAssets,
} from "./image-store.ts";

const MB = 1024 * 1024;

describe("partUrlFor", () => {
  test("basename-with-extension form (the common catalog shape)", () => {
    // libv86: basename = url minus /\.[^.]+$/ match, "-" appended.
    expect(partUrlFor("https://i.copy.sh/windows2k-v2.img", 262144, 0)).toBe(
      "https://i.copy.sh/windows2k-v2-0-262144.img",
    );
    expect(partUrlFor("https://i.copy.sh/windows2k-v2.img", 262144, 3)).toBe(
      "https://i.copy.sh/windows2k-v2-786432-1048576.img",
    );
  });
  test("directory (trailing-slash) form keeps the slash, no dash", () => {
    expect(partUrlFor("https://host/image/", 1048576, 1)).toBe(
      "https://host/image/1048576-2097152",
    );
  });
  test("extensionless URL gets a plain dash suffix", () => {
    expect(partUrlFor("https://host/disk", 524288, 0)).toBe("https://host/disk-0-524288");
  });
});

describe("part math", () => {
  test("partCount rounds up", () => {
    expect(partCount(10 * MB, MB)).toBe(10);
    expect(partCount(10 * MB + 1, MB)).toBe(11);
  });
  test("expectedPartBytes truncates the final part", () => {
    expect(expectedPartBytes(2 * MB + 100, MB, 0)).toBe(MB);
    expect(expectedPartBytes(2 * MB + 100, MB, 2)).toBe(100);
  });
});

describe("ids & names", () => {
  test("imageStoreId is stable, filesystem-safe, and host-discriminated", () => {
    const a = imageStoreId("https://i.copy.sh/windows2k-v2.img");
    expect(a).toBe(`windows2k-v2.img-${fnv1a("https://i.copy.sh/windows2k-v2.img")}`);
    expect(a).toMatch(/^[A-Za-z0-9._-]+$/);
    // Same basename on a different host must not collide.
    expect(imageStoreId("https://other.example/windows2k-v2.img")).not.toBe(a);
  });
  test("imageName strips path and query", () => {
    expect(imageName("https://i.copy.sh/freedos722.img?x=1")).toBe("freedos722.img");
  });
  test("pinHttps pins protocol-relative URLs", () => {
    expect(pinHttps("//i.copy.sh/x.img")).toBe("https://i.copy.sh/x.img");
    expect(pinHttps("https://i.copy.sh/x.img")).toBe("https://i.copy.sh/x.img");
  });
});

describe("v86 config scanning", () => {
  const streamed = {
    url: "//i.copy.sh/w2k.img",
    size: 2 * MB,
    async: true,
    use_parts: true,
    fixed_chunk_size: 262144,
  };
  test("isStreamedPartsMedia accepts the copy.sh parts shape only", () => {
    expect(isStreamedPartsMedia(streamed)).toBe(true);
    expect(isStreamedPartsMedia({ ...streamed, async: false })).toBe(false);
    expect(isStreamedPartsMedia({ ...streamed, use_parts: false })).toBe(false);
    expect(isStreamedPartsMedia({ url: "https://x/y.img", size: MB, async: false })).toBe(false);
    // zstd-compressed parts only decompress inside the engine's streaming
    // path — a raw Blob of them would be garbage, so they stay streamed.
    expect(isStreamedPartsMedia({ ...streamed, url: "//x/y.img.zst" })).toBe(false);
    expect(isStreamedPartsMedia(undefined)).toBe(false);
  });
  test("v86StreamedAssets finds each streamed medium and pins https", () => {
    const found = v86StreamedAssets({
      hda: streamed,
      cdrom: { url: "https://x/small.iso", size: MB, async: false },
      memory_size: 32 * MB,
    });
    expect(found).toHaveLength(1);
    expect(found[0].kind).toBe("hda");
    expect(found[0].asset).toEqual({
      url: "https://i.copy.sh/w2k.img",
      size: 2 * MB,
      chunkSize: 262144,
      name: "w2k.img",
    });
  });
});

describe("persisted image manifest admission", () => {
  test("preserves native numeric metadata and legacy missing-name fallback", () => {
    const value = {
      url: "https://example.test/disk.img",
      size: 512,
      chunkSize: 128,
      name: "Original name",
    };
    expect(parseImageManifest(value)).toEqual(value);
    expect(parseImageManifest({ ...value, name: null })?.name).toBe("disk.img");
    expect(parseImageManifest({ ...value, name: "" })?.name).toBe("");
  });
  test("rejects malformed size fields before disk arithmetic", () => {
    const value = { url: "https://example.test/disk.img", size: 512, chunkSize: 128 };
    for (const invalid of [
      null,
      {},
      { ...value, size: "512" },
      { ...value, chunkSize: "128" },
      { ...value, size: 0 },
      { ...value, chunkSize: -1 },
    ]) {
      expect(parseImageManifest(invalid)).toBeNull();
    }
  });
});
