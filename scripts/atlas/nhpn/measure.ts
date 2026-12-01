// The topology measurement that decides whether an NHPN edition routes
// (spec § "NHPN + PR-511", "Measure before routing"). NHPN is a link-node
// network with no ramps: its interchanges are nodes. It may route only if
//
//   1. the network is connected: at least `CONNECTED_SHARE` of its km in the
//      largest component (the Natural Earth bar), in CT and in WY;
//   2. its shared nodes are real junctions, not overpasses: of the nodes
//      where a freeway passes through and another road meets it, at least
//      `JUNCTION_SHARE` lie within `RAMP_METERS` of a TIGER ramp (CT and WY),
//      measured against the base rate at freeway shape points (a node test
//      that only matched the base rate would prove nothing);
//   3. A1 can be derived (an access-control or functional-class field).
//
// Nodes are exact µdeg end coordinates: NHPN's own node table has exactly
// as many nodes as distinct link ends (79,116 in 1995). The CT oracle is the
// fourth check, run on the built disc. Pure and headless.

import { haversineMeters as hav } from "../../../apps/atlas/network.ts";

const haversineMeters = (a: readonly [number, number], b: readonly [number, number]): number =>
  hav(a[0], a[1], b[0], b[1]);
import type { NhpnCode } from "./classify.ts";
import type { NhpnLink } from "./read.ts";

export const CONNECTED_SHARE = 0.98;
export const JUNCTION_SHARE = 0.9;
export const RAMP_METERS = 300;

/** A link as the measurement sees it: its class code and its line. */
export interface MeasureLink {
  link: NhpnLink;
  code: NhpnCode;
}

export interface Connectivity {
  links: number;
  km: number;
  components: number;
  largestShare: number;
}

const endKey = (p: readonly [number, number]): string =>
  `${String(Math.round(p[0] * 1e6))},${String(Math.round(p[1] * 1e6))}`;

function lineMeters(line: readonly [number, number][]): number {
  let m = 0;
  for (let i = 1; i < line.length; i++)
    m += haversineMeters(line[i - 1] as [number, number], line[i] as [number, number]);
  return m;
}

/** Components over shared link ends; km per component. */
export function connectivity(links: readonly { link: Pick<NhpnLink, "line"> }[]): Connectivity {
  const id = new Map<string, number>();
  const node = (p: [number, number]): number => {
    const k = endKey(p);
    let v = id.get(k);
    if (v === undefined) id.set(k, (v = id.size));
    return v;
  };
  const ends = links.map(
    (l) =>
      [
        node(l.link.line[0] as [number, number]),
        node(l.link.line[l.link.line.length - 1] as [number, number]),
      ] as const,
  );
  const parent = Int32Array.from({ length: id.size }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x] as number] as number;
    return x;
  };
  for (const [a, b] of ends) {
    const x = find(a);
    const y = find(b);
    if (x !== y) parent[x] = y;
  }
  const km = new Map<number, number>();
  let total = 0;
  links.forEach((l, i) => {
    const m = lineMeters(l.link.line);
    total += m;
    const r = find((ends[i] as readonly [number, number])[0]);
    km.set(r, (km.get(r) ?? 0) + m);
  });
  const largest = Math.max(0, ...km.values());
  return {
    links: links.length,
    km: Math.round(total / 1000),
    components: km.size,
    largestShare: total > 0 ? Math.round((largest / total) * 1e4) / 1e4 : 0,
  };
}

const isFreeway = (l: MeasureLink): boolean => l.code === "A10";

/** A node where a freeway passes through (two freeway ends) and another road meets it. */
export interface Junction {
  lon: number;
  lat: number;
  /** The signs and codes of every link there ("I95 A10"). */
  links: string[];
}

