// history-worker.ts — the history disc's lines, off the page's thread
// (.claude/rules/workers.md). A module worker: it owns the disc's history.bin
// and former-places Blobs, decodes and simplifies what a view draws, and
// answers with transferred typed arrays that carry each line's years. The
// year filter is the page's (history-frame.ts `historyFrame`): scrubbing the
// timeline sends this worker nothing. history-source.ts is the page side.
//
// Protocol (plain values):
//   in   { type: "open", history, places, debug? }
//   in   { type: "view", seq, box: [w, s, e, n] (degrees), z, layers, places }
//   out  { type: "ready" }
//   out  { type: "lines", seq, lines, places, stats? } — every line array transferred
//   out  { type: "error", seq, message } — seq −1 for a failed open
//
// history.bin's reader keeps the decoded cells in its own LRU, bounded by
// count and bytes (format.ts HISTORY_CELL_CACHE / _BYTES). Each cell's lines
// are simplified at an integer zoom (street-draw.ts `simplifyChain`, half a
// pixel), lines that meet end to end with the same years drawn as one
// (`joinLines`), railroads inside one pixel left out (`dropSubPixel`), and
// kept per (cell, zoom) in a second LRU, also bounded by count and bytes; a view picks the lines of its layers and box out of those entries.
// A view superseded by a newer one while it waits is abandoned unanswered.
//
// DOM-free: no document, no window.

import { US_LONGITUDE_SCALE } from "./projection.ts";
import { atIndex } from "./must.ts";
import { simplifyChain, toleranceMicro } from "./street-draw.ts";
import {
  HISTORY_DECODE_CONCURRENCY,
  HISTORY_LAYERS,
  historyPlan,
  openHistory,
  type FormerPlace,
  type HistoryLayer,
  type HistoryLines,
  type HistoryReader,
} from "./history/format.ts";
import { inflate } from "./tiger/format.ts";
import { promiseLru } from "./tiger/promise-lru.ts";

export interface HistoryFiles {
  history: Blob;
  places: Blob;
}

/** A former place as the page draws it (degrees). */
export interface PlacePoint {
  lon: number;
  lat: number;
  name: string;
}

/** What one view read (a debug line's numbers). */
export interface HistoryViewStats {
  level: 0 | 1 | 2;
  /** Lines per layer, after the box. */
  lines: Partial<Record<HistoryLayer, number>>;
  points: number;
  /** history.bin cells this view decoded (missed in the reader's cache). */
  cells: number;
  /** (cell, zoom) entries this view simplified (missed in the worker's cache). */
  simplified: number;
  places: number;
  ms: number;
}

export interface HistoryAnswer {
  lines: HistoryLines[];
  places: PlacePoint[];
  stats: HistoryViewStats;
}

export interface HistoryDrawer {
  /** (cell, zoom) entries simplified so far (cache misses), for tests and the debug line. */
  simplifiedCells(): number;
  /** The view's lines and places, or null when `current()` turned false while it waited. */
  view(
    box: readonly [number, number, number, number],
    z: number,
    layers: readonly HistoryLayer[],
    places: boolean,
    current?: () => boolean,
    factor?: number,
  ): Promise<HistoryAnswer | null>;
}

/** One layer's lines simplified at `tol` µdeg (a line keeps at least its ends). */
export function simplifyLines(
  b: HistoryLines,
  tol: number,
  factor = US_LONGITUDE_SCALE,
): HistoryLines {
  const n = b.starts.length - 1;
  const out: number[] = [];
  const starts = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) {
    starts[i] = out.length / 2;
    simplifyChain(
      b.coords,
      atIndex(b.starts, i),
      atIndex(b.starts, i + 1) - 1,
      tol,
      out,
      1 / factor,
    );
  }
  starts[n] = out.length / 2;
  return {
    layer: b.layer,
    coords: Int32Array.from(out),
    starts,
    from: b.from,
    until: b.until,
    building: b.building,
  };
}

