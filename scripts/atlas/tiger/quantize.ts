// quantize.ts — the street build's geometry stage: Douglas–Peucker at 4 m,
// q = 20 µdeg cell-centre quantization, and the nudges that keep two distinct
// graph nodes from sharing a cell. Every output (store, graph, lines,
// address) is cut from the points `finalPoints` returns, so graph nodes and
// local chains meet exactly. Points are [lon, lat] in integer microdegrees.

import {
  cellMicro,
  cosPoly,
  quantCell,
  STREET_Q,
} from "../../../apps/atlas/tiger/street-length.ts";
import { TILE_DEG, tileOfMicro } from "../../../apps/atlas/tiger/format.ts";

export const STREET_DP_METERS = 4;

const R = 6_371_008.8;
const RAD = Math.PI / 180e6;

/** Distance from p to the segment a–b, in the plane's units. */
function segDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Douglas–Peucker over a chain's points, `meters` tolerance in local metres
 * (equirectangular at the chain's mean latitude). Keeps index 0 and the last
 * index, so a loop (start = end) and a two-point chain survive unchanged.
 */
export function douglasPeucker(pts: [number, number][], meters: number): [number, number][] {
  const n = pts.length;
  if (n <= 2) return pts.map((p) => [p[0], p[1]]);
  let latSum = 0;
  for (const p of pts) latSum += p[1];
  const c = cosPoly((latSum / n) * RAD);
  const xs = pts.map((p) => p[0] * RAD * R * c);
  const ys = pts.map((p) => p[1] * RAD * R);
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
    const [lo, hi] = top;
    let worst = -1;
    let at = -1;
    for (let i = lo + 1; i < hi; i++) {
      const d = segDistance(
        xs[i] ?? 0,
        ys[i] ?? 0,
        xs[lo] ?? 0,
        ys[lo] ?? 0,
        xs[hi] ?? 0,
        ys[hi] ?? 0,
      );
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at >= 0 && worst > meters) {
      keep[at] = 1;
      stack.push([lo, at], [at, hi]);
    }
  }
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) if (keep[i] === 1) out.push([pts[i]?.[0] ?? 0, pts[i]?.[1] ?? 0]);
  return out;
}

/** One routable chain end. */
export interface NodeEnd {
  point: [number, number];
  layer: 0 | 1;
  tlid: number;
}

const nodeKey = (p: [number, number], layer: number) =>
  `${String(p[0])},${String(p[1])},${String(layer)}`;

/** Cells per tile edge: tiles and cells nest (50,000 is a multiple of 20). */
const CELLS_PER_TILE = Math.round((TILE_DEG * 1e6) / STREET_Q);

// Ring 1 as the plan orders it, then ring 2 clockwise from E (y up).
const OFFSETS: [number, number][] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
  [1, 1],
  [-1, 1],
  [-1, -1],
  [1, -1],
  [2, 0],
  [2, -1],
  [2, -2],
  [1, -2],
  [0, -2],
  [-1, -2],
  [-2, -2],
  [-2, -1],
  [-2, 0],
  [-2, 1],
  [-2, 2],
  [-1, 2],
  [0, 2],
  [1, 2],
  [2, 2],
  [2, 1],
];

/**
 * The cells distinct nodes must move to so that (1) no two distinct exact
 * points of one layer share a cell, and (2) the two ends of one chain (the
 * ends sharing a TLID), when distinct points on any layers, do not share a
 * cell. In a shared cell the node with the smallest minimum TLID stays (for
 * (2), the larger one moves); movers go in ascending minimum-TLID order to
 * the first free same-layer cell of their tile. Independent of the order of
 * `ends`, but only for the set it is given: call it ONCE over every end at a
 * point (the whole build), never per bucket, or the stayer may differ.
 */
