// lines.ts — routing/lines.bin ("ATN1"): each graph edge's line at two
// levels (`LINE_LEVELS`), grouped by the 1° cell of its midpoint. Overview
// drawing below z10 and a quick route preview read it; it is self-contained
// (plan ruling 9): each edge carries its own end points and draw class, so
// the street worker never opens graph.bin.
//
// Layout, little-endian:
//   0   the 12-byte v3 header (codec.ts)
//   12  u32 edges
//   16  u32 q of level 0, u32 q of level 1 (checked against LINE_LEVELS)
//   24  u64 directory offset, u32 directory length
//   36  u64 edge map offset, u32 edge map length
//   48  cell blocks, then the directory, then the edge map; each deflate-raw.
// Directory: uvarint cells, then per cell svarint Δcx, svarint Δcy (1° cell
//   indices, floor(µdeg / 1e6), from the previous cell, the first from 0),
//   uvarint offset, uvarint length, uvarint edges. Cells are sorted (cx, cy).
// Cell block, per edge in edge-index order: u8 draw class (P S A L O → 0..4),
//   then per level: uvarint point count, then each point as svarint Δ in q
//   units (the first from the cell's south-west corner). A point is the cell
//   centre of floor(µdeg / q): decoded `cell × q + q / 2`. Both end points
//   are kept, even when the line collapses into one q cell.
// Edge map, per edge: svarint Δcell (from the previous edge's), uvarint
//   index in its cell.
//
// The midpoint is the centre of the full line's bounding box. Headless: no
// DOM, no node: imports; readers inflate with DecompressionStream.

import { atIndex } from "../must.ts";
import { drawClass } from "./classes.ts";
import {
  ByteReader,
  ByteWriter,
  inflateRaw,
  readStreetHeader,
  writeStreetHeader,
  type Deflate,
} from "./codec.ts";
import type { TigerGraph } from "./format.ts";
import { douglasPeucker } from "./simplify.ts";

export const LINES_MAGIC = "ATN1";
export const LINES_FILE = "lines.bin";
/** Level 0: Douglas–Peucker 100 m at q = 200 µdeg; level 1: 20 m at q = 50. */
export const LINE_LEVELS = [
  { meters: 100, q: 200 },
  { meters: 20, q: 50 },
] as const;
export const LINES_HEADER_BYTES = 48;

const CELL_MICRO = 1_000_000;
const CLASSES = ["P", "S", "A", "L", "O"] as const;
export type LineClass = (typeof CLASSES)[number];

/** One class's lines from `inBox`: µdeg (lon, lat) pairs; line i is points starts[i] .. starts[i + 1]. */
export interface LineBatch {
  cls: LineClass;
  coords: Int32Array;
  starts: Uint32Array;
}

export interface LinesReader {
  /** Lines of `classes` in every cell meeting `box` ([west, south, east, north], µdeg), one batch per class in `classes` order (empty classes left out). */
  inBox(
    box: [number, number, number, number],
    level: 0 | 1,
    classes: readonly string[],
  ): Promise<LineBatch[]>;
  /** One edge's line, µdeg. */
  edgeLine(edge: number, level: 0 | 1): Promise<[number, number][]>;
}

function levelPoints(pts: [number, number][], meters: number, q: number): [number, number][] {
  const dp = douglasPeucker(pts, meters);
  const cells = dp.map((p): [number, number] => [Math.floor(p[0] / q), Math.floor(p[1] / q)]);
  const last = cells.length - 1;
  const out: [number, number][] = [atIndex(cells, 0)];
  for (let i = 1; i < last; i++) {
    const c = atIndex(cells, i);
    const prev = atIndex(out, out.length - 1);
    if (c[0] !== prev[0] || c[1] !== prev[1]) out.push(c);
  }
  if (out.length > 1) {
    const tail = atIndex(out, out.length - 1);
    const end = atIndex(cells, last);
    if (tail[0] === end[0] && tail[1] === end[1]) out.pop();
  }
  out.push(atIndex(cells, last));
  return out;
}

function putU64(v: DataView, at: number, n: number): void {
  v.setUint32(at, n % 2 ** 32, true);
  v.setUint32(at + 4, Math.floor(n / 2 ** 32), true);
}

function getU64(v: DataView, at: number): number {
  return v.getUint32(at, true) + v.getUint32(at + 4, true) * 2 ** 32;
}

