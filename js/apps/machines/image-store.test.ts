// image-store.test.ts — the pure part-scheme / segment-plan helpers. The
// part-URL derivation MUST match both live consumers of the copy.sh scheme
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
  partUrlFor,
  pinHttps,
  planSegments,
  segmentSizeFor,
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

describe("part & segment math", () => {
  test("partCount rounds up", () => {
    expect(partCount(10 * MB, MB)).toBe(10);
    expect(partCount(10 * MB + 1, MB)).toBe(11);
  });
  test("expectedPartBytes truncates the final part", () => {
    expect(expectedPartBytes(2 * MB + 100, MB, 0)).toBe(MB);
    expect(expectedPartBytes(2 * MB + 100, MB, 2)).toBe(100);
  });
  test("segmentSizeFor is a whole number of parts", () => {
    for (const chunk of [262144, 524288, 1048576]) {
      expect(segmentSizeFor(chunk) % chunk).toBe(0);
      expect(segmentSizeFor(chunk)).toBe(64 * MB); // powers of two divide 64 MiB exactly
    }
  });
  test("planSegments covers the image exactly, part-aligned", () => {
    const size = 150 * MB + 12345; // deliberately not segment- or part-aligned
    const chunk = 262144;
    const plan = planSegments(size, chunk);
    expect(plan[0].start).toBe(0);
    expect(plan[plan.length - 1].end).toBe(size);
    for (let i = 1; i < plan.length; i++) {
      expect(plan[i].start).toBe(plan[i - 1].end);
      expect(plan[i].start % chunk).toBe(0);
      expect(plan[i].firstPart).toBe(plan[i - 1].lastPart);
    }
    const totalParts = plan.reduce((a, s) => a + (s.lastPart - s.firstPart), 0);
    expect(totalParts).toBe(partCount(size, chunk));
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