export function planNudges(ends: NodeEnd[]): {
  moves: Map<string, [number, number]>;
  count: number;
} {
  interface Node {
    key: string;
    /** The `moves` keys this node answers to (two when a chain loops across layers). */
    keys: string[];
    lon: number;
    lat: number;
    layers: (0 | 1)[];
    minTlid: number;
    cell: [number, number];
  }
  const nodes = new Map<string, Node>();
  for (const e of ends) {
    const key = nodeKey(e.point, e.layer);
    const have = nodes.get(key);
    if (have) {
      if (e.tlid < have.minTlid) have.minTlid = e.tlid;
    } else
      nodes.set(key, {
        key,
        keys: [key],
        lon: e.point[0],
        lat: e.point[1],
        layers: [e.layer],
        minTlid: e.tlid,
        cell: [quantCell(e.point[0]), quantCell(e.point[1])],
      });
  }
  // A chain whose two ends are the SAME point on different layers is one
  // node answering to both layers' keys: it moves as one, to one cell, so the
  // chain stays a loop.
  {
    const first = new Map<number, Node[]>();
    for (const e of ends) {
      const n = nodes.get(nodeKey(e.point, e.layer));
      if (!n) continue;
      const list = first.get(e.tlid);
      if (list) list.push(n);
      else first.set(e.tlid, [n]);
    }
    for (const list of first.values()) {
      list.sort((a, b) => a.key.localeCompare(b.key));
      for (const a of list)
        for (const b of list) {
          if (a === b || a.lon !== b.lon || a.lat !== b.lat) continue;
          const keep = a.key < b.key ? a : b;
          const drop = keep === a ? b : a;
          if (nodes.get(drop.key) === keep) continue;
          keep.keys.push(...drop.keys);
          keep.layers.push(...drop.layers);
          keep.minTlid = Math.min(keep.minTlid, drop.minTlid);
          for (const k of drop.keys) nodes.set(k, keep);
        }
    }
    for (const n of new Set(nodes.values())) {
      n.keys.sort((x, y) => x.localeCompare(y));
      n.layers.sort((x, y) => x - y);
    }
  }
  const order = (a: Node, b: Node) =>
    a.minTlid - b.minTlid ||
    a.lon - b.lon ||
    a.lat - b.lat ||
    (a.layers[0] ?? 0) - (b.layers[0] ?? 0);
  const cellKey = (layer: number, cx: number, cy: number) =>
    `${String(layer)}:${String(cx)},${String(cy)}`;
  const byCell = new Map<string, Node[]>();
  for (const n of new Set(nodes.values()))
    for (const layer of n.layers) {
      const k = cellKey(layer, n.cell[0], n.cell[1]);
      const list = byCell.get(k);
      if (list) list.push(n);
      else byCell.set(k, [n]);
    }
  // Every cell holding a node of that layer is taken for the whole run (a
  // mover's old cell still holds the node that stays); destinations join it.
  // A destination may equal some other chain's interior cell: harmless.
  const occupied = new Set(byCell.keys());
  const movers: Node[] = [];
  for (const list of byCell.values()) {
    if (list.length < 2) continue;
    list.sort(order);
    movers.push(...list.slice(1));
  }
  movers.sort(order);
  const moved = new Set<Node>();
  const moves = new Map<string, [number, number]>();
  const cellOf = (n: Node): [number, number] => moves.get(n.keys[0] ?? n.key) ?? n.cell;
  const place = (n: Node, avoid: [number, number][]): void => {
    const from = cellOf(n);
    const tx = Math.floor(from[0] / CELLS_PER_TILE);
    const ty = Math.floor(from[1] / CELLS_PER_TILE);
    for (const [dx, dy] of OFFSETS) {
      const cx = from[0] + dx;
      const cy = from[1] + dy;
      if (Math.floor(cx / CELLS_PER_TILE) !== tx || Math.floor(cy / CELLS_PER_TILE) !== ty)
        continue;
      if (avoid.some((a) => a[0] === cx && a[1] === cy)) continue;
      if (n.layers.some((l) => occupied.has(cellKey(l, cx, cy)))) continue;
      for (const l of n.layers) occupied.add(cellKey(l, cx, cy));
      for (const k of n.keys) moves.set(k, [cx, cy]);
      moved.add(n);
      return;
    }
    throw new Error(
      `nudge: no free cell within 2 of node ${String(n.lon)},${String(n.lat)} layer ${n.layers.join("+")} in tile ${String(tx)},${String(ty)}`,
    );
  };
  for (const n of new Set(movers)) place(n, []);

  // Phase 2: the two ends of one chain, distinct points, must not share a cell.
  const partners = new Map<string, Set<Node>>();
  const byTlid = new Map<number, Node[]>();
  for (const e of ends) {
    const node = nodes.get(nodeKey(e.point, e.layer));
    if (!node) continue;
    const list = byTlid.get(e.tlid);
    if (list) {
      if (!list.includes(node)) list.push(node);
    } else byTlid.set(e.tlid, [node]);
  }
  for (const list of byTlid.values())
    for (const a of list)
      for (const b of list)
        if (a !== b && (a.lon !== b.lon || a.lat !== b.lat)) {
          const set = partners.get(a.key);
          if (set) set.add(b);
          else partners.set(a.key, new Set([b]));
        }
  const conflicted: Node[] = [];
  for (const [key, set] of partners) {
    const a = nodes.get(key) as Node;
    for (const b of set) {
      const ca = cellOf(a);
      const cb = cellOf(b);
      if (ca[0] === cb[0] && ca[1] === cb[1] && order(a, b) > 0) conflicted.push(a);
    }
  }
  conflicted.sort(order);
  for (const n of new Set(conflicted)) {
    const mine = cellOf(n);
    const others = [...(partners.get(n.key) ?? [])].map(cellOf);
    // Still colliding after earlier moves? Skip if already apart.
    if (!others.some((c) => c[0] === mine[0] && c[1] === mine[1])) continue;
    place(n, others);
  }
  return { moves, count: moved.size };
}

