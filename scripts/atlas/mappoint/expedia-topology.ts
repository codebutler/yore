// scripts/atlas/mappoint/expedia-topology.ts — the topology measurement for
// Expedia Streets 98's roads (spec § 5.10), on the chains the 1997 build
// writes (expedia.ts: road parts split where GeoStreetFind's runs begin and
// end). The same bars as the NHPN editions (scripts/atlas/nhpn/measure.ts):
//
//   1. connected: at least CONNECTED_SHARE of the km in the largest piece,
//      in CT and WY (and CONUS with --conus);
//   2. freeway junctions are junctions, not overpasses: of the nodes where a
//      freeway (EXP-P) passes through and another road meets it, at least
//      JUNCTION_SHARE within RAMP_METERS of a TIGER 1999 ramp (A63), above
//      the base rate at freeway shape points;
// and, because a street map can join roads at a vertex without ending a
// chain there (which a router cannot turn at):
//   3. noding: of the places where a chain's end lies on another chain, how
//      many are another chain's end (a node) rather than one of its inner
//      vertices.
//
//   bun scripts/atlas/mappoint/expedia-topology.ts --mad <dir> --counties <tl_2020_us_county> \
//     [--streets-2004] [--tiger /Volumes/mediaz/Data/GIS/tiger-sources] [--conus]
//
// Prints the measurements and the verdict; writes nothing.
import { haversineMeters } from "../../../apps/atlas/network.ts";
import { tigerRamps1999 } from "../nhpn/load.mjs";
import {
  CONNECTED_SHARE,
  JUNCTION_SHARE,
  PointIndex,
  connectivity,
  junctionCheck,
  nodelessFreewayCrossings,
  type MeasureLink,
} from "../nhpn/measure.ts";
import type { NhpnLink } from "../nhpn/read.ts";
import type { TigerChain } from "../tiger/county.ts";
import { readStreets2004 } from "./streets2004.ts";
import { CountyStates, readExpedia } from "./expedia.ts";

const argv = process.argv.slice(2);
const arg = (k: string, d?: string) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : d;
};
const readRoads = argv.includes("--streets-2004") ? readStreets2004 : readExpedia;
const mad = arg("--mad");
const countyBase = arg("--counties");
if (!mad || !countyBase) throw new Error("--mad <dir> --counties <shapefile base> are required");
const tiger = arg("--tiger", "/Volumes/mediaz/Data/GIS/tiger-sources") ?? "";
const counties = new CountyStates(countyBase);

const link = (c: TigerChain, state: string): MeasureLink => ({
  link: {
    id: c.tlid,
    state,
    signs: c.primary ? [c.primary.name] : [],
    name: c.primary?.name ?? "",
    fclass: 0,
    acontrol: null,
    toll: null,
    ferry: null,
    line: c.pts.map((p) => [p[0] / 1e6, p[1] / 1e6] as [number, number]),
  } as unknown as NhpnLink,
  code: c.cfcc === "EXP-P" ? "A10" : "A40",
});

/** Chain ends on another chain: at its end (noded) or at one of its inner vertices. */
function noding(chains: TigerChain[]): {
  ends: number;
  atEnd: number;
  atInner: number;
  free: number;
} {
  const key = (p: [number, number]) => `${String(p[0])},${String(p[1])}`;
  const endCount = new Map<string, number>();
  const inner = new Set<string>();
  for (const c of chains) {
    for (const p of [c.pts[0], c.pts[c.pts.length - 1]])
      if (p) endCount.set(key(p), (endCount.get(key(p)) ?? 0) + 1);
    for (let i = 1; i + 1 < c.pts.length; i++) {
      const p = c.pts[i];
      if (p) inner.add(key(p));
    }
  }
  let ends = 0;
  let atEnd = 0;
  let atInner = 0;
  let free = 0;
  for (const c of chains)
    for (const p of [c.pts[0], c.pts[c.pts.length - 1]]) {
      if (!p) continue;
      ends++;
      const k = key(p);
      if ((endCount.get(k) ?? 0) > 1) atEnd++;
      else if (inner.has(k)) atInner++;
      else free++;
    }
  return { ends, atEnd, atInner, free };
}

