// street-draw.ts — what a street disc's map draws at a zoom, and the
// on-the-fly simplification of its store tiles. Pure and headless: the
// street worker (street-worker.ts) runs it; tests call it directly.
//
// Below z10 the map draws lines.bin's overview levels (drawPlan); from z10
// the store's tiles, each chain simplified for the zoom: a radial-distance
// pass, then Douglas–Peucker, at 0.5 px of the integer zoom. A chain's
// first and last points are always kept, so lines still meet.
//
// Distances are measured as the map projects them (map-canvas.ts: x =
// lon·cos 38°, y = −lat), in longitude µdeg: a latitude step counts 1/cos 38°
// as much, so the tolerance is the same half pixel both ways.

import { atIndex } from "./must.ts";
import { drawClass } from "./tiger/classes.ts";
import { ROAD_MINZOOM } from "./tiger/draw-zoom.ts";
import type { LineBatch, LineClass } from "./tiger/lines.ts";
import type { StreetClass, TileGeometry } from "./tiger/streets.ts";

/** The classes in draw-plan order (ROAD_MINZOOM's key order). */
const CLASS_ORDER: readonly LineClass[] = ["P", "S", "A", "L", "O"];
/** The map's projection's x scale (map-canvas.ts `unproject`'s K). */
const K = Math.cos((38 * Math.PI) / 180);
const LAT_WEIGHT = 1 / K;

export interface DrawPlan {
  source: "none" | "lines" | "store";
  level?: 0 | 1;
  classes: LineClass[];
}

/** What a zoom draws: nothing below z4, lines.bin's overview to z9, the store from z10. */
export function drawPlan(z: number): DrawPlan {
  if (z < 4) return { source: "none", classes: [] };
  if (z < 6) return { source: "lines", level: 0, classes: ["P"] };
  if (z < 8) return { source: "lines", level: 0, classes: ["P", "S"] };
  if (z < 10) return { source: "lines", level: 1, classes: ["P", "S", "A"] };
  return { source: "store", classes: CLASS_ORDER.filter((c) => ROAD_MINZOOM[c] <= z) };
}

/** Half a pixel at integer zoom z, in longitude µdeg (256-px tiles). */
export function toleranceMicro(z: number): number {
  return ((0.5 * 360) / (256 * 2 ** z)) * 1e6;
}

/** The zoom whose resolution matches `degSpan` degrees of longitude across W pixels (tiled-source.ts `zoomFor`, unclamped). */
export function zoomFor(W: number, degSpan: number): number {
  const degPerPx = Math.abs(degSpan) / Math.max(1, W);
  return Math.round(Math.log2(360 / (256 * degPerPx)));
}

function segDist2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = (by - ay) * LAT_WEIGHT;
  const qx = px - ax;
  const qy = (py - ay) * LAT_WEIGHT;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : (qx * dx + qy * dy) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = qx - t * dx;
  const ey = qy - t * dy;
  return ex * ex + ey * ey;
}

// Scratch for simplifyChain (grown as needed; the worker is one thread).
let kept = new Uint32Array(256);
let keep = new Uint8Array(256);
let stack = new Uint32Array(512);

/**
 * Points `from` .. `to` (inclusive, point indices into µdeg lon,lat pairs) of
 * one chain, simplified at `tol` µdeg: radial distance, then Douglas–Peucker.
 * The first and last points are always kept; tol 0 keeps every point. Appends
 * the kept points' coordinates to `out`.
 */
