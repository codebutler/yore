import { describe, expect, test } from "bun:test";
import { chainCm, TILE_DEG } from "./format.ts";
import { cellMicro, cosPoly, quantCell, streetCm, streetMeters } from "./street-length.ts";

describe("cosPoly", () => {
  test("is within 1e-10 of Math.cos on 0..1.6, 1e-11 up to 72°N", () => {
    for (let x = 0; x <= 1.6; x += 0.001) {
      expect(Math.abs(cosPoly(x) - Math.cos(x))).toBeLessThan(1e-10);
      if (x <= 1.26) expect(Math.abs(cosPoly(x) - Math.cos(x))).toBeLessThan(1e-11);
    }
  });
});

describe("golden values", () => {
  // Pinned exact doubles: a change of formula, or a Math.cos swap, fails here,
  // and a second engine can be checked against them.
  test("cosPoly and streetMeters are bit-stable", () => {
    expect(cosPoly(0.7)).toBe(0.7648421872844883);
    const pts: [number, number][] = [
      [-71_000_000, 42_000_000],
      [-70_999_000, 42_000_500],
      [-70_998_200, 42_001_100],
    ];
    expect(streetMeters(pts)).toBe(193.51763782281978);
    expect(streetCm(pts)).toBe(19352);
  });
});

describe("streetCm", () => {
  function within(pts: [number, number][]): void {
    const a = streetCm(pts);
    const b = chainCm(pts);
    expect(Math.abs(a - b) / b).toBeLessThan(1e-4);
  }
  test("matches chainCm within 0.01% on east–west, north–south and a curve at 61°N", () => {
    const lat = 40_000_000;
    within([
      [-100_000_000, lat],
      [-100_000_000 + Math.round((1000 / (111_195 * Math.cos((40 * Math.PI) / 180))) * 1e6), lat],
    ]);
    within([
      [-100_000_000, lat],
      [-100_000_000, lat + 8_993],
    ]);
    const curve: [number, number][] = [];
    for (let i = 0; i < 30; i++)
      curve.push([
        10_000_000 + i * 300 + Math.round(80 * Math.sin(i / 3)),
        61_000_000 + i * 200 + Math.round(60 * Math.cos(i / 2)),
      ]);
    within(curve);
  });
  test("is repeatable and independent of the input copy", () => {
    const pts: [number, number][] = [
      [-71_000_000, 42_000_000],
      [-70_999_000, 42_000_500],
      [-70_998_200, 42_001_100],
    ];
    const first = streetCm(pts);
    const copy = pts.map((p) => [...p] as [number, number]);
    for (let i = 0; i < 1000; i++) expect(streetCm(pts)).toBe(first);
    expect(streetCm(copy)).toBe(first);
    expect(streetCm([[1, 2]])).toBe(0);
  });
});

describe("quantCell", () => {
  test("nests: a point and its cell centre share a tile and a bucket", () => {
    const tile = (m: number) => Math.floor(m / (TILE_DEG * 1e6));
    const bucket = (m: number) => Math.floor(m / 500_000);
    const ranges: [number, number][] = [
      [-179_999_990, -179_999_950],
      [41_549_990, 41_550_010],
    ];
    for (const [lo, hi] of ranges)
      for (let m = lo; m <= hi; m++) {
        const c = cellMicro(quantCell(m));
        expect(Math.abs(c - m)).toBeLessThanOrEqual(10);
        expect(tile(c)).toBe(tile(m));
        expect(bucket(c)).toBe(bucket(m));
      }
  });
});