export function freewayJunctions(links: readonly MeasureLink[]): Junction[] {
  const at = new Map<string, { p: [number, number]; ls: MeasureLink[] }>();
  for (const l of links)
    for (const p of [l.link.line[0], l.link.line[l.link.line.length - 1]] as [number, number][]) {
      const k = endKey(p);
      const n = at.get(k);
      if (n) n.ls.push(l);
      else at.set(k, { p, ls: [l] });
    }
  const out: Junction[] = [];
  for (const { p, ls } of at.values()) {
    const f = ls.filter(isFreeway).length;
    if (f >= 2 && ls.length - f >= 1)
      out.push({
        lon: p[0],
        lat: p[1],
        links: ls.map((l) => `${l.link.signs.join("/") || "unsigned"} ${l.code}`).sort(),
      });
  }
  return out.sort((a, b) => a.lon - b.lon || a.lat - b.lat);
}

/** Points (degrees) indexed for "is one within m metres". */
export class PointIndex {
  readonly #cell = 0.01;
  readonly #grid = new Map<string, [number, number][]>();
  constructor(points: Iterable<[number, number]>) {
    for (const p of points) {
      const k = `${String(Math.floor(p[0] / this.#cell))},${String(Math.floor(p[1] / this.#cell))}`;
      const list = this.#grid.get(k);
      if (list) list.push(p);
      else this.#grid.set(k, [p]);
    }
  }
  /** Whether a point lies within `m` metres (m ≤ ~1 km: one cell's reach). */
  near(p: [number, number], m: number): boolean {
    const gx = Math.floor(p[0] / this.#cell);
    const gy = Math.floor(p[1] / this.#cell);
    for (let x = gx - 1; x <= gx + 1; x++)
      for (let y = gy - 1; y <= gy + 1; y++)
        for (const q of this.#grid.get(`${String(x)},${String(y)}`) ?? [])
          if (haversineMeters(p, q) < m) return true;
    return false;
  }
}

export interface JunctionCheck {
  junctions: number;
  /** Junctions with a ramp point within `RAMP_METERS`. */
  withRamp: number;
  share: number;
  /** The same test at every 7th freeway shape point (not at nodes). */
  baseShare: number;
  basePoints: number;
  /** Junctions with no ramp near: where to look by hand. */
  misses: Junction[];
}

/** Junctions against TIGER ramp points (degrees) within `RAMP_METERS`. */
export function junctionCheck(links: readonly MeasureLink[], ramps: PointIndex): JunctionCheck {
  const js = freewayJunctions(links);
  const misses = js.filter((j) => !ramps.near([j.lon, j.lat], RAMP_METERS));
  let base = 0;
  let baseNear = 0;
  for (const l of links) {
    if (!isFreeway(l)) continue;
    for (let i = 1; i + 1 < l.link.line.length; i += 7) {
      base++;
      if (ramps.near(l.link.line[i] as [number, number], RAMP_METERS)) baseNear++;
    }
  }
  const round = (x: number): number => Math.round(x * 1e4) / 1e4;
  return {
    junctions: js.length,
    withRamp: js.length - misses.length,
    share: js.length ? round((js.length - misses.length) / js.length) : 0,
    baseShare: base ? round(baseNear / base) : 0,
    basePoints: base,
    misses,
  };
}

/**
 * Freeway segments crossing another road's segment with no node there:
 * overpasses kept apart (a non-planar network keeps them; a planar one
 * would have noded them). Interior crossings only.
 */
export function nodelessFreewayCrossings(links: readonly MeasureLink[]): number {
  const cell = 0.02;
  const grid = new Map<string, [number, number][]>(); // cell → [link index, segment end index]
  links.forEach((l, li) => {
    const pts = l.link.line;
    for (let j = 1; j < pts.length; j++) {
      const a = pts[j - 1] as [number, number];
      const b = pts[j] as [number, number];
      for (
        let gx = Math.floor(Math.min(a[0], b[0]) / cell);
        gx <= Math.floor(Math.max(a[0], b[0]) / cell);
        gx++
      )
        for (
          let gy = Math.floor(Math.min(a[1], b[1]) / cell);
          gy <= Math.floor(Math.max(a[1], b[1]) / cell);
          gy++
        ) {
          const k = `${String(gx)},${String(gy)}`;
          const list = grid.get(k);
          if (list) list.push([li, j]);
          else grid.set(k, [[li, j]]);
        }
    }
  });
  const crosses = (
    p: [number, number],
    q: [number, number],
    r: [number, number],
    s: [number, number],
  ): boolean => {
    const d = (q[0] - p[0]) * (s[1] - r[1]) - (q[1] - p[1]) * (s[0] - r[0]);
    if (d === 0) return false;
    const t = ((r[0] - p[0]) * (s[1] - r[1]) - (r[1] - p[1]) * (s[0] - r[0])) / d;
    const u = ((r[0] - p[0]) * (q[1] - p[1]) - (r[1] - p[1]) * (q[0] - p[0])) / d;
    const e = 1e-9;
    return t > e && t < 1 - e && u > e && u < 1 - e;
  };
  const seen = new Set<string>();
  let n = 0;
  for (const list of grid.values())
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const [la, sa] = list[i] as [number, number];
        const [lb, sb] = list[j] as [number, number];
        if (la === lb) continue;
        const A = links[la] as MeasureLink;
        const B = links[lb] as MeasureLink;
        if (isFreeway(A) === isFreeway(B)) continue;
        const k =
          la < lb
            ? `${String(la)}:${String(sa)}:${String(lb)}:${String(sb)}`
            : `${String(lb)}:${String(sb)}:${String(la)}:${String(sa)}`;
        if (seen.has(k)) continue;
        seen.add(k);
        if (
          crosses(
            A.link.line[sa - 1] as [number, number],
            A.link.line[sa] as [number, number],
            B.link.line[sb - 1] as [number, number],
            B.link.line[sb] as [number, number],
          )
        )
          n++;
      }
  return n;
}

export interface StateMeasure {
  connectivity: Connectivity;
  junctions: JunctionCheck;
  nodelessFreewayCrossings: number;
}

export interface NhpnMeasure {
  /** Where A1 comes from: "ACONTROL" (with FCLASS where it is unknown) or "FCLASS". */
  a1From: "ACONTROL" | "FCLASS";
  conus: Connectivity & { nodelessFreewayCrossings: number };
  states: Record<string, StateMeasure>;
  routable: boolean;
  /** Why not, when not: one line per failed check. */
  reasons: string[];
}

/** The lower 48 and DC (FIPS): Alaska, Hawaii and the territories are islands of their own. */
const OFF_CONUS = new Set(["02", "15", "60", "66", "69", "72", "78"]);

/** The measurement and its verdict. `ramps` per measured state (CT 09, WY 56). */
export function measureNhpn(
  links: readonly MeasureLink[],
  ramps: ReadonlyMap<string, PointIndex>,
  a1From: NhpnMeasure["a1From"],
): NhpnMeasure {
  const states: Record<string, StateMeasure> = {};
  const reasons: string[] = [];
  for (const [st, idx] of ramps) {
    const sel = links.filter((l) => l.link.state === st);
    if (!sel.length) throw new Error(`nhpn measure: no links in state ${st}`);
    const m: StateMeasure = {
      connectivity: connectivity(sel),
      junctions: junctionCheck(sel, idx),
      nodelessFreewayCrossings: nodelessFreewayCrossings(sel),
    };
    states[st] = m;
    if (m.connectivity.largestShare < CONNECTED_SHARE)
      reasons.push(
        `state ${st}: ${String(m.connectivity.largestShare)} of km in the largest piece (bar ${String(CONNECTED_SHARE)})`,
      );
    if (m.junctions.junctions === 0) reasons.push(`state ${st}: no freeway junctions to check`);
    else if (m.junctions.share < JUNCTION_SHARE)
      reasons.push(
        `state ${st}: ${String(m.junctions.share)} of freeway junctions near a TIGER ramp (bar ${String(JUNCTION_SHARE)})`,
      );
    else if (m.junctions.share <= m.junctions.baseShare)
      reasons.push(`state ${st}: junctions are no nearer ramps than freeway points are`);
  }
  const conusLinks = links.filter((l) => !OFF_CONUS.has(l.link.state));
  const conus = {
    ...connectivity(conusLinks),
    nodelessFreewayCrossings: nodelessFreewayCrossings(conusLinks),
  };
  if (conus.largestShare < CONNECTED_SHARE)
    reasons.push(`CONUS: ${String(conus.largestShare)} of km in the largest piece`);
  return { a1From, conus, states, routable: reasons.length === 0, reasons };
}
