// The history disc's shared vocabulary: what a dated line is and what a
// former place is, history.bin's codec, the year rule and the zoom plan.
// Pure and headless, no node: imports (the builder, the history worker and
// the page all import it).

import { atIndex } from "../must.ts";
import {
  ByteWriter,
  getU64,
  inflateNamed,
  levelPoints,
  parseNamed,
  putU64,
  readRange,
  readStreetHeader,
  writeStreetHeader,
  type ByteReader,
  type Deflate,
} from "../tiger/codec.ts";
import { promiseLru } from "../tiger/promise-lru.ts";

export type HistoryLayer = "rail" | "canal" | "steamboat" | "county" | "interstate";
/** That order is the layer byte, 0..4, in history.bin. */
export const HISTORY_LAYERS: readonly HistoryLayer[] = [
  "rail",
  "canal",
  "steamboat",
  "county",
  "interstate",
];
/** "Never drawn solid" (an Interstate that was only ever under construction). */
export const NEVER = 9999;

/**
 * One line of one layer, drawn while `from ≤ year < until` (null = unbounded:
 * `from` null is undated, drawn always; `until` null is still there).
 * `building` is the year construction began, for dashed under-construction
 * segments. Points are integer microdegrees, at least two.
 */
export interface HistoryFeature {
  layer: HistoryLayer;
  from: number | null;
  until: number | null;
  building: number | null;
  line: [number, number][];
}

/** A GNIS former place (a feature the USGS marks historical) with coordinates. */
export interface FormerPlace {
  id: number;
  name: string;
  cls: string;
  state: string;
  county: string;
  lon: number;
  lat: number;
  desc: string | null;
}

// ── history.bin ("ATH1") ────────────────────────────────────────────────
//
// Every dated line of every layer at three levels (`HISTORY_LEVELS`), grouped
// by the 1° cell of its bounding box's centre, as lines.bin is.
//
// Layout, little-endian:
//   0   the 12-byte v3 header (tiger/codec.ts)
//   12  u32 features
//   16  u32 q of levels 0, 1 and 2 (checked against HISTORY_LEVELS)
//   28  u64 directory offset, u32 directory length
//   40  cell blocks back to back, then the directory (the file's last bytes);
//       each deflate-raw.
// Directory: uvarint cells, then per cell svarint Δcx, svarint Δcy (1° cell
//   indices from the previous cell, the first from 0), uvarint offset,
//   uvarint length, uvarint features, u8 layer mask (bit i = HISTORY_LAYERS[i]),
//   then the extent: svarint west and south from the cell's south-west
//   corner, uvarint width and height (µdeg). The extent covers every
//   feature's full line and every stored point, so `inBox` finds a long line
//   filed in a cell outside the box. Cells are sorted (cx, cy).
// Cell block, per feature: u8 layer index, uvarint from, until and building
//   (0 none, else year − 1500), then per level: uvarint point count and each
//   point as svarint Δ in q units, the first from the cell's south-west
//   corner. A point is the centre of q cell floor(µdeg / q); both end points
//   are kept at every level. A cell's features are in bytewise order of
//   their records, so the file does not depend on the input's order.

export const HISTORY_MAGIC = "ATH1";
export const HISTORY_FILE = "history.bin";
/** Douglas–Peucker tolerance (m) and quantum (µdeg) of each level. */
export const HISTORY_LEVELS = [
  { meters: 1000, q: 1000 },
  { meters: 100, q: 200 },
  { meters: 20, q: 50 },
] as const;
export const HISTORY_HEADER_BYTES = 40;

const F = HISTORY_FILE;
const CELL_MICRO = 1_000_000;
const YEAR_BASE = 1500;
/** The fewest bytes a feature record can take: layer, three years, three levels of two one-byte points. */
const MIN_RECORD = 1 + 3 + 3 * (1 + 4);

/** One layer's lines from `inBox`; line i is points starts[i] .. starts[i + 1], its years at [i] (0 = none). */
export interface HistoryLines {
  layer: HistoryLayer;
  coords: Int32Array;
  starts: Uint32Array;
  from: Int16Array;
  until: Int16Array;
  building: Int16Array;
}

