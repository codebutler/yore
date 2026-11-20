// history-worker.ts — the history disc's lines, off the page's thread
// (.claude/rules/workers.md). A module worker: it owns the disc's history.bin
// and former-places Blobs, decodes and simplifies what a view draws, and
// answers with transferred typed arrays that carry each line's years. The
// year filter is the page's (history-source.ts `linesForYear`): scrubbing the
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
// pixel) and kept per (cell, zoom) in a second LRU, also bounded by count and
// bytes; a view picks the lines of its layers and box out of those entries.
// A view superseded by a newer one while it waits is abandoned unanswered.
//
// DOM-free: no document, no window.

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
  ): Promise<HistoryAnswer | null>;
}

/** One layer's lines simplified at `tol` µdeg (a line keeps at least its ends). */
export function simplifyLines(b: HistoryLines, tol: number): HistoryLines {
  const n = b.starts.length - 1;
  const out: number[] = [];
  const starts = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) {
    starts[i] = out.length / 2;
    simplifyChain(b.coords, atIndex(b.starts, i), atIndex(b.starts, i + 1) - 1, tol, out);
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
    async view(box, z, layers, wantPlaces, current = () => true) {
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
          cells[j] = await simplified.get(`${String(ci)}:${String(z)}`, async () => {
            simplifiedMisses++;
            const raw = await reader.cellLines(ci, level, HISTORY_LAYERS);
            return {
              batches: raw.map((b) => {
                const sb = simplifyLines(b, tol);
                return { ...sb, boxes: lineBoxes(sb) };
              }),
            };
          });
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
    const a = await d.view(m.box, m.z, m.layers, m.places, () => m.seq === latest);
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
