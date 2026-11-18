// The street format routes as today's does. Middlesex County, CT, read both
// ways (routing-fixture.ts's local.bin, street-fixture.ts's streets.bin), is
// routed between the same points with `routeLeg`, each on its own disc's
// tiles and budget. The bar (Task 8 fix round 1, ledgered): every street
// route, costed in today's lengths, is within 0.3% of today's route, and in
// its own lengths it is never longer. The street store's points are
// Douglas–Peucker 4 m and q = 20, so chain lengths move by design and
// near-ties flip; 0.3% is invisible in directions. (The bar it replaced:
// the same chains, or a length within 0.05%.)
// And the committed CT 1992 street disc's tiles that are absent from the
// directory but hold their neighbours' chains are read and budgeted.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atIndex, must } from "../../../apps/atlas/must.ts";
import { chainId } from "../../../apps/atlas/tiger/codec.ts";
import type { RouteOptions } from "../../../apps/atlas/router.ts";
import { tileKey, TILE_DEG, tileOfMicro } from "../../../apps/atlas/tiger/format.ts";
import {
  byteBudget,
  compositeTlids,
  isRoute,
  routeLeg,
  stopWindow,
} from "../../../apps/atlas/tiger/graph-router.ts";
import { streetTileReader } from "../../../apps/atlas/tiger/street-routing.ts";
import { openStreetStore } from "../../../apps/atlas/tiger/streets.ts";
import { midpoint, samplePairs } from "./oracle.ts";
import { tigerFilesFromIso } from "./iso-files.ts";
import type { PlanRequest } from "../../../apps/atlas/route-plan.ts";
import { DEFAULT_TRIP } from "../../../apps/atlas/trip.ts";
import { openTigerSource, planTiger } from "../../../apps/atlas/tiger/plan.ts";
import { routingFixture, type RoutingFixture } from "./routing-fixture.ts";
import { streetRoutingFixture } from "./street-fixture.ts";

const QUICK: RouteOptions = { objective: "quickest", avoidTolls: false, avoidFerries: false };
const SHORT: RouteOptions = { ...QUICK, objective: "shortest" };
/** The old bar's length clause, still counted for the report. */
const CLOSE = 0.0005;
/** The bar: a street route, costed in today's lengths, against today's route. */
const BAR = 0.003;

const budgetOf = (fx: RoutingFixture) =>
  byteBudget((tx, ty) => fx.blockBytes.get(tileKey(tx, ty)) ?? 0);

type Objective = "quickest" | "shortest";
const perObjective = <T>(f: () => T): Record<Objective, T> => ({ quickest: f(), shortest: f() });

interface Parity {
  same: number;
  close: number;
  neither: number;
  approximate: number;
  /** Pairs one format routes and the other does not. */
  oneFormat: string[];
  /** Pairs driving different chains whose street route, in today's lengths, is off by more than 0.3%. */
  misses: string[];
  /** Pairs driving different chains: legacy full-chain cm of the street sequence over the legacy sequence's, − 1. */
  crossLegacy: Record<Objective, number[]>;
  /** Pairs driving different chains: street full-chain cm of the legacy sequence over the street sequence's, − 1. */
  crossStreet: Record<Objective, number[]>;
  /** Street metres over legacy metres, − 1, for pairs driving the same chains. */
  sameDrift: Record<Objective, number[]>;
  /** Pairs (either objective) whose street route is longer, in street cm, than the legacy sequence. */
  streetWorse: string[];
}

const parityRuns = new Map<number, Promise<Parity>>();

/**
 * Routes `samplePairs(legacy, { pairs: 150, seed: 7 })` on both fixtures,
 * each stop at the midpoint of its own fixture's copy of the pair's chain
 * (matched by TLID), so both snap to the same chain: a stop at legacy's
 * point can lie nearer another chain once the street's line is DP 4 m.
 * Memoised per year (the invariants and the bar read one run).
 */
function parity(v: 1992 | 2006): Promise<Parity> {
  let r = parityRuns.get(v);
  if (!r) parityRuns.set(v, (r = runParity(v)));
  return r;
}