export interface HistoryReader {
  /**
   * Every line of `layers` whose stored points' bounding box meets `box`
   * ([west, south, east, north], µdeg), whichever cell it is filed in; one
   * batch per layer in `layers` order (empty ones left out), lines in cell
   * then record order. A cell whose layer mask meets none of `layers` is
   * never read.
   */
  inBox(
    box: [number, number, number, number],
    level: 0 | 1 | 2,
    layers: readonly HistoryLayer[],
  ): Promise<HistoryLines[]>;
  /** Cells decoded so far (cache misses), for a debug line's numbers. */
  cellsDecoded(): number;
  /**
   * The cells (directory indices, in directory order) whose extent meets
   * `box` (µdeg) and whose layer mask meets `layers`: what `inBox` reads.
   */
  cellsIn(box: [number, number, number, number], layers: readonly HistoryLayer[]): number[];
  /**
   * Every line of `layers` filed in cell `ci` at `level`, whatever box it
   * lies in: one batch per layer in `layers` order (empty ones left out),
   * lines in record order. Fresh arrays per call (a caller may transfer
   * them). With `cellsIn`, a caller can cache per cell.
   */
  cellLines(ci: number, level: 0 | 1 | 2, layers: readonly HistoryLayer[]): Promise<HistoryLines[]>;
}

/** A year's stored code: 0 for none, else year − 1500 (1501 ..= NEVER). */
function yearCode(y: number | null, field: string, what: string): number {
  if (y === null) return 0;
  if (!Number.isInteger(y) || y <= YEAR_BASE || y > NEVER)
    throw new Error(
      `${what}: ${field} ${String(y)} is not a year ${String(YEAR_BASE + 1)}..${String(NEVER)}`,
    );
  return y - YEAR_BASE;
}

function readYear(r: ByteReader, field: string, what: string): number {
  const v = r.uvarint();
  if (v > NEVER - YEAR_BASE)
    throw new Error(`${what}: ${field} code ${String(v)} is past ${String(NEVER)}`);
  return v === 0 ? 0 : v + YEAR_BASE;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = atIndex(a, i) - atIndex(b, i);
    if (d !== 0) return d;
  }
  return a.length - b.length;
}

function layerIndex(layer: string, what: string): number {
  const i = (HISTORY_LAYERS as readonly string[]).indexOf(layer);
  if (i < 0)
    throw new RangeError(`${what}: layer ${layer} is not one of ${HISTORY_LAYERS.join(", ")}`);
  return i;
}

/**
 * Why history.bin cannot hold `f`, or null when it can: the encoder's own
 * per-feature checks (a known layer, years 1501..NEVER, at least two points
 * on the µdeg grid inside ±180°, ±90°, `until` after `from`, `building`
 * before `from`). The text follows "feature <n>" in the encoder's error, so a
 * build can skip and list what the encoder would refuse.
 */
export function historyFeatureProblem(f: HistoryFeature): string | null {
  if (!(HISTORY_LAYERS as readonly string[]).includes(f.layer))
    return `: layer ${f.layer} is not one of ${HISTORY_LAYERS.join(", ")}`;
  const pts = f.line;
  if (pts.length < 2) return ` has ${String(pts.length)} points`;
  for (const [x, y] of pts) {
    if (!Number.isInteger(x) || !Number.isInteger(y)) return " has a point off the µdeg grid";
    if (x < -180e6 || x > 180e6 || y < -90e6 || y > 90e6) return " has a point outside ±180°, ±90°";
  }
  for (const [field, y] of [
    ["from", f.from],
    ["until", f.until],
    ["building", f.building],
  ] as const)
    if (y !== null && (!Number.isInteger(y) || y <= YEAR_BASE || y > NEVER))
      return `: ${field} ${String(y)} is not a year ${String(YEAR_BASE + 1)}..${String(NEVER)}`;
  if (f.from !== null) {
    // NEVER is no year: a segment begun and given up has an until and no opening.
    if (f.until !== null && f.from !== NEVER && f.until <= f.from)
      return `: until ${String(f.until)} is not after from ${String(f.from)} (it never draws)`;
    if (f.building !== null && f.building >= f.from)
      return `: building ${String(f.building)} is not before from ${String(f.from)}`;
  }
  return null;
}

