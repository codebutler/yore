import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { atIndex, must } from "../must.ts";
import {
  ByteReader,
  ByteWriter,
  CHAIN_ID_STRIDE,
  chainId,
  hilbertIndex,
  inflateRaw,
  mortonKey,
  readStreetHeader,
  splitChainId,
  writeStreetHeader,
} from "./codec.ts";

describe("varints", () => {
  test("round-trip 0, 1, 127, 128, 2^31, 2^53 − 1 and negatives", () => {
    const us = [0, 1, 127, 128, 2 ** 31, 2 ** 53 - 1];
    const ss = [0, 1, -1, 63, -64, 2 ** 31, -(2 ** 31), 2 ** 52 - 1, -(2 ** 52 - 1)];
    const w = new ByteWriter();
    for (const n of us) w.uvarint(n);
    for (const n of ss) w.svarint(n);
    w.u8(200).bytes(new Uint8Array([1, 2, 3]));
    const r = new ByteReader(w.finish(), "t");
    for (const n of us) expect(r.uvarint()).toBe(n);
    for (const n of ss) expect(r.svarint()).toBe(n);
    expect(r.u8()).toBe(200);
    expect([...r.bytes(3)]).toEqual([1, 2, 3]);
    expect(r.done).toBe(true);
  });

  test("a short buffer throws <what>: truncated", () => {
    expect(() => new ByteReader(new Uint8Array([0x80]), "streets.bin").uvarint()).toThrow(
      "streets.bin: truncated",
    );
    expect(() => new ByteReader(new Uint8Array(2), "x").bytes(3)).toThrow("x: truncated");
    expect(() => new ByteReader(new Uint8Array(0), "x").u8()).toThrow("x: truncated");
  });
});

describe("hardening", () => {
  test("writers and readers refuse out-of-range values", () => {
    expect(() => new ByteWriter().u8(300)).toThrow("u8");
    expect(() => new ByteWriter().u8(-1)).toThrow("u8");
    expect(() => new ByteWriter().u8(1.5)).toThrow("u8");
    expect(() => new ByteWriter().uvarint(2 ** 53)).toThrow();
    expect(() => new ByteWriter().uvarint(-1)).toThrow();
    expect(() => new ByteWriter().svarint(2 ** 52)).toThrow();
    expect(() => new ByteWriter().svarint(-(2 ** 52))).toThrow();
    expect(() => writeStreetHeader("ATS1", 256)).toThrow("codec");
    const nine = new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f]);
    expect(() => new ByteReader(nine, "f").uvarint()).toThrow("f: varint exceeds");
    const r = new ByteReader(new Uint8Array(4), "f");
    expect(() => r.bytes(-1)).toThrow("f: bad byte count");
    expect(() => r.bytes(1.5)).toThrow("f: bad byte count");
    expect(() => chainId(-1, 0)).toThrow();
    expect(() => chainId(1.5, 0)).toThrow();
  });
});

describe("header", () => {
  test("is exactly these 12 bytes", () => {
    expect([...writeStreetHeader("ATS1")]).toEqual([
      0x41, 0x54, 0x53, 0x31, 3, 0, 0, 0, 0, 0, 0, 0,
    ]);
  });
  test("refuses nonzero reserved bytes", () => {
    const h = writeStreetHeader("ATS1");
    h[10] = 1;
    expect(() => readStreetHeader(h, "ATS1", "f")).toThrow("f: reserved header bytes are not zero");
  });
  test("round-trips and is 12 bytes", () => {
    const h = writeStreetHeader("ATS1");
    expect(h.length).toBe(12);
    expect(readStreetHeader(h, "ATS1", "streets.bin")).toEqual({ codec: 0 });
  });

  test("refuses ATL1 given for ATS1, version 2, and codec 7", () => {
    expect(() => readStreetHeader(writeStreetHeader("ATL1"), "ATS1", "streets.bin")).toThrow(
      "streets.bin: magic ATL1 is not ATS1",
    );
    const v2 = writeStreetHeader("ATS1");
    new DataView(v2.buffer).setUint32(4, 2, true);
    expect(() => readStreetHeader(v2, "ATS1", "streets.bin")).toThrow(
      "streets.bin: version 2 is not 3",
    );
    expect(() => readStreetHeader(writeStreetHeader("ATS1", 7), "ATS1", "streets.bin")).toThrow(
      "streets.bin: codec 7 is not supported",
    );
    expect(() => readStreetHeader(new Uint8Array(5), "ATS1", "streets.bin")).toThrow(
      "streets.bin: truncated",
    );
  });
});

describe("inflateRaw", () => {
  test("undoes node:zlib deflateRawSync, from bytes and from a Blob", async () => {
    const src = new Uint8Array(5000).map((_, i) => (i * 7) % 251);
    const z = deflateRawSync(src, { level: 9 });
    expect(await inflateRaw(new Uint8Array(z))).toEqual(src);
    expect(await inflateRaw(new Blob([new Uint8Array(z)]))).toEqual(src);
  });
});

describe("hilbertIndex", () => {
  function bijective(x0: number, y0: number): void {
    const seen = new Set<number>();
    for (let dx = 0; dx < 64; dx++)
      for (let dy = 0; dy < 64; dy++) seen.add(hilbertIndex(x0 + dx, y0 + dy));
    expect(seen.size).toBe(4096);
  }
  test("is a bijection on a 64×64 window in the Aleutians and in Wyoming", () => {
    bijective(-3600, 1000);
    bijective(1400, 1000);
  });
  test("adjacent indices are adjacent tiles (it is a curve)", () => {
    const at = new Map<number, [number, number]>();
    for (let x = -3; x < 5; x++) for (let y = -3; y < 5; y++) at.set(hilbertIndex(x, y), [x, y]);
    const keys = [...at.keys()].sort((a, b) => a - b);
    for (let i = 1; i < keys.length; i++) {
      const hi = atIndex(keys, i);
      const lo = atIndex(keys, i - 1);
      if (hi - lo !== 1) continue;
      const a = must(at.get(lo), "tile");
      const b = must(at.get(hi), "tile");
      expect(Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1])).toBe(1);
    }
  });
  test("throws outside the grid", () => {
    expect(() => hilbertIndex(-4097, 0)).toThrow();
    expect(() => hilbertIndex(0, 4096)).toThrow();
    expect(hilbertIndex(-4096, 0)).toBeGreaterThanOrEqual(0);
  });
});

test("mortonKey orders (0,0) < (1,0) < (0,1) < (1,1)", () => {
  expect(mortonKey(0, 0)).toBeLessThan(mortonKey(1, 0));
  expect(mortonKey(1, 0)).toBeLessThan(mortonKey(0, 1));
  expect(mortonKey(0, 1)).toBeLessThan(mortonKey(1, 1));
  expect(mortonKey(4095, 4095)).toBe(2 ** 24 - 1);
  expect(() => mortonKey(4096, 0)).toThrow();
});

test("chainId(321_999, 65_535) splits back", () => {
  const id = chainId(321_999, 65_535);
  expect(id).toBe(321_999 * CHAIN_ID_STRIDE + 65_535);
  expect(splitChainId(id)).toEqual([321_999, 65_535]);
  expect(() => chainId(0, 65_536)).toThrow();
});