async function runParity(v: 1992 | 2006): Promise<Parity> {
  const legacy = await routingFixture(v);
  const street = await streetRoutingFixture(v);
  const idOf = new Map([...street.tlidOf].map(([id, t]) => [t, id]));
  const streetChain = new Map(street.all.map((c) => [c.tlid, c]));
  const legacyCm = new Map(legacy.all.map((c) => [c.tlid, c.cm]));
  const streetCm = new Map(
    street.all.map((c) => [must(street.tlidOf.get(c.tlid), "tlidOf"), c.cm]),
  );
  const sum = (cm: Map<number, number>, ts: number[]) =>
    ts.reduce((n, t) => n + must(cm.get(t), "chain cm"), 0);
  const pairs = samplePairs(legacy, { pairs: 150, seed: 7 });
  expect(pairs.length).toBe(300);
  const stopOf = (tlid: number): [number, number] =>
    midpoint(must(streetChain.get(must(idOf.get(tlid), "chain id")), "street chain"));
  const out: Parity = {
    same: 0,
    close: 0,
    neither: 0,
    approximate: 0,
    oneFormat: [],
    misses: [],
    crossLegacy: perObjective(() => []),
    crossStreet: perObjective(() => []),
    sameDrift: perObjective(() => []),
    streetWorse: [],
  };
  const lb = budgetOf(legacy);
  const sb = budgetOf(street);
  for (const [n, p] of pairs.entries()) {
    const sa = stopOf(p.tlids[0]);
    const sbp = stopOf(p.tlids[1]);
    const [wla, wlb, wsa, wsb] = await Promise.all([
      stopWindow(legacy.graph, p.a[0], p.a[1], legacy.load, TILE_DEG),
      stopWindow(legacy.graph, p.b[0], p.b[1], legacy.load, TILE_DEG),
      stopWindow(street.graph, sa[0], sa[1], street.load, TILE_DEG),
      stopWindow(street.graph, sbp[0], sbp[1], street.load, TILE_DEG),
    ]);
    for (const o of [QUICK, SHORT]) {
      const obj = o.objective;
      const tag = `pair ${String(n)} (${p.near ? "near" : "far"}, ${obj})`;
      const x = await routeLeg(legacy.graph, wla, wlb, o, legacy.load, lb, TILE_DEG);
      const y = await routeLeg(street.graph, wsa, wsb, o, street.load, sb, TILE_DEG);
      if (!isRoute(x) || !isRoute(y)) {
        if (!isRoute(x) && !isRoute(y)) out.neither++;
        else out.oneFormat.push(`${tag}: routes on one format only`);
        continue;
      }
      if (x.approximate || y.approximate) out.approximate++;
      const xs = compositeTlids(legacy.graph, x.local, x.path);
      const ys = compositeTlids(street.graph, y.local, y.path).map((id) =>
        must(street.tlidOf.get(id), "tlidOf"),
      );
      if (xs.length === ys.length && xs.every((t, k) => t === ys[k])) {
        out.same++;
        out.sameDrift[obj].push(y.path.meters / x.path.meters - 1);
        continue;
      }
      const excess = Math.abs(y.path.meters - x.path.meters) / Math.max(x.path.meters, 1e-9);
      // Full-chain sums (the partial chains at the stops left out), each
      // sequence costed in the other format's lengths.
      const cs = sum(streetCm, xs) / sum(streetCm, ys) - 1;
      const cl = sum(legacyCm, ys) / sum(legacyCm, xs) - 1;
      // Never longer in its own lengths: the definition for Shortest; for
      // Quickest (whose objective is seconds) it held on every pair measured,
      // so it is asserted too and would flag a regression.
      if (cs < -1e-9) out.streetWorse.push(`${tag}: ${String(cs)}`);
      out.crossLegacy[obj].push(cl);
      out.crossStreet[obj].push(cs);
      if (excess <= CLOSE) out.close++;
      if (Math.abs(cl) <= BAR) continue;
      const pc = (f: number) => `${f < 0 ? "" : "+"}${(100 * f).toFixed(4)}%`;
      out.misses.push(
        `${tag}: ${x.path.meters.toFixed(2)} m → ${y.path.meters.toFixed(2)} m (${pc(excess)}), ` +
          `${x.path.seconds.toFixed(1)} s → ${y.path.seconds.toFixed(1)} s; full chains: ` +
          `legacy cm street/legacy route ${pc(cl)}, street cm legacy/street route ${pc(cs)}`,
      );
    }
  }
  return out;
}