/**
 * A chain's final points: DP 4 m, quantize, apply the nudges to its two ends
 * (`ends` null: a drawn-only chain, nothing nudged), return cell centres.
 * Ends are never dropped; interior points that repeat their neighbour (or the
 * end) are.
 */
export function finalPoints(
  pts: [number, number][],
  ends: [0 | 1, 0 | 1] | null,
  moves: Map<string, [number, number]>,
): [number, number][] {
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (first === undefined || last === undefined) throw new RangeError("finalPoints: empty chain");
  const dp = douglasPeucker(pts, STREET_DP_METERS);
  const cells = dp.map((p): [number, number] => [quantCell(p[0]), quantCell(p[1])]);
  const lastIdx = cells.length - 1;
  if (ends) {
    const a = moves.get(nodeKey(first, ends[0]));
    const b = moves.get(nodeKey(last, ends[1]));
    if (a) cells[0] = a;
    if (b) cells[lastIdx] = b;
  }
  const startCell = cells[0] as [number, number];
  const endCell = cells[lastIdx] as [number, number];
  const out: [number, number][] = [startCell];
  for (let i = 1; i < lastIdx; i++) {
    const c = cells[i] as [number, number];
    const prev = out[out.length - 1] as [number, number];
    if (c[0] !== prev[0] || c[1] !== prev[1]) out.push(c);
  }
  if (out.length > 1) {
    const tail = out[out.length - 1] as [number, number];
    if (tail[0] === endCell[0] && tail[1] === endCell[1]) out.pop();
  }
  out.push(endCell);
  return out.map((c): [number, number] => [cellMicro(c[0]), cellMicro(c[1])]);
}

/** The tile of the final bbox's south-west corner. */
export function homeTile(pts: [number, number][], tileDeg: number): [number, number] {
  let w = Infinity;
  let s = Infinity;
  for (const [x, y] of pts) {
    if (x < w) w = x;
    if (y < s) s = y;
  }
  if (!Number.isFinite(w)) throw new RangeError("homeTile: empty chain");
  return tileOfMicro(w, s, tileDeg);
}
