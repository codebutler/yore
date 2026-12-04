// street-draw.ts — what a street disc's map draws at a zoom, and the
// on-the-fly simplification of its store tiles. Pure and headless: the
// street worker (street-worker.ts) runs it; tests call it directly.
//
// Below z10 the map draws lines.bin's overview levels (drawPlan); from z10
// the store's tiles, each chain simplified for the zoom: a radial-distance
// pass, then Douglas–Peucker, at 0.5 px of the integer zoom. A chain's
// first and last points are always kept, so lines still meet.
//
// Distances use the current map projection. The latitude step in longitude
// µdeg is scaled by the reciprocal of the regional longitude factor, so
// the tolerance is the same half pixel in both directions.

import { US_LONGITUDE_SCALE } from "./projection.ts";
import { atIndex } from "./must.ts";
import { drawClass } from "./tiger/classes.ts";
import { ROAD_MINZOOM } from "./tiger/draw-zoom.ts";
import type { LineBatch, LineClass } from "./tiger/lines.ts";
import type { StreetClass, TileGeometry } from "./tiger/streets.ts";

/** The classes in draw-plan order (ROAD_MINZOOM's key order). */
const CLASS_ORDER: readonly LineClass[] = ["P", "S", "A", "L", "O"];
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

function segDist2(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  latWeight: number,
): number {
  const dx = bx - ax;
  const dy = (by - ay) * latWeight;
  const qx = px - ax;
  const qy = (py - ay) * latWeight;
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
  latWeight = 1 / US_LONGITUDE_SCALE,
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
    const dy = (y - ly) * latWeight;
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
      const d = segDist2(
        atIndex(coords, 2 * p),
        atIndex(coords, 2 * p + 1),
        ax,
        ay,
        bx,
        by,
        latWeight,
      );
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

/** Whether the points `out[from..]` (µdeg pairs) all lie within `tol` of
 *  the first. Asked of a whole merged polyline (mergeLines), never of one
 *  edge: an isolated speck within half a pixel is under any road's round
 *  cap, so it is not drawn. */
function collapsed(out: readonly number[], from: number, tol: number, latWeight: number): boolean {
  const x0 = atIndex(out, from);
  const y0 = atIndex(out, from + 1);
  const tol2 = tol * tol;
  for (let i = from + 2; i + 1 < out.length; i += 2) {
    const dx = atIndex(out, i) - x0;
    const dy = (atIndex(out, i + 1) - y0) * latWeight;
    if (dx * dx + dy * dy > tol2) return false;
  }
  return true;
}

/** Lines as µdeg points: line i is points starts[i] .. starts[i + 1] − 1. */
export interface LineSet {
  coords: Int32Array;
  starts: Uint32Array;
}

/** A 32-bit hash of a point (open addressing in mergeLines). */
const pointHash = (x: number, y: number): number =>
  (Math.imul(x, 0x9e3779b1) ^ Math.imul(y ^ (y >>> 16), 0x85ebca6b)) >>> 0;

/**
 * Lines joined end to end into polylines: from each shared end point a walk
 * goes on along any line not yet taken, so a road that the source splits at
 * every intersection (a graph edge, a TIGER chain) comes back as a few long
 * polylines. Every input point is kept, in order; a joint's shared point
 * appears once. Walks start at end points that do not join exactly two
 * lines (road ends and intersections), then loops are taken whole.
 *
 * Simplified alone, each short piece keeps both its ends and is stroked as
 * a separate subpath with two round caps; joined first, a straight street
 * of twenty blocks is two points. Pure.
 */
export function mergeLines(set: LineSet): LineSet {
  const { coords, starts } = set;
  const n = Math.max(0, starts.length - 1);
  // End points → node ids (open addressing over the points' hash).
  let size = 16;
  while (size < n * 4) size *= 2;
  const slotX = new Int32Array(size);
  const slotY = new Int32Array(size);
  const slotNode = new Int32Array(size).fill(-1);
  let nodes = 0;
  const node = (x: number, y: number): number => {
    let h = pointHash(x, y) & (size - 1);
    for (;;) {
      const at = atIndex(slotNode, h);
      if (at < 0) {
        slotX[h] = x;
        slotY[h] = y;
        slotNode[h] = nodes;
        return nodes++;
      }
      if (atIndex(slotX, h) === x && atIndex(slotY, h) === y) return at;
      h = (h + 1) & (size - 1);
    }
  };
  const ends = new Int32Array(2 * n);
  for (let i = 0; i < n; i++) {
    const a = atIndex(starts, i);
    const b = atIndex(starts, i + 1) - 1;
    if (b < a) {
      ends[2 * i] = -1;
      ends[2 * i + 1] = -1;
      continue;
    }
    ends[2 * i] = node(atIndex(coords, 2 * a), atIndex(coords, 2 * a + 1));
    ends[2 * i + 1] = node(atIndex(coords, 2 * b), atIndex(coords, 2 * b + 1));
  }
  // Each node's line ends (CSR): entry = 2·line + (0 start, 1 end).
  const degree = new Int32Array(nodes + 1);
  for (const e of ends) if (e >= 0) degree[e + 1] = atIndex(degree, e + 1) + 1;
  for (let k = 0; k < nodes; k++) degree[k + 1] = atIndex(degree, k + 1) + atIndex(degree, k);
  const fillAt = degree.slice(0, nodes);
  const adj = new Int32Array(atIndex(degree, nodes));
  for (let j = 0; j < 2 * n; j++) {
    const e = atIndex(ends, j);
    if (e < 0) continue;
    adj[atIndex(fillAt, e)] = j;
    fillAt[e] = atIndex(fillAt, e) + 1;
  }
  const cursor = degree.slice(0, nodes);
  const used = new Uint8Array(n);
  const out: number[] = [];
  const outStarts: number[] = [];
  const append = (line: number, reverse: boolean, skipFirst: boolean): void => {
    const a = atIndex(starts, line);
    const b = atIndex(starts, line + 1) - 1;
    if (reverse) {
      for (let p = skipFirst ? b - 1 : b; p >= a; p--)
        out.push(atIndex(coords, 2 * p), atIndex(coords, 2 * p + 1));
    } else {
      for (let p = skipFirst ? a + 1 : a; p <= b; p++)
        out.push(atIndex(coords, 2 * p), atIndex(coords, 2 * p + 1));
    }
  };
  // The next line not yet taken at node k, as its entry; −1 when none.
  const next = (k: number): number => {
    const end = atIndex(degree, k + 1);
    let c = atIndex(cursor, k);
    while (c < end && atIndex(used, atIndex(adj, c) >> 1) === 1) c++;
    cursor[k] = c;
    return c < end ? atIndex(adj, c) : -1;
  };
  const walk = (from: number): void => {
    outStarts.push(out.length / 2);
    let k = from;
    let first = true;
    for (let entry = next(k); entry >= 0; entry = next(k)) {
      const line = entry >> 1;
      used[line] = 1;
      const reverse = (entry & 1) === 1;
      append(line, reverse, !first);
      first = false;
      k = atIndex(ends, 2 * line + (reverse ? 0 : 1));
    }
  };
  for (let k = 0; k < nodes; k++) {
    if (atIndex(degree, k + 1) - atIndex(degree, k) === 2) continue;
    while (next(k) >= 0) walk(k);
  }
  for (let i = 0; i < n; i++) if (!used[i] && atIndex(ends, 2 * i) >= 0) walk(atIndex(ends, 2 * i));
  outStarts.push(out.length / 2);
  return { coords: Int32Array.from(out), starts: Uint32Array.from(outStarts) };
}

/** Lines merged (mergeLines) then simplified at `tol` µdeg, isolated specks left out. */
function mergeAndSimplify(
  set: LineSet,
  tol: number,
  out: number[],
  outStarts: number[],
  latWeight: number,
): void {
  const merged = mergeLines(set);
  for (let i = 0; i + 1 < merged.starts.length; i++) {
    const a = atIndex(merged.starts, i);
    const e = atIndex(merged.starts, i + 1) - 1;
    if (e < a) continue;
    const at = out.length;
    simplifyChain(merged.coords, a, e, tol, out, latWeight);
    if (collapsed(out, at, tol, latWeight)) out.length = at;
    else outStarts.push(at / 2);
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
  factor = US_LONGITUDE_SCALE,
): SimplifiedTile {
  const drawIdx = classes.map(([cfcc, cls]) => {
    const d = drawClass(cls, cfcc);
    return want.includes(d) ? CLASS_ORDER.indexOf(d) : -1;
  });
  const tol = toleranceMicro(z);
  const n = tile.classIdx.length;
  const c = tile.coords;
  // Each drawn class's chains, merged end to end and simplified together.
  const byClass: number[][] = CLASS_ORDER.map(() => []);
  for (let i = 0; i < n; i++) {
    const d = drawIdx[atIndex(tile.classIdx, i)] ?? -1;
    if (d < 0) continue;
    if (atIndex(tile.starts, i + 1) - 1 <= atIndex(tile.starts, i)) continue;
    atIndex(byClass, d).push(i);
  }
  const sets: [number, LineSet][] = [];
  byClass.forEach((chains, d) => {
    if (!chains.length) return;
    let points = 0;
    for (const i of chains) points += atIndex(tile.starts, i + 1) - atIndex(tile.starts, i);
    const coords = new Int32Array(points * 2);
    const setStarts = new Uint32Array(chains.length + 1);
    let at = 0;
    chains.forEach((i, k) => {
      const a = atIndex(tile.starts, i);
      const b = atIndex(tile.starts, i + 1);
      setStarts[k] = at;
      coords.set(c.subarray(2 * a, 2 * b), 2 * at);
      at += b - a;
    });
    setStarts[chains.length] = at;
    sets.push([d, { coords, starts: setStarts }]);
  });
  return simplifiedFrom(tile.index, sets, tol, factor);
}

/**
 * One lines.bin cell's lines (`LinesReader.cellLines`, every line of the
 * drawn classes, no box) drawn at zoom z, as a store tile is: joined end
 * to end and simplified at half a pixel. A cell's answer depends on the
 * cell and the zoom only, never on the view's box, so a road draws the
 * same in every answer (a box-cut set joined differently would move a
 * road by up to half a pixel from one rebuild to the next), and the
 * street worker keeps it per cell, level and zoom.
 */
export function simplifyCell(
  index: number,
  batches: readonly LineBatch[],
  z: number,
  factor = US_LONGITUDE_SCALE,
): SimplifiedTile {
  const sets: [number, LineSet][] = [];
  for (const b of batches) {
    const d = CLASS_ORDER.indexOf(b.cls);
    if (d >= 0) sets.push([d, b]);
  }
  return simplifiedFrom(index, sets, toleranceMicro(z), factor);
}

/** Each class's lines (draw-class index, lines) merged and simplified at
 *  `tol` into one SimplifiedTile, each line's box that of its drawn points. */
function simplifiedFrom(
  index: number,
  sets: readonly (readonly [number, LineSet])[],
  tol: number,
  factor: number,
): SimplifiedTile {
  const out: number[] = [];
  const starts: number[] = [];
  const cls: number[] = [];
  const box: number[] = [];
  for (const [d, set] of sets) {
    const from = starts.length;
    mergeAndSimplify(set, tol, out, starts, 1 / factor);
    for (let k = from; k < starts.length; k++) {
      cls.push(d);
      const p0 = 2 * atIndex(starts, k);
      const p1 = k + 1 < starts.length ? 2 * atIndex(starts, k + 1) : out.length;
      let w = Infinity;
      let so = Infinity;
      let e = -Infinity;
      let no = -Infinity;
      for (let p = p0; p < p1; p += 2) {
        const x = atIndex(out, p);
        const y = atIndex(out, p + 1);
        if (x < w) w = x;
        if (x > e) e = x;
        if (y < so) so = y;
        if (y > no) no = y;
      }
      box.push(w, so, e, no);
    }
  }
  starts.push(out.length / 2);
  return {
    index,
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

/** Screen pieces in one flat list: piece i is points starts[i] ..
 *  starts[i + 1] − 1 of `xy` (x, y pairs); `starts` ends with the count. */
export interface FlatPieces {
  xy: number[];
  starts: number[];
}

/**
 * A batch's lines (µdeg) as screen pieces appended to `out`: the runs of
 * segments that meet the screen grown by `mx`/`my` pixels, as map-canvas.ts's
 * roadPieces cuts a road, projected by x = µlon·ax + bx, y = µlat·ay + by. One flat list
 * and no array per point or piece: a dense view is 10⁵ pieces of 10⁶
 * points, which as arrays cost the page a long task to build and another to
 * post. A piece of one point draws nothing and is left out. Call
 * `endPieces(out)` once every batch is in.
 */
export function appendBatchFlat(
  b: LineBatch,
  ax: number,
  bx: number,
  ay: number,
  by: number,
  W: number,
  H: number,
  mx: number,
  my: number,
  out: FlatPieces,
): void {
  const { xy, starts } = out;
  const c = b.coords;
  const x0 = -mx;
  const x1 = W + mx;
  const y0 = -my;
  const y1 = H + my;
  for (let i = 0; i + 1 < b.starts.length; i++) {
    const from = atIndex(b.starts, i);
    const to = atIndex(b.starts, i + 1);
    // Points in the open piece (0: none open).
    let open = 0;
    let px = 0;
    let py = 0;
    for (let p = from; p < to; p++) {
      const x = atIndex(c, 2 * p) * ax + bx;
      const y = atIndex(c, 2 * p + 1) * ay + by;
      // A segment is kept, both its ends, while its box meets the screen's
      // grown box: one that only passes through it is still drawn there
      // (the map worker cuts what it is given to its frame, clip-line.ts).
      if (p > from) {
        const meets =
          Math.max(px, x) >= x0 &&
          Math.min(px, x) <= x1 &&
          Math.max(py, y) >= y0 &&
          Math.min(py, y) <= y1;
        if (meets) {
          if (!open) {
            starts.push(xy.length / 2);
            xy.push(px, py);
            open = 1;
          }
          xy.push(x, y);
          open++;
        } else open = 0;
      }
      px = x;
      py = y;
    }
  }
}

/** Closes a FlatPieces list: its `starts` gets the point count at the end. */
export function endPieces(out: FlatPieces): FlatPieces {
  out.starts.push(out.xy.length / 2);
  return out;
}