/**
 * One layer's lines with those that meet end to end, with the same years,
 * drawn as one: at a point where several lines end, they are paired off in
 * line order, so a junction becomes a corner of one line and the ends of the
 * others. Every point and every segment stays, with its years; only the
 * number of lines the page projects and the painter strokes falls. For
 * display at one zoom (after `simplifyLines`, which keeps a line's ends), so
 * a junction is never simplified away.
 */
export function joinLines(b: HistoryLines): HistoryLines {
  const n = b.starts.length - 1;
  const years = (i: number): string =>
    `${String(atIndex(b.from, i))},${String(atIndex(b.until, i))},${String(atIndex(b.building, i))}`;
  const endKey = (i: number, last: boolean): string => {
    const p = last ? atIndex(b.starts, i + 1) - 1 : atIndex(b.starts, i);
    return `${String(atIndex(b.coords, 2 * p))},${String(atIndex(b.coords, 2 * p + 1))},${years(i)}`;
  };
  // Each point's line ends (line index, which end), in line order.
  const ends = new Map<string, number[]>();
  for (let i = 0; i < n; i++)
    for (const last of [false, true]) {
      const k = endKey(i, last);
      const list = ends.get(k);
      const e = 2 * i + (last ? 1 : 0);
      if (list) list.push(e);
      else ends.set(k, [e]);
    }
  const used = new Uint8Array(n);
  /** An unused line with an end at `key`, as (line, which end), taken. */
  const take = (key: string): number | null => {
    const list = ends.get(key);
    if (!list) return null;
    for (const e of list)
      if (!used[e >> 1]) {
        used[e >> 1] = 1;
        return e;
      }
    return null;
  };
  const coords: number[] = [];
  const starts: number[] = [];
  const from: number[] = [];
  const until: number[] = [];
  const building: number[] = [];
  /** Line i's points (x, y pairs), reversed when `rev`, skipping the first `skip`. */
  const points = (i: number, rev: boolean, skip: number, out: number[]): void => {
    const a = atIndex(b.starts, i);
    const z = atIndex(b.starts, i + 1);
    for (let k = skip; k < z - a; k++) {
      const p = rev ? z - 1 - k : a + k;
      out.push(atIndex(b.coords, 2 * p), atIndex(b.coords, 2 * p + 1));
    }
  };
  for (let s = 0; s < n; s++) {
    if (used[s]) continue;
    used[s] = 1;
    const line: number[] = [];
    points(s, false, 0, line);
    // Forward from the last end, then backward from the first.
    let at = endKey(s, true);
    for (let e = take(at); e !== null; e = take(at)) {
      const i = e >> 1;
      const rev = (e & 1) === 1;
      points(i, rev, 1, line);
      at = endKey(i, !rev);
    }
    const head: number[] = [];
    at = endKey(s, false);
    for (let e = take(at); e !== null; e = take(at)) {
      const i = e >> 1;
      const rev = (e & 1) === 1;
      // Away from the start, as the line grows backward; reversed below.
      points(i, rev, 1, head);
      at = endKey(i, !rev);
    }
    starts.push(coords.length / 2);
    for (let k = head.length - 2; k >= 0; k -= 2)
      coords.push(atIndex(head, k), atIndex(head, k + 1));
    coords.push(...line);
    from.push(atIndex(b.from, s));
    until.push(atIndex(b.until, s));
    building.push(atIndex(b.building, s));
  }
  starts.push(coords.length / 2);
  return {
    layer: b.layer,
    coords: Int32Array.from(coords),
    starts: Uint32Array.from(starts),
    from: Int16Array.from(from),
    until: Int16Array.from(until),
    building: Int16Array.from(building),
  };
}

/**
 * `b` without its lines whose box (`boxes`, w s e n µdeg) is under `w` by `h`
 * µdeg: at a zoom where that is one pixel, such a line draws as a dot inside
 * the pixel the lines it meets already ink.
 */
