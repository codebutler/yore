import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { datumFor, nad27ToNad83, oldHawaiianToNad83, territoryToNad83 } from "./datum.ts";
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
    for (let y = 2007; y <= 2026; y++) expect(datumFor(y as 2007)).toBe("NAD83");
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

  // Old Hawaiian -> NAD83(1986) control points from NOAA NGS's NCAT service,
  // https://geodesy.noaa.gov/api/ncat/llh?lat=<lat>&lon=<lon>&inDatum=ohd&outDatum=NAD83(1986)
  // (retrieved 2026-11-22). NCAT runs NADCON 5.0; the vendored grid is NADCON
  // 4's, so each point may differ by NCAT's own stated one-sigma (sigLat_m,
  // sigLon_m) plus half a metre. Hilo's latitude is the loose one (6.45 m).
  const NCAT: {
    name: string;
    src: [number, number];
    dst: [number, number];
    sig: [number, number];
  }[] = [
    {
      name: "Honolulu",
      src: [-157.8583, 21.3069],
      dst: [-157.855557673, 21.3037363395],
      sig: [0.145, 0.4711],
    },
    {
      name: "Lihue",
      src: [-159.3711, 21.9789],
      dst: [-159.368306124, 21.9757558193],
      sig: [0.0225, 0.0329],
    },
    {
      name: "Hilo",
      src: [-155.0868, 19.7241],
      dst: [-155.0840307828, 19.7210016333],
      sig: [0.0787, 6.454],
    },
    {
      name: "Kahului",
      src: [-156.4729, 20.8893],
      dst: [-156.4700764997, 20.8860970931],
      sig: [0.2836, 0.588],
    },
  ];
  for (const c of NCAT)
    test(`Old Hawaiian ${c.name} lands on NOAA's NAD83`, () => {
      const [lon, lat] = oldHawaiianToNad83(Math.round(c.src[0] * 1e6), Math.round(c.src[1] * 1e6));
      const mPerUdegLat = 0.1106;
      const mPerUdegLon = 0.1113 * Math.cos((c.src[1] * Math.PI) / 180);
      expect(Math.abs(lon - c.dst[0] * 1e6) * mPerUdegLon).toBeLessThanOrEqual(c.sig[0] + 0.5);
      expect(Math.abs(lat - c.dst[1] * 1e6) * mPerUdegLat).toBeLessThanOrEqual(c.sig[1] + 0.5);
      // The shift itself is hundreds of metres.
      expect(Math.abs(lat - c.src[1] * 1e6) * mPerUdegLat).toBeGreaterThan(300);
    });

  test("Old Hawaiian outside the Hawaii grid throws", () => {
    expect(() => oldHawaiianToNad83(-72_500_000, 41_400_000)).toThrow(
      /outside the Old Hawaiian grid/,
    );
    expect(() => oldHawaiianToNad83(-162_000_000, 21_000_000)).toThrow(/outside/);
  });

  test("1992's NAD27 shift leaves Hawaii alone (the Hawaii grid is not one of its grids)", () => {
    expect(nad27ToNad83(-159_371_100, 21_978_900)).toEqual([-159_371_100, 21_978_900]);
  });
});

// NCAT llh, 2026-11-30. Inputs in degrees; expected µdeg rounded from
// destLon/destLat. Target NAD83(1993) for GU63/AS62, NAD83(1986) for PR40.
test("territory grid shifts match NOAA NCAT within one microdegree", () => {
  for (const [datum, lon, lat, east, north] of [
    ["Guam1963", 144.75, 13.475, 144752421, 13476430],
    ["Guam1963", 145.75, 15.2, 145752449, 15201306],
    ["AmericanSamoa1962", -170.7, -14.28, -170701216, -14275047],
    ["PuertoRico", -64.93, 18.34, -64929588, 18338010],
    ["PuertoRico", -66.1, 18.46, -66099611, 18458001],
  ] as const) {
    const [x, y] = territoryToNad83(datum, lon * 1e6, lat * 1e6);
    expect(Math.abs(x - east)).toBeLessThanOrEqual(1);
    expect(Math.abs(y - north)).toBeLessThanOrEqual(1);
  }
});