/**
 * What-if, not the build: chains split at every inner vertex another chain
 * ends on, and chain ends within `snap` µdeg of each other joined (cell-edge
 * seams). Returns the repaired chains for the same measurements.
 */
function repaired(chains: TigerChain[], snap: number): TigerChain[] {
  const key = (p: [number, number]) => `${String(p[0])},${String(p[1])}`;
  // Snap ends onto a grid of the first end met within `snap`.
  const grid = new Map<string, [number, number][]>();
  const g = (p: [number, number]) =>
    `${String(Math.floor(p[0] / 8))},${String(Math.floor(p[1] / 8))}`;
  const snapEnd = (p: [number, number]): [number, number] => {
    const gx = Math.floor(p[0] / 8);
    const gy = Math.floor(p[1] / 8);
    for (let x = gx - 1; x <= gx + 1; x++)
      for (let y = gy - 1; y <= gy + 1; y++)
        for (const q of grid.get(`${String(x)},${String(y)}`) ?? [])
          if (Math.abs(q[0] - p[0]) <= snap && Math.abs(q[1] - p[1]) <= snap) return q;
    const a = grid.get(g(p));
    if (a) a.push(p);
    else grid.set(g(p), [p]);
    return p;
  };
  const snapped = chains.map((c) => {
    const pts = c.pts.slice();
    pts[0] = snapEnd(pts[0] ?? [0, 0]);
    pts[pts.length - 1] = snapEnd(pts[pts.length - 1] ?? [0, 0]);
    return { ...c, pts };
  });
  const ends = new Set<string>();
  for (const c of snapped)
    for (const p of [c.pts[0], c.pts[c.pts.length - 1]]) if (p) ends.add(key(p));
  const out: TigerChain[] = [];
  for (const c of snapped) {
    let cur: [number, number][] = [c.pts[0] ?? [0, 0]];
    for (let i = 1; i < c.pts.length; i++) {
      const p = c.pts[i] ?? [0, 0];
      cur.push(p);
      if (i + 1 < c.pts.length && ends.has(key(p))) {
        out.push({ ...c, pts: cur });
        cur = [p];
      }
    }
    out.push({ ...c, pts: cur });
  }
  return out;
}

const pc = (a: number, b: number) =>
  `${String(a)}/${String(b)} (${b ? ((100 * a) / b).toFixed(1) : "-"}%)`;