/** lines.bin's bytes. `line(e)` is edge e's full line A → B, µdeg, at least two points. */
export function encodeLines(
  g: TigerGraph,
  line: (edge: number) => [number, number][],
  deflate: Deflate,
): Uint8Array {
  const F = LINES_FILE;
  const m = g.edgeA.length;
  // Each edge's record goes straight into its cell's writer: only the
  // encoded bytes are held, never every edge's full line.
  interface Cell {
    cx: number;
    cy: number;
    edges: number;
    w: ByteWriter;
  }
  const cells = new Map<string, Cell>();
  const cellAt: Cell[] = [];
  const indexOf = new Uint32Array(m);
  for (let e = 0; e < m; e++) {
    const pts = line(e);
    if (pts.length < 2) throw new Error(`${F}: edge ${String(e)} has ${String(pts.length)} points`);
    let w = Infinity;
    let s = Infinity;
    let ea = -Infinity;
    let n = -Infinity;
    for (const [x, y] of pts) {
      if (!Number.isInteger(x) || !Number.isInteger(y))
        throw new Error(`${F}: edge ${String(e)} has a point off the µdeg grid`);
      w = Math.min(w, x);
      s = Math.min(s, y);
      ea = Math.max(ea, x);
      n = Math.max(n, y);
    }
    const cx = Math.floor((w + ea) / 2 / CELL_MICRO);
    const cy = Math.floor((s + n) / 2 / CELL_MICRO);
    const key = `${String(cx)},${String(cy)}`;
    let c = cells.get(key);
    if (!c) {
      c = { cx, cy, edges: 0, w: new ByteWriter() };
      cells.set(key, c);
    }
    cellAt.push(c);
    indexOf[e] = c.edges++;
    const road = atIndex(g.roads, atIndex(g.edgeRoad, e));
    c.w.u8(CLASSES.indexOf(drawClass(road.cls, "")));
    for (const { meters, q } of LINE_LEVELS) {
      const lp = levelPoints(pts, meters, q);
      c.w.uvarint(lp.length);
      let px = (cx * CELL_MICRO) / q;
      let py = (cy * CELL_MICRO) / q;
      for (const [x, y] of lp) {
        c.w.svarint(x - px).svarint(y - py);
        px = x;
        py = y;
      }
    }
  }
  const sorted = [...cells.values()].sort((a, b) => a.cx - b.cx || a.cy - b.cy);
  const rank = new Map(sorted.map((c, i) => [c, i]));
  const cellOf = Int32Array.from(cellAt, (c) => rank.get(c) ?? -1);
  const blocks = sorted.map((c) => deflate(c.w.finish()));

  const dir = new ByteWriter().uvarint(sorted.length);
  let off = LINES_HEADER_BYTES;
  let pcx = 0;
  let pcy = 0;
  sorted.forEach((c, ci) => {
    const len = atIndex(blocks, ci).length;
    dir
      .svarint(c.cx - pcx)
      .svarint(c.cy - pcy)
      .uvarint(off)
      .uvarint(len)
      .uvarint(c.edges);
    pcx = c.cx;
    pcy = c.cy;
    off += len;
  });
  const dirBlock = deflate(dir.finish());
  const map = new ByteWriter();
  let pc = 0;
  for (let e = 0; e < m; e++) {
    map.svarint(atIndex(cellOf, e) - pc).uvarint(atIndex(indexOf, e));
    pc = atIndex(cellOf, e);
  }
  const mapBlock = deflate(map.finish());

  const dirOffset = off;
  const mapOffset = dirOffset + dirBlock.length;
  const out = new Uint8Array(mapOffset + mapBlock.length);
  out.set(writeStreetHeader(LINES_MAGIC), 0);
  const v = new DataView(out.buffer);
  v.setUint32(12, m, true);
  v.setUint32(16, LINE_LEVELS[0].q, true);
  v.setUint32(20, LINE_LEVELS[1].q, true);
  putU64(v, 24, dirOffset);
  v.setUint32(32, dirBlock.length, true);
  putU64(v, 36, mapOffset);
  v.setUint32(44, mapBlock.length, true);
  let at = LINES_HEADER_BYTES;
  for (const b of blocks) {
    out.set(b, at);
    at += b.length;
  }
  out.set(dirBlock, dirOffset);
  out.set(mapBlock, mapOffset);
  return out;
}