export function simplifyChain(
  coords: Int32Array,
  from: number,
  to: number,
  tol: number,
  out: number[],
): void {
  const n = to - from + 1;
  if (n <= 0) return;
  if (n <= 2 || tol <= 0) {
    for (let i = from; i <= to; i++) out.push(atIndex(coords, 2 * i), atIndex(coords, 2 * i + 1));
    return;
  }
  if (kept.length < n) {
    kept = new Uint32Array(n * 2);
    keep = new Uint8Array(n * 2);
    stack = new Uint32Array(n * 4);
  }
  const tol2 = tol * tol;
  // Radial distance: drop a point within tol of the last one kept.
  let m = 0;
  kept[m++] = from;
  let lx = atIndex(coords, 2 * from);
  let ly = atIndex(coords, 2 * from + 1);
  for (let i = from + 1; i < to; i++) {
    const x = atIndex(coords, 2 * i);
    const y = atIndex(coords, 2 * i + 1);
    const dx = x - lx;
    const dy = (y - ly) * LAT_WEIGHT;
    if (dx * dx + dy * dy > tol2) {
      kept[m++] = i;
      lx = x;
      ly = y;
    }
  }
  kept[m++] = to;
  // Douglas–Peucker over the radially kept points.
  keep.fill(0, 0, m);
  keep[0] = 1;
  keep[m - 1] = 1;
  let sp = 0;
  stack[sp++] = 0;
  stack[sp++] = m - 1;
  while (sp > 0) {
    const hi = atIndex(stack, --sp);
    const lo = atIndex(stack, --sp);
    const a = atIndex(kept, lo);
    const b = atIndex(kept, hi);
    const ax = atIndex(coords, 2 * a);
    const ay = atIndex(coords, 2 * a + 1);
    const bx = atIndex(coords, 2 * b);
    const by = atIndex(coords, 2 * b + 1);
    let worst = -1;
    let at = -1;
    for (let j = lo + 1; j < hi; j++) {
      const p = atIndex(kept, j);
      const d = segDist2(atIndex(coords, 2 * p), atIndex(coords, 2 * p + 1), ax, ay, bx, by);
      if (d > worst) {
        worst = d;
        at = j;
      }
    }
    if (at >= 0 && worst > tol2) {
      keep[at] = 1;
      stack[sp++] = lo;
      stack[sp++] = at;
      stack[sp++] = at;
      stack[sp++] = hi;
    }
  }
  for (let j = 0; j < m; j++)
    if (keep[j] === 1) {
      const p = atIndex(kept, j);
      out.push(atIndex(coords, 2 * p), atIndex(coords, 2 * p + 1));
    }
}

/**
 * One store tile's chains of the drawn classes, simplified for a zoom (the
 * street worker caches it per tile and zoom, and never hands these arrays
 * out: answers are copied from them). Chain i is points starts[i] ..
 * starts[i + 1] − 1 of `coords`; its draw class is CLASS_ORDER[cls[i]] and
 * its full line's µdeg box is box[4i .. 4i + 3] (west, south, east, north).
 */
export interface SimplifiedTile {
  index: number;
  coords: Int32Array;
  starts: Uint32Array;
  cls: Uint8Array;
  box: Int32Array;
}

/** A simplified tile's heap bytes (cache accounting). */
export function simplifiedBytes(t: SimplifiedTile): number {
  return t.coords.byteLength + t.starts.byteLength + t.cls.byteLength + t.box.byteLength + 64;
}

/** A tile's chains whose draw class is in `want`, simplified at zoom z. */
export function simplifyTile(
  tile: TileGeometry,
  classes: readonly StreetClass[],
  z: number,
  want: readonly string[],
): SimplifiedTile {
  const drawIdx = classes.map(([cfcc, cls]) => {
    const d = drawClass(cls, cfcc);
    return want.includes(d) ? CLASS_ORDER.indexOf(d) : -1;
  });
  const tol = toleranceMicro(z);
  const n = tile.classIdx.length;
  const out: number[] = [];
  const starts: number[] = [];
  const cls: number[] = [];
  const box: number[] = [];
  const c = tile.coords;
  for (let i = 0; i < n; i++) {
    const d = drawIdx[atIndex(tile.classIdx, i)] ?? -1;
    if (d < 0) continue;
    const a = atIndex(tile.starts, i);
    const b = atIndex(tile.starts, i + 1) - 1;
    if (b <= a) continue;
    let w = Infinity;
    let s = Infinity;
    let e = -Infinity;
    let nn = -Infinity;
    for (let p = a; p <= b; p++) {
      const x = atIndex(c, 2 * p);
      const y = atIndex(c, 2 * p + 1);
      if (x < w) w = x;
      if (x > e) e = x;
      if (y < s) s = y;
      if (y > nn) nn = y;
    }
    starts.push(out.length / 2);
    simplifyChain(c, a, b, tol, out);
    cls.push(d);
    box.push(w, s, e, nn);
  }
  starts.push(out.length / 2);
  return {
    index: tile.index,
    coords: Int32Array.from(out),
    starts: Uint32Array.from(starts),
    cls: Uint8Array.from(cls),
    box: Int32Array.from(box),
  };
}