const stat = (xs: number[]): string => {
  if (!xs.length) return "none";
  const s = [...xs].sort((a, b) => a - b);
  const pc = (f: number) => `${(100 * f).toFixed(4)}%`;
  return `n ${String(s.length)} min ${pc(atIndex(s, 0))} p50 ${pc(atIndex(s, s.length >> 1))} max ${pc(atIndex(s, s.length - 1))}`;
};

function report(label: string, r: Parity): void {
  const by = (x: Record<Objective, number[]>) =>
    `quickest ${stat(x.quickest)}; shortest ${stat(x.shortest)}`;
  console.log(
    `format parity ${label}: same ${String(r.same)}, within 0.05% ${String(r.close)}, neither routes ${String(r.neither)}, one format only ${String(r.oneFormat.length)}, approximate ${String(r.approximate)}, over the 0.3% bar ${String(r.misses.length)}`,
  );
  console.log(`  same chains, street m / legacy m − 1: ${by(r.sameDrift)}`);
  console.log(`  other chains, legacy cm street route / legacy route − 1: ${by(r.crossLegacy)}`);
  console.log(`  other chains, street cm legacy route / street route − 1: ${by(r.crossStreet)}`);
  for (const f of r.misses) console.log(`  MISS ${f}`);
}

describe("street format against today's, Middlesex", () => {
  // Measured (fix round 1, seed 7, 150 + 150 pairs): pairs driving other
  // chains, costed in today's lengths, came within 0.273% (1992, 44 pairs) and
  // 0.216% (2006, 13 pairs) of today's route;
  // in the street's own lengths the street route was never the longer.
  for (const v of [1992, 2006] as const)
    test(`${String(v)}: within 0.3% in today's lengths, never longer in its own`, async () => {
      const r = await parity(v);
      report(String(v), r);
      expect(r.oneFormat).toEqual([]);
      expect(r.streetWorse).toEqual([]);
      expect(r.misses).toEqual([]);
      expect(r.same).toBeGreaterThan(500);
    }, 300_000);
});

describe("the CT 1992 street disc's absent-but-reached tiles", () => {
  test("are read through their neighbours, and never budgeted as 0", async () => {
    const iso = new Uint8Array(
      readFileSync(join(import.meta.dir, "../../../test-fixtures/atlas-1992-ct-street.iso")),
    );
    const files = await tigerFilesFromIso(iso);
    if (files.format !== "street") throw new Error("not a street disc");
    const store = await openStreetStore(files.streets, files.classes);
    const classes = files.classes;
    const r = streetTileReader(store);
    // Every routable chain of the W, S and SW tiles whose bbox touches (tx, ty),
    // read straight from their geometry.
    const touching = async (tx: number, ty: number): Promise<number[]> => {
      const ids: number[] = [];
      for (const [dx, dy] of [
        [-1, 0],
        [0, -1],
        [-1, -1],
      ] as const) {
        const k = store.find(tx + dx, ty + dy);
        if (k < 0) continue;
        const g = await store.geometry(k);
        for (let i = 0; i < store.entry(k).chains; i++) {
          if (classes[atIndex(g.classIdx, i)]?.[1] == null) continue;
          let w = Infinity;
          let s = Infinity;
          let e = -Infinity;
          let n = -Infinity;
          for (let p = atIndex(g.starts, i); p < atIndex(g.starts, i + 1); p++) {
            const x = atIndex(g.coords, 2 * p);
            const y = atIndex(g.coords, 2 * p + 1);
            w = Math.min(w, x);
            e = Math.max(e, x);
            s = Math.min(s, y);
            n = Math.max(n, y);
          }
          const [x0, y0] = tileOfMicro(w, s, TILE_DEG);
          const [x1, y1] = tileOfMicro(e, n, TILE_DEG);
          if (x0 <= tx && tx <= x1 && y0 <= ty && ty <= y1) ids.push(chainId(k, i));
        }
      }
      return ids.sort((p, q) => p - q);
    };
    // Today's local.bin holds one chain in the first and last and none in
    // the middle one: its SW tile reaches east and north, but no one chain
    // reaches both ways.
    const want = new Map([
      ["-1470,841", 1],
      ["-1468,841", 0],
      ["-1436,840", 1],
    ]);
    for (const [tx, ty] of [
      [-1470, 841],
      [-1468, 841],
      [-1436, 840],
    ] as const) {
      expect(store.find(tx, ty)).toBe(-1);
      const chains = await r.tile(tx, ty);
      const ids = chains.map((c) => c.tlid).sort((p, q) => p - q);
      expect(ids).toEqual(await touching(tx, ty));
      expect(ids.length).toBe(must(want.get(tileKey(tx, ty)), "want"));
      // Never budgeted as 0: each neighbour whose reach covers the tile counts one average chain.
      expect(r.bytes(tx, ty)).toBeGreaterThan(0);
      console.log(
        `absent tile ${String(tx)},${String(ty)}: ${String(chains.length)} chains, bytes ${String(r.bytes(tx, ty))}`,
      );
    }
  }, 60_000);
});

