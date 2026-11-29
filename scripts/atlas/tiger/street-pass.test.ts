// street-pass.ts: one home per chain, chain ids, visitors, and a streaming
// streets.bin writer that equals the in-memory encoder.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atIndex, must } from "../../../apps/atlas/must.ts";
import { splitChainId } from "../../../apps/atlas/tiger/codec.ts";
import { encodeGraph3 } from "../../../apps/atlas/tiger/graph3.ts";
import { openStreetStore, type StreetStore } from "../../../apps/atlas/tiger/streets.ts";
import { layerChains } from "../../../apps/atlas/tiger/topology.ts";
import {
  addressEntries,
  bucketKeys,
  countyPass,
  memoryBuckets,
  mergeRecords,
  topoOf,
  type BucketRecord,
  type BucketSource,
} from "./buckets.ts";
import { assembleCounty, type TigerChain } from "./county.ts";
import { ctFiles } from "./fixture.ts";
import { planNudges, type NodeEnd } from "./quantize.ts";
import { memoryStreetDisc } from "./street-fixture.ts";
import { deflateRaw9, runStreetBuckets, type StreetSink } from "./street-pass.ts";
import { StreetsWriter } from "./streets-writer.ts";

const blobOf = (b: Uint8Array): Blob => new Blob([b as BlobPart]);
const OPTS = { bucketDeg: 0.5, tileDeg: 0.05 };

const disc = (() => {
  const cache = new Map<string, ReturnType<typeof memoryStreetDisc>>();
  return (v: 1992 | 2006, bucketDeg = 0.5) => {
    const k = `${String(v)}:${String(bucketDeg)}`;
    let d = cache.get(k);
    if (!d) cache.set(k, (d = memoryStreetDisc(v, { bucketDeg, tileDeg: 0.05 })));
    return d;
  };
})();

/** Every stored chain: id, its tile, its points. */
async function storedChains(
  store: StreetStore,
): Promise<{ id: number; tile: number; classIdx: number; pts: [number, number][] }[]> {
  const out: { id: number; tile: number; classIdx: number; pts: [number, number][] }[] = [];
  for (let t = 0; t < store.tiles; t++) {
    const g = await store.geometry(t);
    for (let i = 0; i < store.entry(t).chains; i++) {
      const pts: [number, number][] = [];
      for (let p = atIndex(g.starts, i); p < atIndex(g.starts, i + 1); p++)
        pts.push([atIndex(g.coords, 2 * p), atIndex(g.coords, 2 * p + 1)]);
      out.push({ id: t * 65536 + i, tile: t, classIdx: atIndex(g.classIdx, i), pts });
    }
  }
  return out;
}

/** A sink that records every call, bytes as arrays (for comparing runs). */
function recorder(): { sink: StreetSink; calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    sink: {
      tile: (index, tx, ty, block, chains, reachE, reachN) =>
        calls.push(["tile", index, tx, ty, [...block], chains, reachE, reachN]),
      names: (bx, by, block) => calls.push(["names", bx, by, [...block]]),
      graphChain: (c) => calls.push(["graph", c]),
      posting: (st, p) => calls.push(["posting", st, p]),
      visitor: (k, id) => calls.push(["visitor", k, id]),
    },
  };
}

/** The StreetsWriter's part of a sink. */
function writerSink(w: StreetsWriter): Pick<StreetSink, "tile" | "names" | "visitor"> {
  return {
    tile(...a) {
      w.tile(...a);
    },
    names(...a) {
      w.names(...a);
    },
    visitor(k, id) {
      w.visitor(k, id);
    },
  };
}

/** A synthetic source: each record filed in every bucket its bbox touches. */
function sourceOf(records: BucketRecord[], bucketDeg: number): BucketSource {
  const by = new Map<string, BucketRecord[]>();
  for (const r of records)
    for (const k of bucketKeys(r.chain.pts, bucketDeg)) {
      const list = by.get(k);
      if (list) list.push(r);
      else by.set(k, [r]);
    }
  return { keys: () => [...by.keys()], read: (k) => structuredClone(by.get(k) ?? []) };
}

function chain(over: Partial<TigerChain>): TigerChain {
  return {
    tlid: 1,
    cfcc: "A41",
    cls: "A4",
    primary: { dirp: "", name: "Long", type: "Rd", dirs: "" },
    alts: [],
    pts: [],
    stateL: "09",
    stateR: "09",
    ranges: [],
    skippedRanges: 0,
    ...over,
  };
}