/** history.bin's bytes. The same features give the same bytes in any order. */
export function encodeHistory(features: Iterable<HistoryFeature>, deflate: Deflate): Uint8Array {
  interface Cell {
    cx: number;
    cy: number;
    mask: number;
    records: Uint8Array[];
    /** West, south, east, north, µdeg: every full line and stored point. */
    box: [number, number, number, number];
  }
  const cells = new Map<string, Cell>();
  let count = 0;
  for (const f of features) {
    const what = `${F}: feature ${String(count)}`;
    const li = layerIndex(f.layer, what);
    const problem = historyFeatureProblem(f);
    if (problem !== null) throw new Error(`${what}${problem}`);
    const pts = f.line;
    let w = Infinity;
    let s = Infinity;
    let e = -Infinity;
    let n = -Infinity;
    for (const [x, y] of pts) {
      w = Math.min(w, x);
      s = Math.min(s, y);
      e = Math.max(e, x);
      n = Math.max(n, y);
    }
    const rec = new ByteWriter()
      .u8(li)
      .uvarint(yearCode(f.from, "from", what))
      .uvarint(yearCode(f.until, "until", what))
      .uvarint(yearCode(f.building, "building", what));
    const cx = Math.floor((w + e) / 2 / CELL_MICRO);
    const cy = Math.floor((s + n) / 2 / CELL_MICRO);
    const key = `${String(cx)},${String(cy)}`;
    let c = cells.get(key);
    if (!c) {
      c = { cx, cy, mask: 0, records: [], box: [w, s, e, n] };
      cells.set(key, c);
    }
    const box = c.box;
    const grow = (x: number, y: number): void => {
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
    };
    grow(w, s);
    grow(e, n);
    for (const { meters, q } of HISTORY_LEVELS) {
      const lp = levelPoints(pts, meters, q);
      rec.uvarint(lp.length);
      let px = (cx * CELL_MICRO) / q;
      let py = (cy * CELL_MICRO) / q;
      for (const [x, y] of lp) {
        grow(x * q + q / 2, y * q + q / 2);
        rec.svarint(x - px).svarint(y - py);
        px = x;
        py = y;
      }
    }
    c.mask |= 1 << li;
    c.records.push(rec.finish());
    count++;
    if (count > 0xffff_ffff) throw new Error(`${F}: more than 2^32 − 1 features`);
  }
  const sorted = [...cells.values()].sort((a, b) => a.cx - b.cx || a.cy - b.cy);
  const blocks = sorted.map((c) => {
    c.records.sort(compareBytes);
    const w = new ByteWriter();
    for (const r of c.records) w.bytes(r);
    return deflate(w.finish());
  });

  const dir = new ByteWriter().uvarint(sorted.length);
  let off = HISTORY_HEADER_BYTES;
  let pcx = 0;
  let pcy = 0;
  sorted.forEach((c, ci) => {
    const len = atIndex(blocks, ci).length;
    dir
      .svarint(c.cx - pcx)
      .svarint(c.cy - pcy)
      .uvarint(off)
      .uvarint(len)
      .uvarint(c.records.length)
      .u8(c.mask)
      .svarint(c.box[0] - c.cx * CELL_MICRO)
      .svarint(c.box[1] - c.cy * CELL_MICRO)
      .uvarint(c.box[2] - c.box[0])
      .uvarint(c.box[3] - c.box[1]);
    pcx = c.cx;
    pcy = c.cy;
    off += len;
  });
  const dirBlock = deflate(dir.finish());
  const dirOffset = off;
  const out = new Uint8Array(dirOffset + dirBlock.length);
  out.set(writeStreetHeader(HISTORY_MAGIC), 0);
  const v = new DataView(out.buffer);
  v.setUint32(12, count, true);
  HISTORY_LEVELS.forEach(({ q }, i) => {
    v.setUint32(16 + 4 * i, q, true);
  });
  putU64(v, 28, dirOffset);
  v.setUint32(36, dirBlock.length, true);
  let at = HISTORY_HEADER_BYTES;
  for (const b of blocks) {
    out.set(b, at);
    at += b.length;
  }
  out.set(dirBlock, dirOffset);
  return out;
}