describe("planTiger on the CT 1992 street disc", () => {
  test("Middletown to Old Saybrook: opened as the worker opens it, the same roads as today's disc", async () => {
    const stops = [
      { lon: -72.6506, lat: 41.5623, label: "Middletown" },
      { lon: -72.3762, lat: 41.2918, label: "Old Saybrook" },
    ];
    const req: PlanRequest = {
      edition: "atlas-1992",
      stops,
      options: { objective: "quickest", avoidTolls: false, avoidFerries: false },
      trip: DEFAULT_TRIP,
      roundTrip: false,
      departDate: 0,
    };
    const read = async (name: string) =>
      openTigerSource(
        await tigerFilesFromIso(
          new Uint8Array(readFileSync(join(import.meta.dir, "../../../test-fixtures", name))),
        ),
      );
    const street = await read("atlas-1992-ct-street.iso");
    const legacy = await read("atlas-1992-ct.iso");
    expect(street.format).toBe("street");
    expect(legacy.format).toBe("pmtiles");
    expect(() => legacy.homeTile(1)).toThrow(/pmtiles disc/);
    const a = await planTiger(street, { states: [], cities: [] }, req);
    const b = await planTiger(legacy, { states: [], cities: [] }, req);
    expect(a.failedLeg).toBeUndefined();
    expect(a.editionUsed).toBe("atlas-1992");
    const roads = (r: typeof a) => r.itinerary.steps.filter((s) => s.road).map((s) => s.road);
    expect(roads(a)).toEqual(roads(b));
    // Lengths may move by DP 4 m and q = 20; a few tenths of a percent.
    expect(Math.abs(a.itinerary.meters / b.itinerary.meters - 1)).toBeLessThan(0.005);
    // Each step's drawn path runs on the stitched lines.
    expect(a.itinerary.steps.reduce((n, s) => n + s.path.length, 0)).toBeGreaterThan(100);
  }, 60_000);

  test("town to town, Middletown to Old Saybrook: every step's clock agrees across formats", async () => {
    // Find's town centres. This route turns from Knowles Ave onto Vine St,
    // SR 66 and SR 9, each with a 2-minute change penalty; the pmtiles disc
    // once charged three of them to the row before the turn (float noise in
    // the itinerary's metres, not the disc), so its Vine St, SR 66 and SR 9
    // clocks read 2:00 late.
    const req: PlanRequest = {
      edition: "atlas-1992",
      stops: [
        { lon: -72.660329, lat: 41.5503345, label: "Middletown" },
        { lon: -72.382879, lat: 41.294949, label: "Old Saybrook" },
      ],
      options: { objective: "quickest", avoidTolls: false, avoidFerries: false },
      trip: DEFAULT_TRIP,
      roundTrip: false,
      departDate: 0,
    };
    const read = async (name: string) =>
      openTigerSource(
        await tigerFilesFromIso(
          new Uint8Array(readFileSync(join(import.meta.dir, "../../../test-fixtures", name))),
        ),
      );
    const a = await planTiger(
      await read("atlas-1992-ct-street.iso"),
      { states: [], cities: [] },
      req,
    );
    const b = await planTiger(await read("atlas-1992-ct.iso"), { states: [], cities: [] }, req);
    const steps = (r: typeof a) => r.itinerary.steps.map((s) => ({ kind: s.kind, road: s.road }));
    expect(steps(a)).toEqual(steps(b));
    expect(a.itinerary.steps.length).toBeGreaterThan(5);
    // The street store's DP 4 m / q 20 lines move a step's time by well
    // under a second here (0.2 s measured); 5 s allows for that and is far
    // below the 120 s change penalty a misplaced turn would add.
    for (const [k, s] of a.itinerary.steps.entries()) {
      const t = atIndex(b.itinerary.steps, k);
      expect(Math.abs(s.clock - t.clock) / 1000).toBeLessThan(5);
    }
  }, 60_000);
});