const reasons: string[] = [];
if (argv.includes("--conus")) {
  // The lower 48 and DC: components over exact chain ends, km per component.
  const id = new Map<number, number>();
  const node = (p: [number, number]) => {
    const k = (p[0] + 180e6) * 2 ** 26 + p[1];
    let v = id.get(k);
    if (v === undefined) id.set(k, (v = id.size));
    return v;
  };
  const A: number[] = [];
  const B: number[] = [];
  const M: number[] = [];
  readRoads(mad, counties, (b) => {
    if (b.state === "02" || b.state === "15") return;
    for (const c of b.assembled.chains) {
      let m = 0;
      for (let i = 1; i < c.pts.length; i++) {
        const a = c.pts[i - 1] ?? [0, 0];
        const q = c.pts[i] ?? a;
        m += haversineMeters(a[0] / 1e6, a[1] / 1e6, q[0] / 1e6, q[1] / 1e6);
      }
      A.push(node(c.pts[0] ?? [0, 0]));
      B.push(node(c.pts[c.pts.length - 1] ?? [0, 0]));
      M.push(m);
    }
  });
  const parent = Int32Array.from({ length: id.size }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x] ?? x] ?? x;
    return x;
  };
  for (let i = 0; i < A.length; i++) {
    const x = find(A[i] ?? 0);
    const y = find(B[i] ?? 0);
    if (x !== y) parent[x] = y;
  }
  const km = new Map<number, number>();
  let total = 0;
  for (let i = 0; i < A.length; i++) {
    total += M[i] ?? 0;
    const r = find(A[i] ?? 0);
    km.set(r, (km.get(r) ?? 0) + (M[i] ?? 0));
  }
  let largest = 0;
  for (const v of km.values()) if (v > largest) largest = v;
  console.log(
    `CONUS: ${String(A.length)} chains, ${String(Math.round(total / 1000))} km, ${String(km.size)} pieces, largest ${(largest / total).toFixed(4)} of km (bar ${String(CONNECTED_SHARE)})`,
  );
  process.exit(0);
}
for (const [st, postal, bbox] of [
  ["09", "CT", [-73.73, 40.98, -71.78, 42.05]],
  ["56", "WY", [-111.06, 40.99, -104.05, 45.01]],
] as const) {
  const chains: TigerChain[] = [];
  readRoads(
    mad,
    counties,
    (b) => {
      chains.push(...b.assembled.chains);
    },
    {
      state: st,
      bbox: [...bbox],
      keep: (lon, lat) => lon >= bbox[0] && lat >= bbox[1] && lon <= bbox[2] && lat <= bbox[3],
    },
  );
  if (argv.includes("--repair")) {
    const r = repaired(chains, Number(arg("--snap", "3")));
    chains.length = 0;
    chains.push(...r);
    console.log(
      `${postal}: WHAT-IF, chains split at inner vertices other chains end on, ends snapped within ${arg("--snap", "3") ?? ""} µdeg`,
    );
  }
  const links = chains.map((c) => link(c, st));
  const conn = connectivity(links);
  const ramps = new PointIndex(await tigerRamps1999(tiger, postal));
  const j = junctionCheck(links, ramps);
  const nd = noding(chains);
  const nodeless = nodelessFreewayCrossings(links);
  let km = 0;
  for (const c of chains)
    for (let i = 1; i < c.pts.length; i++) {
      const a = c.pts[i - 1] ?? [0, 0];
      const b = c.pts[i] ?? a;
      km += haversineMeters(a[0] / 1e6, a[1] / 1e6, b[0] / 1e6, b[1] / 1e6) / 1000;
    }
  console.log(`${postal}: ${String(chains.length)} chains, ${String(Math.round(km))} km`);
  console.log(
    `  connectivity: ${String(conn.components)} pieces, largest ${String(conn.largestShare)} of km (bar ${String(CONNECTED_SHARE)})`,
  );
  console.log(
    `  freeway junctions near a TIGER 1999 ramp: ${pc(j.withRamp, j.junctions)} (bar ${String(JUNCTION_SHARE)}; base rate at freeway points ${String(j.baseShare)})`,
  );
  console.log(`  freeway crossings with no node: ${String(nodeless)}`);
  console.log(
    `  chain ends: ${String(nd.ends)}; on another chain's end ${pc(nd.atEnd, nd.ends)}, on an inner vertex only ${pc(nd.atInner, nd.ends)}, on no other chain ${pc(nd.free, nd.ends)}`,
  );
  if (conn.largestShare < CONNECTED_SHARE)
    reasons.push(`${postal}: largest piece ${String(conn.largestShare)} of km`);
  if (j.junctions === 0) reasons.push(`${postal}: no freeway junctions`);
  else if (j.share < JUNCTION_SHARE)
    reasons.push(`${postal}: ${String(j.share)} of freeway junctions near a ramp`);
  else if (j.share <= j.baseShare)
    reasons.push(`${postal}: junctions no nearer ramps than freeway points`);
  if (nd.atInner > nd.atEnd * 0.05)
    reasons.push(
      `${postal}: ${pc(nd.atInner, nd.ends)} of chain ends meet a road between its ends`,
    );
}
console.log(reasons.length ? `NOT ROUTABLE: ${reasons.join("; ")}` : "ROUTABLE");