/**
 * Simplified tiles → one batch per class of `want`, in `want` order (empty
 * classes left out), copied into fresh arrays the caller may transfer. With
 * `box` ([west, south, east, north], µdeg), only chains whose box meets it.
 */
export function assembleBatches(
  tiles: readonly SimplifiedTile[],
  want: readonly string[],
  box?: readonly [number, number, number, number],
): LineBatch[] {
  const out: LineBatch[] = [];
  for (const k of want) {
    const ci = CLASS_ORDER.indexOf(k as LineClass);
    if (ci < 0) continue;
    let points = 0;
    let lines = 0;
    const meets = (t: SimplifiedTile, i: number): boolean =>
      atIndex(t.cls, i) === ci &&
      (!box ||
        (atIndex(t.box, 4 * i) <= box[2] &&
          atIndex(t.box, 4 * i + 2) >= box[0] &&
          atIndex(t.box, 4 * i + 1) <= box[3] &&
          atIndex(t.box, 4 * i + 3) >= box[1]));
    for (const t of tiles)
      for (let i = 0; i < t.cls.length; i++)
        if (meets(t, i)) {
          lines++;
          points += atIndex(t.starts, i + 1) - atIndex(t.starts, i);
        }
    if (!lines) continue;
    const coords = new Int32Array(points * 2);
    const starts = new Uint32Array(lines + 1);
    let at = 0;
    let li = 0;
    for (const t of tiles)
      for (let i = 0; i < t.cls.length; i++) {
        if (!meets(t, i)) continue;
        const a = atIndex(t.starts, i);
        const b = atIndex(t.starts, i + 1);
        starts[li++] = at;
        coords.set(t.coords.subarray(2 * a, 2 * b), 2 * at);
        at += b - a;
      }
    starts[lines] = at;
    out.push({ cls: k as LineClass, coords, starts });
  }
  return out;
}

/** Store tiles → batches of `want`'s classes, each chain simplified for zoom z, classed by `drawClass`. */
export function batchTiles(
  tiles: TileGeometry[],
  classes: readonly StreetClass[],
  z: number,
  want: readonly string[],
): LineBatch[] {
  return assembleBatches(
    tiles.map((t) => simplifyTile(t, classes, z, want)),
    want,
  );
}

/**
 * A batch's lines (µdeg) as screen pieces, appended to `out`: each line is
 * projected and cut where it leaves the screen grown by `mx`/`my` pixels, as
 * map-canvas.ts's roadPieces cuts a road. Appends one piece at a time, so no
 * call's argument count grows with the batch (a dense class is 10⁵+ pieces).
 */
export function appendBatchPieces(
  b: LineBatch,
  project: (lon: number, lat: number) => [number, number],
  W: number,
  H: number,
  mx: number,
  my: number,
  out: number[][],
): void {
  for (let i = 0; i + 1 < b.starts.length; i++) {
    const to = atIndex(b.starts, i + 1);
    let piece: number[] | null = null;
    for (let p = atIndex(b.starts, i); p < to; p++) {
      const [x, y] = project(atIndex(b.coords, 2 * p) / 1e6, atIndex(b.coords, 2 * p + 1) / 1e6);
      if (x < -mx || x > W + mx || y < -my || y > H + my) {
        piece = null;
        continue;
      }
      if (!piece) out.push((piece = []));
      piece.push(x, y);
    }
  }
}
