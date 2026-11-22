// scripts/atlas/time/measure-matcher.ts
// Measures the road matcher (apps/atlas/road-match.ts) on Middlesex County,
// CT, with the TLID as the ground truth the discs do not carry: a chain
// whose TLID is in the other year's data is the same road, so the matcher
// should find it (recall) and should find THAT chain (pairing). The record
// years are read through the real street pass and decoded as the route
// worker reads them (quantised, simplified); the shapefile years are the
// Haddam clips, read raw (no street pass takes them in tests), and a record
// year compared with one is clipped to the same extent.
//
//   bun scripts/atlas/time/measure-matcher.ts [--sweep]
//
// Prints one table per pair; --sweep repeats each pair over a range of
// tolerances. Under the 2002–2006 realignment a TLID missing from the other
// year is not a clean negative (the chain may have been split or redrawn
// under a new TLID), so chains without a shared TLID are reported apart, by
// whether the matcher found a road and whether its name agrees.

import {
  ChainIndex,
  lineMeters,
  MATCH_RULES,
  matchChain,
  sampleLine,
  sampleStatus,
  type MatchRules,
  type NamedChain,
} from "../../../apps/atlas/road-match.ts";
import { topoInput, type TopoChain } from "../../../apps/atlas/tiger/topology.ts";
import { assembleShpCounty, readShpNames } from "../tiger/county-shp.ts";
import type { Vintage } from "../tiger/reader.ts";
import { ctShpFiles, ctShpNames, type ShpFixtureYear } from "../tiger/shp-fixture.ts";
import { shpYear } from "../tiger/shp-years.ts";
import { streetRoutingFixture } from "../tiger/street-fixture.ts";

export interface YearChains {
  label: string;
  chains: (NamedChain & { tlid: number; identity?: string })[];
}

/** A record year through the street pass, TLIDs restored from the pass's map. */
export async function rtYear(v: Vintage): Promise<YearChains> {
  const fx = await streetRoutingFixture(v);
  return {
    label: String(v),
    chains: fx.chains.map((c) => ({
      cls: c.cls,
      identities: c.identities,
      pts: c.pts,
      road: { name: c.road.name },
      tlid: fx.tlidOf.get(c.tlid) ?? -c.tlid,
      ...(c.road.identity !== undefined ? { identity: c.road.identity } : {}),
    })),
  };
}

/** A shapefile year's Haddam clip, raw. */
export function shpYearChains(year: ShpFixtureYear): YearChains {
  const spec = shpYear(year);
  const names = readShpNames(spec, "09", ctShpNames(year));
  const a = assembleShpCounty(ctShpFiles(year), spec, "09", spec.haddam.slice(2), names);
  const chains: YearChains["chains"] = [];
  for (const c of a.chains) {
    if (c.cls === null) continue;
    const t: Omit<TopoChain, "ends"> = topoInput({ ...c, cls: c.cls });
    chains.push({
      cls: t.cls,
      identities: t.identities,
      pts: t.pts,
      road: { name: t.road.name },
      tlid: c.tlid,
      ...(t.road.identity !== undefined ? { identity: t.road.identity } : {}),
    });
  }
  return { label: `${String(year)} Haddam`, chains };
}

/** `y`'s chains wholly inside the bounding box of `ref`'s (plus `padMicro`). */
export function clipTo(y: YearChains, ref: YearChains, padMicro = 0): YearChains {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const c of ref.chains)
    for (const [x, yy] of c.pts) {
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, yy);
      y1 = Math.max(y1, yy);
    }
  const inside = (c: YearChains["chains"][number]) =>
    c.pts.every(
      ([x, yy]) =>
        x >= x0 + padMicro && x <= x1 - padMicro && yy >= y0 + padMicro && yy <= y1 - padMicro,
    );
  return { label: `${y.label} (clip)`, chains: y.chains.filter(inside) };
}

export interface PairReport {
  a: string;
  b: string;
  rules: MatchRules;
  /** Chains of A at least 20 m long. */
  chains: number;
  /** …whose TLID is in B. */
  shared: number;
  /** …of which the matcher calls the same road. */
  sharedMatched: number;
  /** …of which the chain covering most of it has that TLID. */
  sharedPaired: number;
  /** Shared chains matched whose names agree / are Renamed / Renumbered / Reclassified. */
  sharedStatus: Record<string, number>;
  /** Chains of A whose TLID is not in B. */
  unshared: number;
  /** …that the matcher calls a road of B, by status against that road. */
  unsharedStatus: Record<string, number>;
  /** The share of shared chains whose 80th-percentile distance to their own TLID is within N m. */
  ownDistance: { p50: number; p80: number; p95: number; p99: number };
  /** Examples for eyeballing: unshared chains matched as renamed, and shared chains missed. */
  examples: { renamedUnshared: string[]; missedShared: string[] };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? NaN;
}