export function dropSubPixel(
  b: HistoryLines,
  boxes: Int32Array,
  w: number,
  h: number,
): HistoryLines & { boxes: Int32Array } {
  const n = b.starts.length - 1;
  const keep: number[] = [];
  for (let i = 0; i < n; i++)
    if (
      atIndex(boxes, 4 * i + 2) - atIndex(boxes, 4 * i) >= w ||
      atIndex(boxes, 4 * i + 3) - atIndex(boxes, 4 * i + 1) >= h
    )
      keep.push(i);
  if (keep.length === n) return { ...b, boxes };
  let pts = 0;
  for (const i of keep) pts += atIndex(b.starts, i + 1) - atIndex(b.starts, i);
  const coords = new Int32Array(2 * pts);
  const starts = new Uint32Array(keep.length + 1);
  const out = new Int32Array(4 * keep.length);
  const from = new Int16Array(keep.length);
  const until = new Int16Array(keep.length);
  const building = new Int16Array(keep.length);
  let at = 0;
  keep.forEach((i, j) => {
    const a = atIndex(b.starts, i);
    const z = atIndex(b.starts, i + 1);
    starts[j] = at / 2;
    coords.set(b.coords.subarray(2 * a, 2 * z), at);
    at += 2 * (z - a);
    out.set(boxes.subarray(4 * i, 4 * i + 4), 4 * j);
    from[j] = atIndex(b.from, i);
    until[j] = atIndex(b.until, i);
    building[j] = atIndex(b.building, i);
  });
  starts[keep.length] = at / 2;
  return { layer: b.layer, coords, starts, from, until, building, boxes: out };
}

function isPlaceList(v: unknown): v is FormerPlace[] {
  return Array.isArray(v);
}

/** Simplified (cell, zoom) entries kept, and their bytes. */
export const HISTORY_SIMPLIFIED_CACHE = 4096;
export const HISTORY_SIMPLIFIED_CACHE_BYTES = 64_000_000;

/** One cell's lines at one zoom, simplified, with each line's box (w, s, e, n µdeg). */
interface SimplifiedCell {
  batches: (HistoryLines & { boxes: Int32Array })[];
}

const simplifiedCellBytes = (c: SimplifiedCell): number => {
  let n = 64;
  for (const b of c.batches)
    n +=
      b.coords.byteLength + b.starts.byteLength + b.boxes.byteLength + b.from.byteLength * 3 + 32;
  return n;
};

/** Each line's box of its own points. */
function lineBoxes(b: HistoryLines): Int32Array {
  const n = b.starts.length - 1;
  const boxes = new Int32Array(4 * n);
  for (let i = 0; i < n; i++) {
    let w = Infinity;
    let s = Infinity;
    let e = -Infinity;
    let nn = -Infinity;
    for (let p = atIndex(b.starts, i); p < atIndex(b.starts, i + 1); p++) {
      const x = atIndex(b.coords, 2 * p);
      const y = atIndex(b.coords, 2 * p + 1);
      w = Math.min(w, x);
      e = Math.max(e, x);
      s = Math.min(s, y);
      nn = Math.max(nn, y);
    }
    boxes.set([w, s, e, nn], 4 * i);
  }
  return boxes;
}

