import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { inGraphChain } from "../../../apps/atlas/tiger/classes.ts";
import {
  TILE_DEG,
  encodeGraph,
  encodeTiles,
  tileChains,
  tileKey,
} from "../../../apps/atlas/tiger/format.ts";
import { layerChains, type TopoChain } from "../../../apps/atlas/tiger/topology.ts";
import type { AddressEntry } from "../../../apps/atlas/tiger/format.ts";
import {
  BUCKET_DEG,
  addressEntries,
  bucketKeys,
  countyPass,
  memoryBuckets,
  mergeRecords,
  parseRecords,
  pointBucket,
  runBuckets,
  topoOf,
  type CountyPass,
} from "./buckets.ts";
import { assembleCounty, reversed } from "./county.ts";
import { ctFiles } from "./fixture.ts";
import { buildGraph } from "./graph-build.ts";

const gzip = (b: Uint8Array): Uint8Array => gzipSync(b, { level: 9 });
const OPTS = { bucketDeg: 0.1, tileDeg: 0.05 };

const pass2006 = (() => {
  let p: ReturnType<typeof countyPass> | undefined;
  return () =>
    (p ??= countyPass(assembleCounty(ctFiles(2006), 2006, "09", "007"), "09", "007", OPTS));
})();

describe("bucketed routing build", () => {
  test("a chain is in every bucket its bbox touches", () => {
    // 1° buckets: a chain from (-72.5, 41.5) to (-71.2, 42.3) touches 2 × 2.
    const pts: [number, number][] = [
      [-72_500_000, 41_500_000],
      [-71_900_000, 42_300_000],
      [-71_200_000, 41_900_000],
    ];
    expect(bucketKeys(pts, 1)).toEqual(["-73,41", "-73,42", "-72,41", "-72,42"]);
    // A point on a bucket's west or south edge is in that bucket.
    expect(pointBucket([-72_000_000, 42_000_000], 1)).toBe("-72,42");
    expect(bucketKeys([[-72_000_000, 41_500_000]], 1)).toEqual(["-72,41"]);

    // The county pass files each routable chain in exactly those buckets.
    const p = pass2006();
    const seen = new Map<number, string[]>();
    for (const [k, text] of p.buckets)
      for (const line of text.split("\n").filter(Boolean)) {
        const r = JSON.parse(line) as { chain: { tlid: number } };
        seen.set(r.chain.tlid, [...(seen.get(r.chain.tlid) ?? []), k]);
      }
    const routable = assembleCounty(ctFiles(2006), 2006, "09", "007").chains.filter(
      (c) => c.cls !== null,
    );
    expect(seen.size).toBe(routable.length);
    let spanning = 0;
    for (const c of routable) {
      const keys = bucketKeys(c.pts, OPTS.bucketDeg);
      if (keys.length > 1) spanning++;
      expect(requiredFixtureValue(seen.get(c.tlid), "expected seen.get(c.tlid)").sort()).toEqual(
        keys.sort(),
      );
    }
    expect(spanning).toBeGreaterThan(100);
  }, 60_000);

  test("node layers from buckets equal layers from the whole set", () => {
    const p = pass2006();
    const whole = layerChains(mergeRecords(memoryBuckets([p]).all()).map(topoOf));
    const ends = new Map(whole.map((c) => [c.tlid, c.ends]));

    const tiles = new Map<string, TopoChain[]>();
    const graph: TopoChain[] = [];
    const stats = runBuckets(memoryBuckets([p]), OPTS, {
      tile: (tx, ty, chains) => {
        expect(tiles.has(tileKey(tx, ty))).toBe(false);
        tiles.set(tileKey(tx, ty), chains);
      },
      graphChain: (c) => graph.push(c),
      address: () => {},
    });
    expect(stats.spanning).toBeGreaterThan(100);

    // Every copy of every chain, in every tile, carries the whole set's layers.
    const inTiles = new Set<number>();
    let wrong = 0;
    for (const list of tiles.values())
      for (const c of list) {
        inTiles.add(c.tlid);
        if (JSON.stringify(c.ends) !== JSON.stringify(ends.get(c.tlid))) wrong++;
      }
    expect(wrong).toBe(0);
    expect(inTiles.size).toBe(whole.length);
    // A spanning chain whose ends differ: its layers came from two buckets.
    expect(whole.some((c) => c.ends[0] !== c.ends[1] && bucketKeys(c.pts, 0.1).length > 1)).toBe(
      true,
    );

    // Each graph chain once; tiles and graph identical to the whole set's.
    const byTlid = (a: { tlid: number }, b: { tlid: number }): number => a.tlid - b.tlid;
    const wholeSorted = [...whole].sort(byTlid);
    // (The build sorts the graph chains by TLID before building the graph.)
    graph.sort(byTlid);
    expect(graph.map((c) => c.tlid)).toEqual(wholeSorted.filter(inGraphChain).map((c) => c.tlid));
    expect(encodeTiles(tiles, gzip)).toEqual(encodeTiles(tileChains(wholeSorted, 0.05), gzip));
    expect(encodeGraph(buildGraph(graph).graph)).toEqual(
      encodeGraph(buildGraph(wholeSorted).graph),
    );
  }, 60_000);

  test("the shipped bucket size gives the same tiles and graph as 1° buckets", () => {
    expect(Math.round(BUCKET_DEG / TILE_DEG) * TILE_DEG).toBeCloseTo(BUCKET_DEG, 9);
    const files = assembleCounty(ctFiles(2006), 2006, "09", "007");
    const out = (bucketDeg: number) => {
      const o = { bucketDeg, tileDeg: TILE_DEG };
      const tiles = new Map<string, TopoChain[]>();
      const graph: TopoChain[] = [];
      const stats = runBuckets(memoryBuckets([countyPass(files, "09", "007", o)]), o, {
        tile: (tx, ty, chains) => tiles.set(tileKey(tx, ty), chains),
        graphChain: (c) => graph.push(c),
        address: () => {},
      });
      graph.sort((a, b) => a.tlid - b.tlid);
      return {
        stats,
        tiles: encodeTiles(tiles, gzip),
        graph: encodeGraph(buildGraph(graph).graph),
      };
    };
    const one = out(1);
    const shipped = out(BUCKET_DEG);
    expect(shipped.stats.buckets).toBeGreaterThan(one.stats.buckets);
    expect(shipped.stats.chains).toBe(one.stats.chains);
    expect(shipped.tiles).toEqual(one.tiles);
    expect(shipped.graph).toEqual(one.graph);
  }, 60_000);

  test("county pass is deterministic", () => {
    const run = (): string => {
      const p = countyPass(assembleCounty(ctFiles(1992), 1992, "09", "007"), "09", "007", OPTS);
      return JSON.stringify([
        p.roads,
        p.places,
        [...p.buckets].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
        p.bbox,
      ]);
    };
    const a = run();
    expect(a.length).toBeGreaterThan(1_000_000);
    expect(run()).toBe(a);
  }, 60_000);

  test("duplicate copies merge in county order, whatever order they arrive in", () => {
    const p = pass2006();
    const recs = memoryBuckets([p]).all().slice(0, 50);
    // A second "county" files the same chains; merging is order-independent.
    const twin = recs.map((r) => ({ county: "09001", chain: structuredClone(r.chain) }));
    const a = mergeRecords([...recs, ...twin]);
    const b = mergeRecords([...twin].reverse().concat(recs));
    expect(a).toEqual(b);
    expect(a.length).toBe(new Set(recs.map((r) => r.chain.tlid)).size);
  }, 60_000);

  test("disagreeing copies fail the pass once, listing every chain; P/A copies merge and count", () => {
    const p = pass2006();
    const recs = memoryBuckets([p]).all();
    const pick = recs.filter((r) => bucketKeys(r.chain.pts, OPTS.bucketDeg).length > 1);
    const [x, y, z] = [
      requiredFixtureValue(pick[0], "expected pick[0]"),
      requiredFixtureValue(pick[1], "expected pick[1]"),
      requiredFixtureValue(pick[2], "expected pick[2]"),
    ];
    const copy = (r: (typeof recs)[number], cfcc: string) => ({
      county: "09001",
      chain: { ...structuredClone(r.chain), cfcc },
    });
    // x spans buckets: its provisional twin is counted once, not per bucket.
    const twins = [copy(x, `P${x.chain.cfcc.slice(1)}`)];
    const src = (extra: typeof twins) => {
      const base = memoryBuckets([p]);
      return {
        keys: base.keys,
        read: (k: string) => [
          ...base.read(k),
          ...extra.filter((r) => bucketKeys(r.chain.pts, OPTS.bucketDeg).includes(k)),
        ],
      };
    };
    const none = { tile() {}, graphChain() {}, address() {} };
    // A copy naming another chain in other case is resolved and counted.
    const named = requiredFixtureValue(
      recs.find((r) => r.chain.primary !== null && r !== x),
      "expected recs.find((r) => r.chain.primary !== null && r !== x)",
    );
    const shout = structuredClone(named.chain);
    requiredFixtureValue(shout.primary, "expected shout.primary").name = requiredFixtureValue(
      shout.primary,
      "expected shout.primary",
    ).name.toUpperCase();
    const stats = runBuckets(src([...twins, { county: "09001", chain: shout }]), OPTS, none);
    expect(stats.provisionalMerged).toBe(1);
    expect(stats.mergeResolved).toEqual({ nameCase: 1 });
    // Copies of different major classes keep the more major one, and a
    // known class beats class 0 (unknown); each is counted by its codes.
    const yc = y.chain.cfcc;
    const zc = z.chain.cfcc;
    expect(yc).toMatch(/^A[2-7]\d$/);
    expect(zc).toMatch(/^A[1-7]\d$/);
    const resolved = runBuckets(
      src([...twins, copy(y, `A1${yc.slice(2)}`), copy(z, "A00")]),
      OPTS,
      none,
    );
    expect(resolved.classDisagree).toEqual({
      [`boundary-class-disagree: kept A1${yc.slice(2)}, dropped ${yc}`]: 1,
      [`boundary-class-disagree: kept ${zc}, dropped A00`]: 1,
    });
    expect(resolved.provisionalMerged).toBe(1);
    // Two chains whose copies differ in sub-code of one class (or in feature
    // letter): one error naming both.
    const sub = (c: string): string => `${c.slice(0, 2)}${c[2] === "9" ? "8" : "9"}`;
    let message = "";
    try {
      runBuckets(src([...twins, copy(y, sub(yc)), copy(z, `B${zc.slice(1)}`)]), OPTS, none);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toStartWith("2 chains' copies disagree");
    expect(message).toContain(`TLID ${String(y.chain.tlid)}: duplicate copies differ in cfcc`);
    expect(message).toContain(`TLID ${String(z.chain.tlid)}: duplicate copies differ in cfcc`);
    expect(message).toContain("counties 09001, 09007");
  }, 60_000);

  test("address entries go to each side's state, once per merged chain", () => {
    const p = pass2006();
    const collect = (src: ReturnType<typeof memoryBuckets>): Map<string, AddressEntry[]> => {
      const out = new Map<string, AddressEntry[]>();
      runBuckets(src, OPTS, {
        tile: () => {},
        graphChain: () => {},
        address: (st, e) => out.set(st, [...(out.get(st) ?? []), e]),
      });
      return out;
    };
    const one = collect(memoryBuckets([p]));
    expect([...one.keys()]).toEqual(["09"]);
    const entries = requiredFixtureValue(one.get("09"), 'expected one.get("09")');
    expect(entries.length).toBeGreaterThan(10_000);
    const cow = entries.filter((x) => x.tlid === 113891510);
    expect(cow.find((x) => x.side === "L")).toMatchObject({
      core: "COW HILL",
      type: "RD",
      from: 175,
      to: 187,
      zip: "06413",
    });

    // A second county filing every chain in the other direction (sides and
    // range ends reversed, as WY 2006 TLID 159766953 is): the merged chains
    // give exactly the same entries, never a mirrored copy.
    const twin: CountyPass = {
      ...p,
      buckets: new Map(
        [...p.buckets].map(([k, text]) => [
          k,
          parseRecords(text)
            .map((r) => JSON.stringify({ county: "09999", chain: reversed(r.chain) }))
            .join("\n") + "\n",
        ]),
      ),
    };
    const both = collect(memoryBuckets([twin, p]));
    expect(both.get("09")).toEqual(entries);
  }, 60_000);

  test("address entries index the primary and every alternate name", () => {
    const chains = assembleCounty(ctFiles(2006), 2006, "09", "007").chains;
    // Boston Post Rd, alternate United States Highway 1: each side under both.
    const c = requiredFixtureValue(
      chains.find((x) => x.tlid === 113904404),
      "expected chains.find((x) => x.tlid === 113904404)",
    );
    const both = addressEntries(c, "09", 0.05).map((x) => x.entry);
    expect(both.length).toBe(2 * c.ranges.length);
    expect(new Set(both.map((e) => e.core))).toEqual(
      new Set(["BOSTON POST", "UNITED STATES HIGHWAY 1"]),
    );
    for (const r of c.ranges)
      expect(both.filter((e) => e.side === r.side && e.from === r.from).length).toBe(2);
    // A chain filed only under an alternate still gets entries.
    const altOnly = addressEntries({ ...c, primary: null }, "09", 0.05).map((x) => x.entry);
    expect(altOnly.map((e) => e.core)).toEqual(c.ranges.map(() => "UNITED STATES HIGHWAY 1"));
    // Names that fold alike give one entry a side.
    const dup = addressEntries(
      { ...c, alts: [requiredFixtureValue(c.primary, "expected c.primary"), ...c.alts] },
      "09",
      0.05,
    );
    expect(dup.length).toBe(2 * c.ranges.length);
  }, 60_000);
});
