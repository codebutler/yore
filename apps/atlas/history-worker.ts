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
// count and bytes (format.ts HISTORY_CELL_CACHE / _BYTES). Each view's lines
// are simplified at the view's zoom (street-draw.ts `simplifyChain`, half a
// pixel). A view superseded by a newer one while it waits is abandoned
// unanswered.
//
// DOM-free: no document, no window.

import { atIndex } from "./must.ts";
import { simplifyChain, toleranceMicro } from "./street-draw.ts";
import {
  historyPlan,
  openHistory,
  type FormerPlace,
  type HistoryLayer,
  type HistoryLines,
  type HistoryReader,
} from "./history/format.ts";
import { inflate } from "./tiger/format.ts";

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
  places: number;
  ms: number;
}

export interface HistoryAnswer {
  lines: HistoryLines[];
  places: PlacePoint[];
  stats: HistoryViewStats;
}

export interface HistoryDrawer {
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

/** Open a history disc's drawing files. */
export async function openHistoryDrawer(
  files: HistoryFiles,
  log?: (...a: unknown[]) => void,
): Promise<HistoryDrawer> {
  const [reader, placesText]: [HistoryReader, string] = await Promise.all([
    openHistory(files.history),
    inflate(files.places),
  ]);
  const parsed: unknown = JSON.parse(placesText);
  if (!isPlaceList(parsed)) throw new Error("history places: not a list");
  const all: PlacePoint[] = parsed.map((p) => ({ lon: p.lon, lat: p.lat, name: p.name }));

  return {
    async view(box, z, layers, wantPlaces, current = () => true) {
      const t0 = performance.now();
      const level = historyPlan(z, new Set(layers)).level;
      const [w, s, e, n] = box;
      const micro: [number, number, number, number] = [
        Math.floor(w * 1e6),
        Math.floor(s * 1e6),
        Math.ceil(e * 1e6),
        Math.ceil(n * 1e6),
      ];
      const before = reader.cellsDecoded();
      const raw = layers.length > 0 ? await reader.inBox(micro, level, layers) : [];
      if (!current()) return null;
      const cells = reader.cellsDecoded() - before;
      if (log && cells > 0) log(`decoded ${String(cells)} cells (level ${String(level)})`);
      const tol = toleranceMicro(z);
      const lines = raw.map((b) => simplifyLines(b, tol));
      const places = wantPlaces
        ? all.filter((p) => p.lon >= w && p.lon <= e && p.lat >= s && p.lat <= n)
        : [];
      const stats: HistoryViewStats = {
        level,
        lines: {},
        points: 0,
        cells,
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