/** Open a history disc's drawing files. */
export async function openHistoryDrawer(
  files: HistoryFiles,
  log?: (...a: unknown[]) => void,
  opts: { cacheCells?: number; cacheBytes?: number } = {},
): Promise<HistoryDrawer> {
  const [reader, placesText]: [HistoryReader, string] = await Promise.all([
    openHistory(files.history),
    inflate(files.places),
  ]);
  const parsed: unknown = JSON.parse(placesText);
  if (!isPlaceList(parsed)) throw new Error("history places: not a list");
  const all: PlacePoint[] = parsed.map((p) => ({ lon: p.lon, lat: p.lat, name: p.name }));
  // Each cell's lines simplified at an integer zoom, every layer it holds
  // (the layers asked are picked when a view is assembled).
  const simplified = promiseLru<string, SimplifiedCell>({
    count: opts.cacheCells ?? HISTORY_SIMPLIFIED_CACHE,
    bytes: opts.cacheBytes ?? HISTORY_SIMPLIFIED_CACHE_BYTES,
    sizeOf: simplifiedCellBytes,
  });
  let simplifiedMisses = 0;

  return {
    simplifiedCells: () => simplifiedMisses,
    async view(box, z, layers, wantPlaces, current = () => true, factor = US_LONGITUDE_SCALE) {
      const t0 = performance.now();
      const level = historyPlan(z, new Set(layers)).level;
      const tol = toleranceMicro(z);
      const [w, s, e, n] = box;
      const micro: [number, number, number, number] = [
        Math.floor(w * 1e6),
        Math.floor(s * 1e6),
        Math.ceil(e * 1e6),
        Math.ceil(n * 1e6),
      ];
      const before = reader.cellsDecoded();
      const missesBefore = simplifiedMisses;
      const hits = layers.length > 0 ? reader.cellsIn(micro, layers) : [];
      // At most HISTORY_DECODE_CONCURRENCY cells read and simplified at once;
      // each entry is held by reference here until the view is assembled.
      const cells: SimplifiedCell[] = [];
      let next = 0;
      const lane = async (): Promise<void> => {
        while (next < hits.length) {
          const j = next++;
          const ci = atIndex(hits, j);
          cells[j] = await simplified.get(
            `${String(ci)}:${String(z)}:${String(factor)}`,
            async () => {
              simplifiedMisses++;
              const raw = await reader.cellLines(ci, level, HISTORY_LAYERS);
              return {
                batches: raw.map((b) => {
                  const sb = joinLines(simplifyLines(b, tol, factor));
                  const boxes = lineBoxes(sb);
                  // Railroads only: tens of thousands of pieces, most of the
                  // overview's cost, and a 1 px line under a mesh of them.
                  // The view's zoom is rounded (street-draw.ts `zoomFor`), so
                  // it shows at up to √2 this zoom's scale: under 1/√2 of a
                  // pixel here is under one pixel on screen.
                  const px = 2 * tol * Math.SQRT1_2;
                  return b.layer === "rail"
                    ? dropSubPixel(sb, boxes, px, px * factor)
                    : { ...sb, boxes };
                }),
              };
            },
          );
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(HISTORY_DECODE_CONCURRENCY, hits.length) }, lane),
      );
      if (!current()) return null;
      const lines = assemble(cells, layers, micro);
      const decoded = reader.cellsDecoded() - before;
      if (log && decoded > 0) log(`decoded ${String(decoded)} cells (level ${String(level)})`);
      const places = wantPlaces
        ? all.filter((p) => p.lon >= w && p.lon <= e && p.lat >= s && p.lat <= n)
        : [];
      const stats: HistoryViewStats = {
        level,
        lines: {},
        points: 0,
        cells: decoded,
        simplified: simplifiedMisses - missesBefore,
        places: places.length,
        ms: 0,
      };
      for (const b of lines) {
        stats.lines[b.layer] = b.starts.length - 1;
        stats.points += b.coords.length / 2;
      }
      stats.ms = performance.now() - t0;
      return { lines, places, stats };
    },
  };
}

/** The lines of `layers` (that order, empty ones left out) whose box meets
 *  `box` (µdeg), across cells, in fresh arrays the worker may transfer. */
