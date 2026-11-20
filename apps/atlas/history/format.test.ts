// history.bin (format.ts): dated history lines at three levels by 1° cell,
// the year rule and the zoom plan.

import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import {
  encodeHistory,
  HISTORY_HEADER_BYTES,
  HISTORY_LAYERS,
  HISTORY_LEVELS,
  historyPlan,
  historyState,
  NEVER,
  openHistory,
  type HistoryFeature,
  type HistoryLayer,
  type HistoryLines,
} from "./format.ts";

const deflate = (b: Uint8Array): Uint8Array => new Uint8Array(deflateRawSync(b));
const blobOf = (b: Uint8Array): Blob => new Blob([b as BlobPart]);
const WORLD: [number, number, number, number] = [-180e6, -90e6, 180e6, 90e6];
const ALL = HISTORY_LAYERS;
const atQ = (v: number, q: number): number => Math.floor(v / q) * q + q / 2;

async function rejects(p: Promise<unknown>, re: RegExp): Promise<void> {
  let err: unknown = null;
  try {
    await p;
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(Error);
  expect(err instanceof Error ? err.message : "").toMatch(re);
}

/** Line i of a batch as µdeg pairs. */
function lineOf(b: HistoryLines, i: number): [number, number][] {
  const out: [number, number][] = [];
  for (let p = b.starts[i] ?? 0; p < (b.starts[i + 1] ?? 0); p++)
    out.push([b.coords[2 * p] ?? 0, b.coords[2 * p + 1] ?? 0]);
  return out;
}

// Points kilometres apart with sharp bends, so Douglas–Peucker at 20 m keeps
// every one of them.
const undated: HistoryFeature = {
  layer: "steamboat",
  from: null,
  until: null,
  building: null,
  line: [
    [-72_650_123, 41_550_456],
    [-72_600_789, 41_600_321],
    [-72_550_555, 41_550_999],
  ],
};
const canal: HistoryFeature = {
  layer: "canal",
  from: 1828,
  until: 1848,
  building: null,
  line: [
    [-72_900_011, 41_300_017],
    [-72_850_033, 41_350_041],
    [-72_800_077, 41_300_093],
  ],
};
const interstate: HistoryFeature = {
  layer: "interstate",
  from: 1965,
  until: null,
  building: 1961,
  line: [
    [-72_700_001, 41_700_003],
    [-72_400_007, 41_800_009],
  ],
};

describe("encodeHistory / openHistory", () => {
  test("three features round-trip: points exact at level 2 after the q50 rule, years exact", async () => {
    const bytes = encodeHistory([undated, canal, interstate], deflate);
    const reader = await openHistory(blobOf(bytes));
    const got = await reader.inBox(WORLD, 2, ALL);
    expect(got.map((b) => b.layer)).toEqual(["canal", "steamboat", "interstate"]);
    const q = HISTORY_LEVELS[2].q;
    for (const f of [undated, canal, interstate]) {
      const b = got.find((x) => x.layer === f.layer);
      if (!b) throw new Error(`no ${f.layer}`);
      expect(b.starts.length).toBe(2);
      expect(lineOf(b, 0)).toEqual(f.line.map(([x, y]) => [atQ(x, q), atQ(y, q)]));
      expect(b.from[0]).toBe(f.from ?? 0);
      expect(b.until[0]).toBe(f.until ?? 0);
      expect(b.building[0]).toBe(f.building ?? 0);
    }
  });

  test("every level keeps both end points at its q", async () => {
    const reader = await openHistory(blobOf(encodeHistory([interstate], deflate)));
    for (const level of [0, 1, 2] as const) {
      const { q } = HISTORY_LEVELS[level];
      const [b] = await reader.inBox(WORLD, level, ["interstate"]);
      if (!b) throw new Error("no interstate");
      const l = lineOf(b, 0);
      expect(l[0]).toEqual([atQ(-72_700_001, q), atQ(41_700_003, q)]);
      expect(l[l.length - 1]).toEqual([atQ(-72_400_007, q), atQ(41_800_009, q)]);
    }
  });

  test("the bytes do not depend on input order", () => {
    const a = encodeHistory([undated, canal, interstate], deflate);
    const b = encodeHistory([interstate, undated, canal], deflate);
    const c = encodeHistory(new Set([canal, interstate, undated]), deflate);
    expect(Buffer.from(b).equals(Buffer.from(a))).toBe(true);
    expect(Buffer.from(c).equals(Buffer.from(a))).toBe(true);
  });

  test("a long feature filed in a cell outside the box is still returned (extent rule)", async () => {
    // From 70°W to 80°W: its bbox centre is in cell -75, the box only over -71.
    const long: HistoryFeature = {
      layer: "rail",
      from: 1850,
      until: null,
      building: null,
      line: [
        [-70_500_000, 41_500_000],
        [-79_500_000, 41_500_000],
      ],
    };
    const reader = await openHistory(blobOf(encodeHistory([long, canal], deflate)));
    const box: [number, number, number, number] = [
      -71_000_000, 41_000_000, -70_000_000, 42_000_000,
    ];
    const got = await reader.inBox(box, 0, ALL);
    expect(got.map((b) => b.layer)).toEqual(["rail"]);
    const [rail] = got;
    if (!rail) throw new Error("no rail");
    expect(rail.from[0]).toBe(1850);
  });

  test("a request for rail decodes no cell whose mask lacks rail", async () => {
    const reader = await openHistory(blobOf(encodeHistory([undated, canal, interstate], deflate)));
    expect(await reader.inBox(WORLD, 1, ["rail"])).toEqual([]);
    expect(reader.cellsDecoded()).toBe(0);
    await reader.inBox(WORLD, 1, ["canal"]);
    expect(reader.cellsDecoded()).toBeGreaterThan(0);
  });

  test("lines outside the box and layers not asked for are left out", async () => {
    const reader = await openHistory(blobOf(encodeHistory([undated, canal, interstate], deflate)));
    const box: [number, number, number, number] = [
      -72_950_000, 41_250_000, -72_750_000, 41_400_000,
    ];
    expect((await reader.inBox(box, 2, ALL)).map((b) => b.layer)).toEqual(["canal"]);
    expect(await reader.inBox(WORLD, 2, ["county"])).toEqual([]);
  });

  test("NEVER round-trips", async () => {
    const f: HistoryFeature = { ...interstate, from: NEVER, building: 1990 };
    const reader = await openHistory(blobOf(encodeHistory([f], deflate)));
    const [b] = await reader.inBox(WORLD, 0, ALL);
    expect(b?.from[0]).toBe(NEVER);
    expect(b?.building[0]).toBe(1990);
  });

  test("an empty file round-trips", async () => {
    const reader = await openHistory(blobOf(encodeHistory([], deflate)));
    expect(await reader.inBox(WORLD, 0, ALL)).toEqual([]);
  });

  test("the encoder rejects what the decoder would", () => {
    const bad = (f: Partial<HistoryFeature>, re: RegExp): void => {
      expect(() => encodeHistory([{ ...canal, ...f }], deflate)).toThrow(re);
    };
    bad({ line: [[0, 0]] }, /history\.bin: feature 0 has 1 points/);
    bad({ from: 1500 }, /history\.bin: feature 0: from 1500/);
    bad({ until: 10000 }, /history\.bin: feature 0: until 10000/);
    bad({ building: 1900.5 }, /history\.bin: feature 0: building 1900.5/);
    bad(
      {
        line: [
          [0.5, 0],
          [1, 1],
        ],
      },
      /off the µdeg grid/,
    );
    bad(
      {
        line: [
          [200e6, 0],
          [1, 1],
        ],
      },
      /outside/,
    );
    bad({ layer: "road" as HistoryLayer }, /layer road/);
  });
});

describe("openHistory guards", () => {
  const good = (): Uint8Array => encodeHistory([undated, canal, interstate], deflate);

  test("a wrong magic throws", async () => {
    const b = good();
    b[3] = "2".charCodeAt(0);
    await rejects(openHistory(blobOf(b)), /history\.bin: not ATH1/);
  });

  test("a wrong version throws", async () => {
    const b = good();
    b[4] = 9;
    await rejects(openHistory(blobOf(b)), /history\.bin: version 9/);
  });

  test("a q mismatch throws", async () => {
    const b = good();
    new DataView(b.buffer).setUint32(20, 100, true);
    await rejects(openHistory(blobOf(b)), /history\.bin: level 1 q 100 is not 200/);
  });

  test("a truncated header throws", async () => {
    await rejects(openHistory(blobOf(good().slice(0, 20))), /history\.bin: truncated header/);
  });

  test("a directory past the end throws", async () => {
    await rejects(openHistory(blobOf(good().slice(0, -3))), /history\.bin directory: bytes/);
  });

  test("trailing bytes after the directory throw", async () => {
    const b = good();
    const longer = new Uint8Array(b.length + 1);
    longer.set(b);
    await rejects(openHistory(blobOf(longer)), /does not end the file/);
  });

  test("a header feature count the cells do not hold throws", async () => {
    const b = good();
    new DataView(b.buffer).setUint32(12, 4, true);
    await rejects(
      openHistory(blobOf(b)),
      /history\.bin directory: the cells hold 3 features, the header 4/,
    );
  });

  test("a corrupt cell block throws naming the cell", async () => {
    const b = good();
    b[HISTORY_HEADER_BYTES] = 0xff;
    b[HISTORY_HEADER_BYTES + 1] = 0xff;
    const reader = await openHistory(blobOf(b));
    await rejects(reader.inBox(WORLD, 0, ALL), /history\.bin cell -73,41/);
  });

  test("bad requests throw", async () => {
    const reader = await openHistory(blobOf(good()));
    await rejects(reader.inBox(WORLD, 3 as 0, ALL), /level 3/);
    await rejects(reader.inBox(WORLD, 0, ["road" as HistoryLayer]), /layer road/);
  });
});

describe("historyState", () => {
  const c = (y: number) => historyState(1828, 1848, 0, y);
  const i = (y: number) => historyState(1965, 0, 1961, y);
  test.each([
    ["canal 1828–1848", 1827, c(1827), null],
    ["canal 1828–1848", 1828, c(1828), "open"],
    ["canal 1828–1848", 1847, c(1847), "open"],
    ["canal 1828–1848", 1848, c(1848), null],
    ["Interstate { 1965, building 1961 }", 1960, i(1960), null],
    ["Interstate { 1965, building 1961 }", 1961, i(1961), "building"],
    ["Interstate { 1965, building 1961 }", 1965, i(1965), "open"],
    ["from NEVER, building 1990", 2025, historyState(NEVER, 0, 1990, 2025), "building"],
    ["undated", 1790, historyState(0, 0, 0, 1790), "open"],
  ])("%s in %d", (_f, _y, got, want) => {
    expect(got).toBe(want as ReturnType<typeof historyState>);
  });

  test("building stops at until", () => {
    expect(historyState(1970, 1968, 1960, 1969)).toBeNull();
    expect(historyState(1970, 1968, 1960, 1967)).toBe("building");
  });
});

describe("historyPlan", () => {
  const all = new Set<HistoryLayer | "places">([...HISTORY_LAYERS, "places"]);
  test("z5: level 0, every layer in HISTORY_LAYERS order, no dots", () => {
    expect(historyPlan(5, all)).toEqual({
      level: 0,
      layers: ["rail", "canal", "steamboat", "county", "interstate"],
      placeDots: false,
      placeLabels: false,
    });
  });
  test("z3: only Interstates", () => {
    expect(historyPlan(3, all).layers).toEqual(["interstate"]);
  });
  test("z9: level 1, dots, no labels", () => {
    const p = historyPlan(9, all);
    expect([p.level, p.placeDots, p.placeLabels]).toEqual([1, true, false]);
  });
  test("z11: level 2 with labels", () => {
    const p = historyPlan(11, all);
    expect([p.level, p.placeDots, p.placeLabels]).toEqual([2, true, true]);
  });
  test("z6 and z10 are the level boundaries", () => {
    expect(historyPlan(5.99, all).level).toBe(0);
    expect(historyPlan(6, all).level).toBe(1);
    expect(historyPlan(9.99, all).level).toBe(1);
    expect(historyPlan(10, all).level).toBe(2);
  });
  test("layers and places follow `on`", () => {
    const p = historyPlan(12, new Set<HistoryLayer | "places">(["interstate", "rail"]));
    expect(p.layers).toEqual(["rail", "interstate"]);
    expect([p.placeDots, p.placeLabels]).toEqual([false, false]);
  });
});