interface DirCell {
  cx: number;
  cy: number;
  offset: number;
  length: number;
  features: number;
  mask: number;
  /** West, south, east, north, µdeg. */
  box: [number, number, number, number];
}

/** A decoded cell: per feature, its layer index, years and each level's points (µdeg, interleaved). */
interface DecodedCell {
  layer: Uint8Array;
  from: Int16Array;
  until: Int16Array;
  building: Int16Array;
  levels: [Int32Array[], Int32Array[], Int32Array[]];
  /** Per level, per feature: west, south, east, north of its stored points. */
  boxes: [Int32Array, Int32Array, Int32Array];
}

const cellName = (c: DirCell): string => `${F} cell ${String(c.cx)},${String(c.cy)}`;

function decodeCell(raw: Uint8Array, c: DirCell): DecodedCell {
  const what = cellName(c);
  if (c.features * MIN_RECORD > raw.length)
    throw new Error(`${what}: ${String(c.features)} features in ${String(raw.length)} bytes`);
  return parseNamed(raw, what, F, (r) => {
    const n = c.features;
    const out: DecodedCell = {
      layer: new Uint8Array(n),
      from: new Int16Array(n),
      until: new Int16Array(n),
      building: new Int16Array(n),
      levels: [[], [], []],
      boxes: [new Int32Array(4 * n), new Int32Array(4 * n), new Int32Array(4 * n)],
    };
    let seen = 0;
    for (let i = 0; i < n; i++) {
      const fw = `${what} feature ${String(i)}`;
      const k = r.u8();
      if (k >= HISTORY_LAYERS.length) throw new Error(`${fw}: layer ${String(k)}`);
      out.layer[i] = k;
      seen |= 1 << k;
      out.from[i] = readYear(r, "from", fw);
      out.until[i] = readYear(r, "until", fw);
      out.building[i] = readYear(r, "building", fw);
      const from = atIndex(out.from, i);
      const until = atIndex(out.until, i);
      const building = atIndex(out.building, i);
      if (from !== 0 && from !== NEVER && until !== 0 && until <= from)
        throw new Error(`${fw}: until ${String(until)} is not after from ${String(from)}`);
      if (from !== 0 && building !== 0 && building >= from)
        throw new Error(`${fw}: building ${String(building)} is not before from ${String(from)}`);
      HISTORY_LEVELS.forEach(({ q }, level) => {
        const count = r.uvarint();
        if (count < 2 || 2 * count > raw.length) throw new Error(`${fw}: ${String(count)} points`);
        const pts = new Int32Array(2 * count);
        let x = (c.cx * CELL_MICRO) / q;
        let y = (c.cy * CELL_MICRO) / q;
        let bw = Infinity;
        let bs = Infinity;
        let be = -Infinity;
        let bn = -Infinity;
        for (let p = 0; p < count; p++) {
          x += r.svarint();
          y += r.svarint();
          const mx = x * q + q / 2;
          const my = y * q + q / 2;
          if (mx < c.box[0] || mx > c.box[2] || my < c.box[1] || my > c.box[3])
            throw new Error(`${fw}: a point lies outside the cell's extent`);
          pts[2 * p] = mx;
          pts[2 * p + 1] = my;
          bw = Math.min(bw, mx);
          bs = Math.min(bs, my);
          be = Math.max(be, mx);
          bn = Math.max(bn, my);
        }
        out.levels[level as 0 | 1 | 2].push(pts);
        out.boxes[level as 0 | 1 | 2].set([bw, bs, be, bn], 4 * i);
      });
    }
    if (seen !== c.mask)
      throw new Error(`${what}: layers seen ${String(seen)} are not the mask ${String(c.mask)}`);
    return out;
  });
}