function assemble(
  cells: readonly SimplifiedCell[],
  layers: readonly HistoryLayer[],
  box: readonly [number, number, number, number],
): HistoryLines[] {
  const [w, s, e, n] = box;
  const out: HistoryLines[] = [];
  const done = new Set<HistoryLayer>();
  for (const layer of layers) {
    if (done.has(layer)) continue;
    done.add(layer);
    const picks: { b: SimplifiedCell["batches"][number]; i: number }[] = [];
    let pts = 0;
    for (const c of cells)
      for (const b of c.batches) {
        if (b.layer !== layer) continue;
        const nLines = b.starts.length - 1;
        for (let i = 0; i < nLines; i++) {
          if (atIndex(b.boxes, 4 * i) > e || atIndex(b.boxes, 4 * i + 2) < w) continue;
          if (atIndex(b.boxes, 4 * i + 1) > n || atIndex(b.boxes, 4 * i + 3) < s) continue;
          picks.push({ b, i });
          pts += atIndex(b.starts, i + 1) - atIndex(b.starts, i);
        }
      }
    if (picks.length === 0) continue;
    const coords = new Int32Array(2 * pts);
    const starts = new Uint32Array(picks.length + 1);
    const from = new Int16Array(picks.length);
    const until = new Int16Array(picks.length);
    const building = new Int16Array(picks.length);
    let at = 0;
    picks.forEach(({ b, i }, j) => {
      const a = atIndex(b.starts, i);
      const z = atIndex(b.starts, i + 1);
      starts[j] = at / 2;
      coords.set(b.coords.subarray(2 * a, 2 * z), at);
      at += 2 * (z - a);
      from[j] = atIndex(b.from, i);
      until[j] = atIndex(b.until, i);
      building[j] = atIndex(b.building, i);
    });
    starts[picks.length] = at / 2;
    out.push({ layer, coords, starts, from, until, building });
  }
  return out;
}

// ---------------------------------------------------------------- the worker

type InMessage =
  | ({ type: "open"; debug?: boolean } & HistoryFiles)
  | {
      type: "view";
      seq: number;
      box: [number, number, number, number];
      z: number;
      factor?: number;
      layers: HistoryLayer[];
      places: boolean;
    };

interface WorkerScope {
  onmessage: ((e: { data: InMessage }) => void) | null;
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void;
}

function serve(scope: WorkerScope): void {
  let drawer: Promise<HistoryDrawer> | null = null;
  let debug = false;
  let latest = 0;
  const fail = (seq: number, err: unknown) => {
    scope.postMessage({
      type: "error",
      seq,
      message: err instanceof Error ? err.message : String(err),
    });
  };
  const answer = async (m: Extract<InMessage, { type: "view" }>): Promise<void> => {
    if (!drawer) throw new Error("history worker: a view before open");
    const d = await drawer;
    if (m.seq !== latest) return;
    const a = await d.view(m.box, m.z, m.layers, m.places, () => m.seq === latest, m.factor);
    if (!a) return;
    const transfer: ArrayBuffer[] = [];
    for (const b of a.lines)
      for (const arr of [b.coords, b.starts, b.from, b.until, b.building])
        transfer.push(arr.buffer as ArrayBuffer);
    scope.postMessage(
      {
        type: "lines",
        seq: m.seq,
        lines: a.lines,
        places: a.places,
        ...(debug ? { stats: a.stats } : {}),
      },
      transfer,
    );
  };
  scope.onmessage = (e) => {
    const m = e.data;
    if (m.type === "open") {
      debug = !!m.debug;
      const log = debug
        ? (...a: unknown[]) => {
            console.debug("[atlas-history] worker", ...a);
          }
        : undefined;
      const opening = openHistoryDrawer(m, log);
      drawer = opening;
      opening.then(
        () => {
          scope.postMessage({ type: "ready" });
        },
        (err: unknown) => {
          fail(-1, err);
        },
      );
      return;
    }
    latest = m.seq;
    answer(m).catch((err: unknown) => {
      fail(m.seq, err);
    });
  };
}

// Only as a worker: a test imports this module for `openHistoryDrawer`.
if ("WorkerGlobalScope" in globalThis) serve(globalThis as unknown as WorkerScope);