describe("street bucket pass", () => {
  for (const v of [1992, 2006] as const)
    test(`every Middlesex ${String(v)} road chain is in exactly one home tile, drawn-only ones with class null`, async () => {
      const d = disc(v);
      const roads = assembleCounty(ctFiles(v), v, "09", "007").chains;
      const store = await openStreetStore(blobOf(d.streets), d.classes);
      const stored = await storedChains(store);
      const tlidOf = must(d.stats.tlidOfChain, "tlidOfChain");
      const seen = new Map<number, number>();
      for (const s of stored) {
        const tlid = must(tlidOf.get(s.id), "tlid of chain");
        expect(seen.has(tlid)).toBe(false);
        seen.set(tlid, s.classIdx);
        // Its tile is the final bbox's south-west tile.
        const xs = s.pts.map((p) => p[0]);
        const ys = s.pts.map((p) => p[1]);
        const e = store.entry(s.tile);
        expect([
          Math.floor(Math.min(...xs) / 50_000),
          Math.floor(Math.min(...ys) / 50_000),
        ]).toEqual([e.tx, e.ty]);
      }
      expect(seen.size).toBe(new Set(roads.map((c) => c.tlid)).size);
      expect(d.stats.chains).toBe(seen.size);
      let drawn = 0;
      for (const c of roads) {
        const cls = atIndex(d.classes, must(seen.get(c.tlid), "stored")).at(1);
        expect(cls).toBe(c.cls);
        if (c.cls === null) drawn++;
      }
      expect(drawn).toBeGreaterThan(10);
      expect(d.stats.drawnOnly).toBe(drawn);
      expect(d.stats.tiles).toBe(store.tiles);
    }, 120_000);

  test("graph chains' final points equal their store points", async () => {
    const d = disc(2006);
    const store = await openStreetStore(blobOf(d.streets), d.classes);
    expect(d.lines.size).toBeGreaterThan(1000);
    let checked = 0;
    for (const [id, pts] of d.lines) {
      const [t, i] = splitChainId(id);
      const g = await store.geometry(t);
      const got: [number, number][] = [];
      for (let p = atIndex(g.starts, i); p < atIndex(g.starts, i + 1); p++)
        got.push([atIndex(g.coords, 2 * p), atIndex(g.coords, 2 * p + 1)]);
      expect(got).toEqual(pts);
      checked++;
    }
    expect(checked).toBe(d.lines.size);
    // The graph's member chains are those chain ids.
    for (const m of d.graph.tlids) expect(d.lines.has(m)).toBe(true);
  }, 120_000);

  test("posting count equals addressEntries count", () => {
    for (const v of [1992, 2006] as const) {
      const d = disc(v);
      const roads = assembleCounty(ctFiles(v), v, "09", "007").chains;
      const want = roads.flatMap((c) => addressEntries(c, "09", 0.05));
      let ranges = 0;
      for (const list of d.postings.values())
        for (const p of list) ranges += p.L.length + p.R.length;
      expect(ranges).toBe(want.length);
      expect([...d.postings.keys()]).toEqual(["09"]);
      expect(want.length).toBeGreaterThan(10_000);
    }
  }, 120_000);

  test("two-county duplicate filing in either order gives identical sink output", () => {
    const a = assembleCounty(ctFiles(2006), 2006, "09", "007");
    const p7 = countyPass(a, "09", "007", OPTS);
    const p9 = countyPass(a, "09", "009", OPTS);
    const run = (passes: ReturnType<typeof countyPass>[]): unknown[] => {
      const r = recorder();
      runStreetBuckets(memoryBuckets(passes), { ...OPTS, classes: new Map() }, r.sink);
      return r.calls;
    };
    const ab = run([p7, p9]);
    expect(ab.length).toBeGreaterThan(10_000);
    expect(run([p9, p7])).toEqual(ab);
  }, 120_000);

  test("bucketDeg 0.1 and 0.5 give the same tiles' bytes and the same graph", () => {
    const fine = disc(2006, 0.1);
    const shipped = disc(2006, 0.5);
    expect(fine.streets).toEqual(shipped.streets);
    expect(encodeGraph3(fine.graph, deflateRaw9)).toEqual(encodeGraph3(shipped.graph, deflateRaw9));
    expect(fine.stats).toEqual(shipped.stats);
    // Per-bucket nudge plans add up to one plan over every end of the county.
    const whole = layerChains(
      mergeRecords(
        memoryBuckets([
          countyPass(assembleCounty(ctFiles(2006), 2006, "09", "007"), "09", "007", OPTS),
        ]).all(),
      ).map(topoOf),
    );
    const ends: NodeEnd[] = whole.flatMap((c) =>
      ([0, 1] as const).map((e) => ({
        point: e === 0 ? atIndex(c.pts, 0) : atIndex(c.pts, c.pts.length - 1),
        layer: c.ends[e],
        tlid: c.tlid,
      })),
    );
    const plan = planNudges(ends);
    expect(plan.count).toBeGreaterThan(0);
    expect(shipped.stats.nudges).toBe(plan.count);
  }, 180_000);

  test("interiorNodePoints is 0", () => {
    expect(disc(1992).stats.interiorNodePoints).toBe(0);
    expect(disc(2006).stats.interiorNodePoints).toBe(0);
  }, 120_000);

  test("a chain spanning three tiles is a visitor of the third", async () => {
    // Tiles -1451, -1450, -1449 at row 836 (41.8°N): the chain crosses the
    // 0.5° bucket (and names bucket) edge at -72.5°. A short chain with a
    // range shares its home; a graph chain is homed in the third tile.
    const long = chain({
      tlid: 7,
      pts: [
        [-72_540_000, 41_810_000],
        [-72_470_000, 41_815_000],
        [-72_430_000, 41_812_000],
      ],
    });
    const short = chain({
      tlid: 8,
      primary: { dirp: "", name: "Short", type: "St", dirs: "" },
      pts: [
        [-72_530_000, 41_820_000],
        [-72_520_000, 41_821_000],
      ],
      ranges: [
        {
          side: "L",
          from: 1,
          to: 9,
          imputed: false,
          zip: "06457",
          place: "",
          cousub: "",
        },
      ],
    });
    const highway = chain({
      tlid: 9,
      cfcc: "A21",
      cls: "A2",
      primary: { dirp: "", name: "State Route 9", type: "", dirs: "" },
      pts: [
        [-72_440_000, 41_830_000],
        [-72_435_000, 41_835_000],
      ],
    });
    const records = [long, short, highway].map((c) => ({ county: "09007", chain: c }));
    const dir = mkdtempSync(join(tmpdir(), "street-pass-"));
    try {
      const build = (bucketDeg: number) => {
        const w = new StreetsWriter(join(dir, `spool-${String(bucketDeg)}.bin`));
        const graph: number[] = [];
        let postings = 0;
        const stats = runStreetBuckets(
          sourceOf(records, bucketDeg),
          { bucketDeg, tileDeg: 0.05, classes: new Map(), keepTlids: true },
          {
            ...writerSink(w),
            graphChain: (c) => graph.push(c.tlid),
            posting: (_st, p) => (postings += p.L.length + p.R.length),
          },
        );
        const path = join(dir, `streets-${String(bucketDeg)}.bin`);
        w.finish(path, deflateRaw9);
        return { stats, graph, postings, bytes: new Uint8Array(readFileSync(path)) };
      };
      const fine = build(0.1);
      const shipped = build(0.5);
      expect(fine.bytes).toEqual(shipped.bytes);
      expect(fine.graph).toEqual(shipped.graph);
      const { stats, graph, postings, bytes } = shipped;
      expect(graph.length).toBe(1);
      expect(postings).toBe(1);
      const store = await openStreetStore(blobOf(bytes), [
        ["A21", "A2"],
        ["A41", "A4"],
      ]);
      const tlids = must(stats.tlidOfChain, "tlids");
      expect(tlids.get(atIndex(graph, 0))).toBe(9);
      expect(stats.visitors).toBe(1);
      const home = store.find(-1451, 836);
      const third = store.find(-1449, 836);
      expect(home).toBeGreaterThanOrEqual(0);
      expect(third).toBeGreaterThanOrEqual(0);
      // The third tile is the highway's home; the long chain's second tile
      // is reached through its home's reach, so it is not listed.
      expect(store.find(-1450, 836)).toBe(-1);
      expect(store.entry(home).reachE).toBe(2);
      expect(store.entry(home).chains).toBe(2);
      expect(store.entry(third).chains).toBe(1);
      const ids = store.visitors(third);
      expect(ids.length).toBe(1);
      expect(tlids.get(atIndex(ids, 0))).toBe(7);
      expect(store.homeTile(atIndex(ids, 0))).toEqual([-1451, 836]);
      expect((await store.names(home)).primary.length).toBe(2);
      expect((await store.names(third)).primary.length).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a tile only visited gets an empty directory entry", async () => {
    const long = chain({
      tlid: 7,
      pts: [
        [-72_540_000, 41_810_000],
        [-72_430_000, 41_812_000],
      ],
    });
    const dir = mkdtempSync(join(tmpdir(), "street-pass-"));
    try {
      const w = new StreetsWriter(join(dir, "spool.bin"));
      const stats = runStreetBuckets(
        sourceOf([{ county: "09007", chain: long }], 0.5),
        { ...OPTS, classes: new Map(), keepTlids: true },
        {
          ...writerSink(w),
          graphChain: () => {},
          posting: () => {},
        },
      );
      w.finish(join(dir, "streets.bin"), deflateRaw9);
      const store = await openStreetStore(
        blobOf(new Uint8Array(readFileSync(join(dir, "streets.bin")))),
        [["A41", "A4"]],
      );
      expect(stats.tiles).toBe(2);
      const third = store.find(-1449, 836);
      expect(store.entry(third).chains).toBe(0);
      expect((await store.geometry(third)).starts.length).toBe(1);
      expect((await store.names(third)).primary).toEqual([]);
      expect(store.visitors(third).length).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a tile given 65,536 chains throws naming it", () => {
    const records: BucketRecord[] = [];
    for (let i = 0; i < 65_536; i++) {
      const x = -72_499_000 + (i % 2000) * 20;
      const y = 41_801_000 + Math.floor(i / 2000) * 20;
      records.push({
        county: "09007",
        chain: chain({
          tlid: i + 1,
          cfcc: "A51",
          cls: null,
          primary: null,
          stateL: "",
          stateR: "",
          pts: [
            [x, y],
            [x + 5, y + 5],
          ],
        }),
      });
    }
    const r = recorder();
    expect(() =>
      runStreetBuckets(sourceOf(records, 0.5), { ...OPTS, classes: new Map() }, r.sink),
    ).toThrow(/tile -1450,836 has 65536 chains/);
  }, 120_000);

  test("StreetsWriter writes encodeStreetsFile's bytes, whatever order blocks arrive in", () => {
    const d = disc(2006);
    const src = memoryBuckets([
      countyPass(assembleCounty(ctFiles(2006), 2006, "09", "007"), "09", "007", OPTS),
    ]);
    const r = recorder();
    runStreetBuckets(src, { ...OPTS, classes: new Map() }, r.sink);
    const dir = mkdtempSync(join(tmpdir(), "street-writer-"));
    try {
      const w = new StreetsWriter(join(dir, "spool.bin"));
      // Reversed: names before tiles, tiles from the last index down.
      for (const c of [...r.calls].reverse()) {
        const call = c as [string, ...unknown[]];
        if (call[0] === "tile") {
          const [, index, tx, ty, block, chains, reachE, reachN] = call as [
            string,
            number,
            number,
            number,
            number[],
            number,
            number,
            number,
          ];
          w.tile(index, tx, ty, Uint8Array.from(block), chains, reachE, reachN);
        } else if (call[0] === "names") {
          const [, bx, by, block] = call as [string, number, number, number[]];
          w.names(bx, by, Uint8Array.from(block));
        } else if (call[0] === "visitor") {
          const [, k, id] = call as [string, number, number];
          w.visitor(k, id);
        }
      }
      const out = w.finish(join(dir, "streets.bin"), deflateRaw9);
      const bytes = new Uint8Array(readFileSync(join(dir, "streets.bin")));
      expect(out.bytes).toBe(bytes.length);
      expect(out.namesBytes).toBeGreaterThan(0);
      expect(bytes).toEqual(d.streets);

      // A missing tile index fails.
      const gap = new StreetsWriter(join(dir, "gap.bin"));
      gap.tile(1, 0, 0, new Uint8Array([1]), 0, 0, 0);
      expect(() => gap.finish(join(dir, "gap-out.bin"), deflateRaw9)).toThrow(/tile index 1/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