/** Decoded cells kept, and their bytes (lines.ts's sizing: a national disc's every cell). */
export const HISTORY_CELL_CACHE = 2048;
export const HISTORY_CELL_CACHE_BYTES = 64_000_000;
/** Cells one `inBox` reads and inflates at once. */
export const HISTORY_DECODE_CONCURRENCY = 8;

/** Cache limits; the defaults are HISTORY_CELL_CACHE and HISTORY_CELL_CACHE_BYTES (tests shrink them). */
export interface HistoryOpenOptions {
  cacheCells?: number;
  cacheBytes?: number;
}

const decodedBytes = (d: DecodedCell): number => {
  let n = 7 * d.layer.byteLength + d.boxes[0].byteLength * 3 + 64;
  for (const level of d.levels) for (const pts of level) n += pts.byteLength + 16;
  return n;
};

/** Open a history.bin: reads the header and the directory once. */
export async function openHistory(
  blob: Blob,
  opts: HistoryOpenOptions = {},
): Promise<HistoryReader> {
  const head = await readRange(blob, 0, Math.min(HISTORY_HEADER_BYTES, blob.size), F);
  if (head.length < HISTORY_HEADER_BYTES) throw new Error(`${F}: truncated header`);
  const magic = String.fromCharCode(...head.subarray(0, 4));
  if (magic !== HISTORY_MAGIC)
    throw new Error(`${F}: not ${HISTORY_MAGIC} (magic ${JSON.stringify(magic)})`);
  readStreetHeader(head, HISTORY_MAGIC, F);
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const total = v.getUint32(12, true);
  HISTORY_LEVELS.forEach(({ q: want }, level) => {
    const q = v.getUint32(16 + 4 * level, true);
    if (q !== want)
      throw new Error(`${F}: level ${String(level)} q ${String(q)} is not ${String(want)}`);
  });
  const dirOffset = getU64(v, 28);
  const dirLen = v.getUint32(36, true);
  const dirWhat = `${F} directory`;
  if (dirOffset < HISTORY_HEADER_BYTES)
    throw new Error(`${dirWhat}: offset ${String(dirOffset)} is inside the header`);
  const dirRaw = await inflateNamed(await readRange(blob, dirOffset, dirLen, dirWhat), dirWhat);
  if (dirOffset + dirLen !== blob.size)
    throw new Error(
      `${dirWhat}: ${String(dirOffset)}..${String(dirOffset + dirLen)} does not end the file (${String(blob.size)} bytes)`,
    );
  const dir = parseNamed(dirRaw, dirWhat, F, (r) => {
    const count = r.uvarint();
    if (count > dirRaw.length) throw new Error(`${dirWhat}: ${String(count)} cells`);
    const out: DirCell[] = [];
    let cx = 0;
    let cy = 0;
    let end = HISTORY_HEADER_BYTES;
    let features = 0;
    for (let i = 0; i < count; i++) {
      cx += r.svarint();
      cy += r.svarint();
      const offset = r.uvarint();
      const length = r.uvarint();
      const cellFeatures = r.uvarint();
      const mask = r.u8();
      const bw = cx * CELL_MICRO + r.svarint();
      const bs = cy * CELL_MICRO + r.svarint();
      const box: [number, number, number, number] = [bw, bs, bw + r.uvarint(), bs + r.uvarint()];
      const c: DirCell = { cx, cy, offset, length, features: cellFeatures, mask, box };
      const what = cellName(c);
      if (cellFeatures === 0) throw new Error(`${what}: no features`);
      if (mask === 0 || mask >= 1 << HISTORY_LAYERS.length)
        throw new Error(`${what}: layer mask ${String(mask)}`);
      for (const b of box)
        if (b < -(2 ** 31) || b > 2 ** 31 - 1) throw new Error(`${what}: extent past 32 bits`);
      features += cellFeatures;
      if (features > total)
        throw new Error(`${what}: the cells hold more than the header's ${String(total)} features`);
      if (i > 0) {
        const p = atIndex(out, i - 1);
        if (cx < p.cx || (cx === p.cx && cy <= p.cy))
          throw new Error(`${what}: cells are not sorted`);
      }
      if (offset < end) throw new Error(`${what}: block overlaps the one before`);
      if (offset > end) throw new Error(`${what}: block leaves a gap after the one before`);
      if (offset + length > dirOffset)
        throw new Error(
          `${what}: block ${String(offset)}..${String(offset + length)} runs into the directory (${String(dirOffset)})`,
        );
      end = offset + length;
      out.push(c);
    }
    if (features !== total)
      throw new Error(
        `${dirWhat}: the cells hold ${String(features)} features, the header ${String(total)}`,
      );
    if (end !== dirOffset)
      throw new Error(
        `${dirWhat}: the cell blocks end at ${String(end)}, not the directory offset ${String(dirOffset)}`,
      );
    return out;
  });

  const cache = promiseLru<number, DecodedCell>({
    count: opts.cacheCells ?? HISTORY_CELL_CACHE,
    bytes: opts.cacheBytes ?? HISTORY_CELL_CACHE_BYTES,
    sizeOf: decodedBytes,
  });
  let decodes = 0;
  const cell = (ci: number): Promise<DecodedCell> =>
    cache.get(ci, () => {
      const c = atIndex(dir, ci);
      decodes++;
      return readRange(blob, c.offset, c.length, cellName(c))
        .then((b) => inflateNamed(b, cellName(c)))
        .then((raw) => decodeCell(raw, c));
    });

  return {
    cellsDecoded: () => decodes,
    cellsIn(box, layers) {
      let want = 0;
      for (const l of layers) want |= 1 << layerIndex(l, F);
      const [w, s, e, n] = box;
      const hits: number[] = [];
      dir.forEach((c, ci) => {
        if ((c.mask & want) === 0) return;
        if (c.box[0] <= e && c.box[2] >= w && c.box[1] <= n && c.box[3] >= s) hits.push(ci);
      });
      return hits;
    },
    async cellLines(ci, level, layers) {
      const lv: number = level;
      if (lv !== 0 && lv !== 1 && lv !== 2)
        throw new RangeError(`${F}: level ${String(level)} is not 0, 1 or 2`);
      if (!Number.isInteger(ci) || ci < 0 || ci >= dir.length)
        throw new RangeError(`${F}: no cell ${String(ci)}`);
      const d = await cell(ci);
      const out: HistoryLines[] = [];
      const done = new Set<number>();
      for (const layer of layers) {
        const k = layerIndex(layer, F);
        if (done.has(k)) continue;
        done.add(k);
        const picks: number[] = [];
        let total2 = 0;
        d.levels[level].forEach((pts, i) => {
          if (atIndex(d.layer, i) !== k) return;
          picks.push(i);
          total2 += pts.length;
        });
        if (picks.length === 0) continue;
        const coords = new Int32Array(total2);
        const starts = new Uint32Array(picks.length + 1);
        const from = new Int16Array(picks.length);
        const until = new Int16Array(picks.length);
        const building = new Int16Array(picks.length);
        let at = 0;
        picks.forEach((i, j) => {
          const pts = atIndex(d.levels[level], i);
          starts[j] = at / 2;
          coords.set(pts, at);
          at += pts.length;
          from[j] = atIndex(d.from, i);
          until[j] = atIndex(d.until, i);
          building[j] = atIndex(d.building, i);
        });
        starts[picks.length] = at / 2;
        out.push({ layer, coords, starts, from, until, building });
      }
      return out;
    },
    async inBox(box, level, layers) {
      // A worker message is untyped at run time: check the level it names.
      const lv: number = level;
      if (lv !== 0 && lv !== 1 && lv !== 2)
        throw new RangeError(`${F}: level ${String(level)} is not 0, 1 or 2`);
      let want = 0;
      for (const l of layers) want |= 1 << layerIndex(l, F);
      const [w, s, e, n] = box;
      const hits: number[] = [];
      dir.forEach((c, ci) => {
        if ((c.mask & want) === 0) return;
        if (c.box[0] <= e && c.box[2] >= w && c.box[1] <= n && c.box[3] >= s) hits.push(ci);
      });
      // At most HISTORY_DECODE_CONCURRENCY cells read and inflated at once
      // (a national z4 view meets every cell). Each decoded cell is held by
      // reference here until the batches are built, so the cache evicting
      // it meanwhile only costs the next view a decode, never this result.
      const decoded: DecodedCell[] = [];
      let next = 0;
      const lane = async (): Promise<void> => {
        while (next < hits.length) {
          const j = next++;
          decoded[j] = await cell(atIndex(hits, j));
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(HISTORY_DECODE_CONCURRENCY, hits.length) }, lane),
      );
      interface Pick {
        d: DecodedCell;
        i: number;
      }
      const byLayer: Pick[][] = HISTORY_LAYERS.map(() => []);
      for (const d of decoded) {
        const b = d.boxes[level];
        d.levels[level].forEach((_pts, i) => {
          const k = atIndex(d.layer, i);
          if ((want & (1 << k)) === 0) return;
          if (atIndex(b, 4 * i) > e || atIndex(b, 4 * i + 2) < w) return;
          if (atIndex(b, 4 * i + 1) > n || atIndex(b, 4 * i + 3) < s) return;
          atIndex(byLayer, k).push({ d, i });
        });
      }
      const out: HistoryLines[] = [];
      const done = new Set<number>();
      for (const layer of layers) {
        const k = layerIndex(layer, F);
        if (done.has(k)) continue;
        done.add(k);
        const picks = atIndex(byLayer, k);
        if (picks.length === 0) continue;
        let total2 = 0;
        for (const { d, i } of picks) total2 += atIndex(d.levels[level], i).length;
        const coords = new Int32Array(total2);
        const starts = new Uint32Array(picks.length + 1);
        const from = new Int16Array(picks.length);
        const until = new Int16Array(picks.length);
        const building = new Int16Array(picks.length);
        let at = 0;
        picks.forEach(({ d, i }, j) => {
          const pts = atIndex(d.levels[level], i);
          starts[j] = at / 2;
          coords.set(pts, at);
          at += pts.length;
          from[j] = atIndex(d.from, i);
          until[j] = atIndex(d.until, i);
          building[j] = atIndex(d.building, i);
        });
        starts[picks.length] = at / 2;
        out.push({ layer, coords, starts, from, until, building });
      }
      return out;
    },
  };
}