async function readRange(
  blob: Blob,
  offset: number,
  length: number,
  what: string,
): Promise<Uint8Array> {
  if (offset + length > blob.size)
    throw new Error(
      `${what}: bytes ${String(offset)}..${String(offset + length)} are past the end (${String(blob.size)} bytes)`,
    );
  return new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
}

async function inflateNamed(src: Uint8Array, what: string): Promise<Uint8Array> {
  try {
    return await inflateRaw(src);
  } catch (e) {
    throw new Error(`${what}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
}

/** Run `fn` over a ByteReader; any fault is rethrown prefixed with `what`. */
function parseNamed<T>(raw: Uint8Array, what: string, fn: (r: ByteReader) => T): T {
  const r = new ByteReader(raw, what);
  let out: T;
  try {
    out = fn(r);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(msg.startsWith(what) ? msg : `${what}: ${msg}`, { cause: e });
  }
  if (!r.done) throw new Error(`${what}: trailing bytes`);
  return out;
}

interface DirCell {
  cx: number;
  cy: number;
  offset: number;
  length: number;
  edges: number;
}

/** A decoded cell: per edge, its class index and each level's points (µdeg, interleaved). */
interface DecodedCell {
  cls: Uint8Array;
  levels: [Int32Array[], Int32Array[]];
}

const cellName = (c: DirCell): string => `${LINES_FILE} cell ${String(c.cx)},${String(c.cy)}`;

function decodeCell(raw: Uint8Array, c: DirCell): DecodedCell {
  const what = cellName(c);
  return parseNamed(raw, what, (r) => {
    const cls = new Uint8Array(c.edges);
    const levels: [Int32Array[], Int32Array[]] = [[], []];
    for (let i = 0; i < c.edges; i++) {
      const k = r.u8();
      if (k >= CLASSES.length) throw new Error(`${what} edge ${String(i)}: class ${String(k)}`);
      cls[i] = k;
      LINE_LEVELS.forEach(({ q }, level) => {
        const count = r.uvarint();
        if (count < 2 || count > raw.length)
          throw new Error(`${what} edge ${String(i)}: ${String(count)} points`);
        const pts = new Int32Array(2 * count);
        let x = (c.cx * CELL_MICRO) / q;
        let y = (c.cy * CELL_MICRO) / q;
        for (let p = 0; p < count; p++) {
          x += r.svarint();
          y += r.svarint();
          pts[2 * p] = x * q + q / 2;
          pts[2 * p + 1] = y * q + q / 2;
        }
        levels[level as 0 | 1].push(pts);
      });
    }
    return { cls, levels };
  });
}

const CELL_CACHE = 16;

/** Open a lines.bin: reads the header, the directory and the edge map once. */
export async function openLines(blob: Blob): Promise<LinesReader> {
  const F = LINES_FILE;
  const head = await readRange(blob, 0, Math.min(LINES_HEADER_BYTES, blob.size), F);
  if (head.length < LINES_HEADER_BYTES) throw new Error(`${F}: truncated header`);
  readStreetHeader(head, LINES_MAGIC, F);
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const m = v.getUint32(12, true);
  for (const level of [0, 1] as const) {
    const q = v.getUint32(16 + 4 * level, true);
    if (q !== LINE_LEVELS[level].q)
      throw new Error(
        `${F}: level ${String(level)} q ${String(q)} is not ${String(LINE_LEVELS[level].q)}`,
      );
  }
  const dirOffset = getU64(v, 24);
  const dirLen = v.getUint32(32, true);
  const mapOffset = getU64(v, 36);
  const mapLen = v.getUint32(44, true);
  const dirWhat = `${F} directory`;
  const mapWhat = `${F} edge map`;
  const dirRaw = await inflateNamed(await readRange(blob, dirOffset, dirLen, dirWhat), dirWhat);
  const dir = parseNamed(dirRaw, dirWhat, (r) => {
    const count = r.uvarint();
    if (count > dirRaw.length) throw new Error(`${dirWhat}: ${String(count)} cells`);
    const out: DirCell[] = [];
    let cx = 0;
    let cy = 0;
    let end = LINES_HEADER_BYTES;
    for (let i = 0; i < count; i++) {
      cx += r.svarint();
      cy += r.svarint();
      const c: DirCell = { cx, cy, offset: r.uvarint(), length: r.uvarint(), edges: r.uvarint() };
      const what = cellName(c);
      if (i > 0) {
        const p = atIndex(out, i - 1);
        if (cx < p.cx || (cx === p.cx && cy <= p.cy))
          throw new Error(`${what}: cells are not sorted`);
      }
      if (c.offset < end) throw new Error(`${what}: block overlaps the one before`);
      if (c.offset + c.length > dirOffset || c.offset + c.length > blob.size)
        throw new Error(
          `${what}: block ${String(c.offset)}..${String(c.offset + c.length)} is past the end (${String(Math.min(dirOffset, blob.size))} bytes)`,
        );
      end = c.offset + c.length;
      out.push(c);
    }
    return out;
  });
  const mapRaw = await inflateNamed(await readRange(blob, mapOffset, mapLen, mapWhat), mapWhat);
  // Every edge takes at least two bytes of the map: refuse a header count
  // the map cannot hold before allocating for it.
  if (2 * m > mapRaw.length)
    throw new Error(`${mapWhat}: ${String(m)} edges in ${String(mapRaw.length)} bytes`);
  const cellOf = new Uint32Array(m);
  const indexOf = new Uint32Array(m);
  parseNamed(mapRaw, mapWhat, (r) => {
    let c = 0;
    for (let e = 0; e < m; e++) {
      c += r.svarint();
      const i = r.uvarint();
      const cell = dir[c];
      if (!cell || i >= cell.edges)
        throw new Error(`${mapWhat}: edge ${String(e)} names cell ${String(c)} index ${String(i)}`);
      cellOf[e] = c;
      indexOf[e] = i;
    }
  });

  // A small LRU of decoded cells (Map keeps insertion order).
  const cache = new Map<number, Promise<DecodedCell>>();
  const cell = (ci: number): Promise<DecodedCell> => {
    const hit = cache.get(ci);
    if (hit) {
      cache.delete(ci);
      cache.set(ci, hit);
      return hit;
    }
    const c = atIndex(dir, ci);
    const p = readRange(blob, c.offset, c.length, cellName(c))
      .then((b) => inflateNamed(b, cellName(c)))
      .then((raw) => decodeCell(raw, c));
    p.catch(() => cache.delete(ci));
    cache.set(ci, p);
    if (cache.size > CELL_CACHE) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    return p;
  };

  return {
    async inBox(box, level, classes) {
      const [w, s, e, n] = box;
      const want = new Set(classes);
      const hits: number[] = [];
      dir.forEach((c, ci) => {
        const cw = c.cx * CELL_MICRO;
        const cs = c.cy * CELL_MICRO;
        if (cw <= e && cw + CELL_MICRO >= w && cs <= n && cs + CELL_MICRO >= s) hits.push(ci);
      });
      const decoded = await Promise.all(hits.map(cell));
      const byClass = new Map<string, Int32Array[]>();
      for (const d of decoded)
        d.levels[level].forEach((pts, i) => {
          const k = atIndex(CLASSES, atIndex(d.cls, i));
          if (!want.has(k)) return;
          let list = byClass.get(k);
          if (!list) {
            list = [];
            byClass.set(k, list);
          }
          list.push(pts);
        });
      const out: LineBatch[] = [];
      for (const k of classes) {
        const list = byClass.get(k);
        if (!list) continue;
        byClass.delete(k);
        let total = 0;
        for (const l of list) total += l.length;
        const coords = new Int32Array(total);
        const starts = new Uint32Array(list.length + 1);
        let at = 0;
        list.forEach((l, i) => {
          starts[i] = at / 2;
          coords.set(l, at);
          at += l.length;
        });
        starts[list.length] = at / 2;
        out.push({ cls: k as LineClass, coords, starts });
      }
      return out;
    },
    async edgeLine(edge, level) {
      if (!Number.isInteger(edge) || edge < 0 || edge >= m)
        throw new RangeError(`${F}: edge ${String(edge)} is not one of ${String(m)}`);
      const d = await cell(atIndex(cellOf, edge));
      const pts = atIndex(d.levels[level], atIndex(indexOf, edge));
      const out: [number, number][] = [];
      for (let i = 0; i < pts.length; i += 2) out.push([atIndex(pts, i), atIndex(pts, i + 1)]);
      return out;
    },
  };
}
