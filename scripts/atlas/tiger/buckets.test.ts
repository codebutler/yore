import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import type { AddressPosting } from "../../../apps/atlas/tiger/address3.ts";
import {
  addressEntries,
  bucketKeys,
  countyPass,
  memoryBuckets,
  mergeRecords,
  parseRecords,
  pointBucket,
  type BucketSource,
  type CountyPass,
} from "./buckets.ts";
import { assembleCounty, reversed } from "./county.ts";
import { ctFiles } from "./fixture.ts";
import { runStreetBuckets, type StreetPassStats, type StreetSink } from "./street-pass.ts";

/** The street pass over `src`, its postings by state collected. */
function streetPass(src: BucketSource): {
  stats: StreetPassStats;
  postings: Map<string, AddressPosting[]>;
} {
  const postings = new Map<string, AddressPosting[]>();
  const sink: StreetSink = {
    tile() {},
    names() {},
    visitor() {},
    graphChain() {},
    posting: (st, p) => postings.set(st, [...(postings.get(st) ?? []), p]),
  };
  const stats = runStreetBuckets(src, { ...OPTS, classes: new Map() }, sink);
  return { stats, postings };
}

const OPTS = { bucketDeg: 0.1, tileDeg: 0.05 };

const pass2006 = (() => {
  let p: ReturnType<typeof countyPass> | undefined;
  return () =>
    (p ??= countyPass(assembleCounty(ctFiles(2006), 2006, "09", "007"), "09", "007", OPTS));
})();

describe("bucket filing and merging", () => {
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

    // The county pass files each road chain, drawn-only ones included, in
    // exactly those buckets.
    const p = pass2006();
    const seen = new Map<number, string[]>();
    for (const [k, text] of p.buckets)
      for (const line of text.split("\n").filter(Boolean)) {
        const r = JSON.parse(line) as { chain: { tlid: number } };
        seen.set(r.chain.tlid, [...(seen.get(r.chain.tlid) ?? []), k]);
      }
    const roads = assembleCounty(ctFiles(2006), 2006, "09", "007").chains;
    expect(seen.size).toBe(roads.length);
    let spanning = 0;
    for (const c of roads) {
      const keys = bucketKeys(c.pts, OPTS.bucketDeg);
      if (keys.length > 1) spanning++;
      expect(requiredFixtureValue(seen.get(c.tlid), "expected seen.get(c.tlid)").sort()).toEqual(
        keys.sort(),
      );
    }
    expect(spanning).toBeGreaterThan(100);
  }, 60_000);

  test("county pass is deterministic", () => {
    const run = (): string => {
      const p = countyPass(assembleCounty(ctFiles(1992), 1992, "09", "007"), "09", "007", OPTS);
      return JSON.stringify([[...p.buckets].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), p.bbox]);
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
    const { stats } = streetPass(src([...twins, { county: "09001", chain: shout }]));
    expect(stats.merge.provisionalMerged).toBe(1);
    expect(stats.merge.mergeResolved).toEqual({ nameCase: 1 });
    // Copies of different major classes keep the more major one, and a
    // known class beats class 0 (unknown); each is counted by its codes.
    const yc = y.chain.cfcc;
    const zc = z.chain.cfcc;
    expect(yc).toMatch(/^A[2-7]\d$/);
    expect(zc).toMatch(/^A[1-7]\d$/);
    const resolved = streetPass(src([...twins, copy(y, `A1${yc.slice(2)}`), copy(z, "A00")])).stats
      .merge;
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
      streetPass(src([...twins, copy(y, sub(yc)), copy(z, `B${zc.slice(1)}`)]));
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toStartWith("2 chains' copies disagree");
    expect(message).toContain(`TLID ${String(y.chain.tlid)}: duplicate copies differ in cfcc`);
    expect(message).toContain(`TLID ${String(z.chain.tlid)}: duplicate copies differ in cfcc`);
    expect(message).toContain("counties 09001, 09007");
  }, 60_000);

  test("address postings go to each side's state, once per merged chain", () => {
    const p = pass2006();
    const collect = (src: BucketSource): Map<string, AddressPosting[]> => streetPass(src).postings;
    const one = collect(memoryBuckets([p]));
    expect([...one.keys()]).toEqual(["09"]);
    const entries = requiredFixtureValue(one.get("09"), 'expected one.get("09")');
    expect(entries.length).toBeGreaterThan(5_000);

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