// ── The year rule and the zoom plan ─────────────────────────────────────

export type HistoryState = "open" | "building" | null;

/**
 * How a line draws in `year`, from its Int16 years (0 = none). Nothing
 * draws from `until` on. Before that, undated (`from` 0) is open (an
 * unknown start is not an unknown end), a dated line is open from `from`,
 * and building while `building ≤ year < from`.
 */
export function historyState(
  from: number,
  until: number,
  building: number,
  year: number,
): HistoryState {
  if (until !== 0 && year >= until) return null;
  if (from === 0 || from <= year) return "open";
  if (building !== 0 && building <= year) return "building";
  return null;
}

export interface HistoryPlan {
  level: 0 | 1 | 2;
  layers: HistoryLayer[];
  placeDots: boolean;
  placeLabels: boolean;
}

/** The lowest zoom each layer draws at. */
export const HISTORY_MINZOOM: Readonly<Record<HistoryLayer, number>> = {
  interstate: 3,
  rail: 4,
  canal: 4,
  steamboat: 4,
  county: 5,
};
const PLACE_DOTS_ZOOM = 9;
const PLACE_LABELS_ZOOM = 11;

/** What a view at zoom `z` draws: its level, the layers on and in range (HISTORY_LAYERS order), and former places. */
export function historyPlan(z: number, on: ReadonlySet<HistoryLayer | "places">): HistoryPlan {
  const level = z < 6 ? 0 : z < 10 ? 1 : 2;
  const places = on.has("places");
  return {
    level,
    layers: HISTORY_LAYERS.filter((l) => on.has(l) && z >= HISTORY_MINZOOM[l]),
    placeDots: places && z >= PLACE_DOTS_ZOOM,
    placeLabels: places && z >= PLACE_LABELS_ZOOM,
  };
}