export function measurePair(
  A: YearChains,
  B: YearChains,
  rules: MatchRules = MATCH_RULES,
): PairReport {
  const index = new ChainIndex(B.chains);
  const byTlid = new Map<number, number[]>();
  B.chains.forEach((c, i) => {
    const l = byTlid.get(c.tlid);
    if (l) l.push(i);
    else byTlid.set(c.tlid, [i]);
  });
  const r: PairReport = {
    a: A.label,
    b: B.label,
    rules,
    chains: 0,
    shared: 0,
    sharedMatched: 0,
    sharedPaired: 0,
    sharedStatus: {},
    unshared: 0,
    unsharedStatus: {},
    ownDistance: { p50: 0, p80: 0, p95: 0, p99: 0 },
    examples: { renamedUnshared: [], missedShared: [] },
  };
  const own: number[] = [];
  const bump = (o: Record<string, number>, k: string) => (o[k] = (o[k] ?? 0) + 1);
  for (const c of A.chains) {
    if (lineMeters(c.pts) < 20) continue;
    r.chains++;
    const m = matchChain(c, index, rules);
    const there = byTlid.get(c.tlid);
    const status = m.same && m.chain !== null ? sampleStatus(c, B.chains[m.chain] ?? null) : null;
    if (there) {
      r.shared++;
      // Distance from each sample to its own TLID's chain(s), unconstrained.
      const ownIndex = new ChainIndex(there.map((i) => B.chains[i] as NamedChain));
      const d = sampleLine(c.pts, rules.stepMeters)
        .map((s) => ownIndex.nearest(s.lon, s.lat, s.heading, 2000, 90)?.meters ?? 2000)
        .sort((x, y) => x - y);
      own.push(percentile(d, 0.8));
      if (m.same) {
        r.sharedMatched++;
        if (m.chain !== null && B.chains[m.chain]?.tlid === c.tlid) r.sharedPaired++;
        bump(r.sharedStatus, status?.kind ?? "none");
      } else if (r.examples.missedShared.length < 8)
        r.examples.missedShared.push(
          `${c.road.name || "(unnamed)"} ${c.cls} share ${m.share.toFixed(2)}`,
        );
    } else {
      r.unshared++;
      bump(r.unsharedStatus, status?.kind ?? "missing");
      if (status?.kind === "renamed" && r.examples.renamedUnshared.length < 8)
        r.examples.renamedUnshared.push(`${c.road.name} → ${status.to}`);
    }
  }
  own.sort((x, y) => x - y);
  r.ownDistance = {
    p50: percentile(own, 0.5),
    p80: percentile(own, 0.8),
    p95: percentile(own, 0.95),
    p99: percentile(own, 0.99),
  };
  return r;
}

const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : "—");

export function printReport(r: PairReport): void {
  console.log(`\n${r.a} → ${r.b}   (${String(r.rules.meters)} m, ${String(r.rules.share)} share)`);
  console.log(
    `  chains ≥20 m: ${String(r.chains)}; TLID shared: ${String(r.shared)}; not shared: ${String(r.unshared)}`,
  );
  console.log(
    `  recall (shared matched): ${String(r.sharedMatched)}/${String(r.shared)} = ${pct(r.sharedMatched, r.shared)}; paired to own TLID: ${pct(r.sharedPaired, r.sharedMatched)}`,
  );
  console.log(`  shared, status: ${JSON.stringify(r.sharedStatus)}`);
  console.log(`  not shared, status: ${JSON.stringify(r.unsharedStatus)}`);
  const o = r.ownDistance;
  console.log(
    `  own-TLID distance (per chain, 80th pct of samples) p50 ${o.p50.toFixed(1)} p80 ${o.p80.toFixed(1)} p95 ${o.p95.toFixed(1)} p99 ${o.p99.toFixed(1)} m`,
  );
  if (r.examples.missedShared.length)
    console.log(`  missed: ${r.examples.missedShared.join("; ")}`);
  if (r.examples.renamedUnshared.length)
    console.log(`  renamed (unshared): ${r.examples.renamedUnshared.join("; ")}`);
}

if (import.meta.main) {
  const sweep = process.argv.includes("--sweep");
  const years = new Map<string, YearChains>();
  const rt = async (v: Vintage) => {
    const k = String(v);
    let y = years.get(k);
    if (!y) years.set(k, (y = await rtYear(v)));
    return y;
  };
  const shp = (v: ShpFixtureYear) => {
    const k = `s${String(v)}`;
    let y = years.get(k);
    if (!y) years.set(k, (y = shpYearChains(v)));
    return y;
  };
  const pairs: [YearChains, YearChains][] = [];
  for (const [a, b] of [
    [1992, 2000],
    [2000, 2006],
    [1992, 2006],
    [2002, 2003],
    [2003, 2006],
    [2005, 2006],
  ] as const) {
    pairs.push([await rt(a), await rt(b)]);
    pairs.push([await rt(b), await rt(a)]);
  }
  const s2007 = shp(2007);
  const r2006 = clipTo(await rt(2006), s2007, 2000);
  const s2007c = clipTo(s2007, s2007, 2000);
  pairs.push([r2006, s2007], [s2007c, await rt(2006)]);
  for (const [a, b] of [
    [2007, 2009],
    [2009, 2010],
    [2010, 2020],
    [2020, 2025],
  ] as const) {
    pairs.push([shp(a), shp(b)], [shp(b), shp(a)]);
  }
  for (const [a, b] of pairs) {
    if (!sweep) {
      printReport(measurePair(a, b));
      continue;
    }
    for (const meters of [15, 20, 30, 40, 60])
      for (const share of [0.6, 0.8])
        printReport(measurePair(a, b, { ...MATCH_RULES, meters, share }));
  }
}
