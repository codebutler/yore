import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { datumFor, nad27ToNad83 } from "./datum.ts";
import { ctRecords } from "./fixture.ts";
import { readRecords } from "./reader.ts";

function startNodes(vintage: 1992 | 2000): Map<number, [number, number]> {
  const out = new Map<number, [number, number]>();
  for (const r of readRecords(ctRecords(vintage, "1"), "1", vintage, `rt1-${String(vintage)}`)) {
    out.set(r.tlid, r.from);
  }
  return out;
}
const median = (xs: number[]) =>
  requiredFixtureValue(
    [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)],
    "expected [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]",
  );
const p90 = (xs: number[]) =>
  requiredFixtureValue(
    [...xs].map(Math.abs).sort((a, b) => a - b)[Math.floor(xs.length * 0.9)],
    "expected [...xs].map(Math.abs).sort((a, b) => a - b)[Math.floor(xs.length * 0.9",
  );

describe("datum", () => {
  test("datumFor", () => {
    expect(datumFor(1992)).toBe("NAD27");
    expect(datumFor(2000)).toBe("NAD83");
    expect(datumFor(2006)).toBe("NAD83");
    // Every TIGER/Line shapefile year is NAD83, rowed or not.
    for (let y = 2007; y <= 2025; y++) expect(datumFor(y as 2007)).toBe("NAD83");
  });

  test("CT 1992 nodes land on 2000's", () => {
    const a = startNodes(1992);
    const b = startNodes(2000);
    const raw: [number[], number[]] = [[], []];
    const shifted: [number[], number[]] = [[], []];
    for (const [tlid, p] of a) {
      const q = b.get(tlid);
      if (!q) continue;
      const s = nad27ToNad83(p[0], p[1]);
      raw[0].push(q[0] - p[0]);
      raw[1].push(q[1] - p[1]);
      shifted[0].push(q[0] - s[0]);
      shifted[1].push(q[1] - s[1]);
    }
    expect(shifted[0].length).toBe(12283);
    // Unshifted the editions disagree by about half a metre... (+466, +98).
    expect(Math.abs(median(raw[0]) - 466)).toBeLessThanOrEqual(30);
    expect(Math.abs(median(raw[1]) - 98)).toBeLessThanOrEqual(30);
    expect(Math.abs(median(shifted[0]))).toBeLessThanOrEqual(20);
    expect(Math.abs(median(shifted[1]))).toBeLessThanOrEqual(20);
    expect(p90(shifted[0])).toBeLessThanOrEqual(60);
    expect(p90(shifted[1])).toBeLessThanOrEqual(60);
  });

  test("identity outside grids", () => {
    expect(nad27ToNad83(-157_800_000, 21_300_000)).toEqual([-157_800_000, 21_300_000]);
  });

  test("deterministic", () => {
    const p: [number, number] = [-72_550_123, 41_550_456];
    expect(nad27ToNad83(...p)).toEqual(nad27ToNad83(...p));
    expect(nad27ToNad83(...p)).not.toEqual(p);
  });

  test("Alaska grid shifts too", () => {
    const p: [number, number] = [-149_900_000, 61_200_000];
    expect(nad27ToNad83(...p)).not.toEqual(p);
  });
});
