import { required as requiredWord } from "../../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { CDC_AVG, CDC_MAX, CDC_MIN, fastcdc } from "./fastcdc.ts";

// Deterministic pseudo-random bytes (xorshift32) — "binary" content.
function noise(n: number, seed = 1): Uint8Array {
  const out = new Uint8Array(n);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out[i] = x & 0xff;
  }
  return out;
}

// Prose-like text: repetitive vocabulary, like a document or source file.
function prose(n: number): Uint8Array {
  const words = "the quick brown fox jumps over a lazy dog while wren scripts hum along".split(" ");
  let s = "";
  let x = 7;
  while (s.length < n) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    s +=
      requiredWord(words[x % words.length], "nonempty word fixture") + (x % 11 === 0 ? ".\n" : " ");
  }
  return new TextEncoder().encode(s.slice(0, n));
}

function chunksOf(src: Uint8Array): string[] {
  const out: string[] = [];
  let p = 0;
  for (const len of fastcdc(src)) {
    out.push(Buffer.from(src.subarray(p, p + len)).toString("base64"));
    p += len;
  }
  return out;
}

describe("fastcdc", () => {
  test("chunks cover the input exactly, within min/max", () => {
    for (const src of [noise(1_000_000), prose(1_000_000)]) {
      const lens = fastcdc(src);
      expect(lens.reduce((a, b) => a + b, 0)).toBe(src.length);
      for (const l of lens.slice(0, -1)) {
        expect(l).toBeGreaterThanOrEqual(CDC_MIN);
        expect(l).toBeLessThanOrEqual(CDC_MAX);
      }
    }
  });

  test("average chunk size lands near the target (normalized chunking)", () => {
    for (const src of [noise(4_000_000), prose(4_000_000)]) {
      const lens = fastcdc(src);
      const mean = src.length / lens.length;
      expect(mean).toBeGreaterThan(CDC_AVG * 0.6);
      expect(mean).toBeLessThan(CDC_AVG * 1.6);
    }
  });

  test("small and empty inputs", () => {
    expect(fastcdc(new Uint8Array(0))).toEqual([]);
    expect(fastcdc(noise(100))).toEqual([100]);
    expect(fastcdc(noise(CDC_MIN))).toEqual([CDC_MIN]);
  });

  test("deterministic", () => {
    const src = noise(500_000, 42);
    expect(fastcdc(src)).toEqual(fastcdc(src.slice()));
  });

  test("boundary stability: a byte inserted near the start changes only the first chunk(s)", () => {
    for (const src of [noise(2_000_000, 3), prose(2_000_000)]) {
      const edited = new Uint8Array(src.length + 1);
      edited.set(src.subarray(0, 100));
      edited[100] = 0x5a;
      edited.set(src.subarray(100), 101);
      const a = chunksOf(src);
      const b = chunksOf(edited);
      const shared = b.filter((c) => a.includes(c)).length;
      // At most the first two chunks differ; everything after resyncs.
      expect(b.length - shared).toBeLessThanOrEqual(2);
      expect(a.length - shared).toBeLessThanOrEqual(2);
    }
  });

  test("an edit in the middle touches only the chunks around it", () => {
    const src = prose(3_000_000);
    const edited = src.slice();
    edited.set(new TextEncoder().encode("EDITED"), 1_500_000);
    const a = new Set(chunksOf(src));
    const b = chunksOf(edited);
    expect(b.filter((c) => !a.has(c)).length).toBeLessThanOrEqual(2);
  });
});
