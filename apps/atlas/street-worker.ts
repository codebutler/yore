// street-worker.ts — a street disc's map drawing, off the page's thread
// (.claude/rules/workers.md). A module worker: it owns the disc's
// streets.bin, lines.bin and places Blobs, decodes and simplifies what a
// view draws (street-draw.ts), and answers with transferred Int32 batches
// the page only projects and strokes. street-source.ts is the page side.
//
// Protocol (plain values):
//   in   { type: "open", streets, lines, places, classes, debug? }
//   in   { type: "view", seq, box: [w, s, e, n] (degrees), z }
//   out  { type: "ready" }
//   out  { type: "roads", seq, batches, landmarks, stats } — batches'
//        coords/starts transferred; landmarks only from PLACE_MINZOOM
//   out  { type: "error", seq, message } — seq −1 for a failed open
//
// A view reads the box's tiles plus one ring west and south, plus the home
// tiles of chains visiting the box's tiles; tiles not yet decoded are read in
// coalesced runs (`coalesceRuns(…, 8)`), the gap tiles between them sliced
// with the run but never inflated or decoded. Decoded tiles and each tile's
// simplified chains per zoom sit in LRUs bounded by count and bytes. A view
// superseded by a newer one while it waits is abandoned unanswered.
//
// DOM-free: no document, no window.

import { US_LONGITUDE_SCALE } from "./projection.ts";
import { atIndex } from "./must.ts";
import {
  assembleBatches,
  drawPlan,
  simplifiedBytes,
  simplifyCell,
  simplifyTile,
  type SimplifiedTile,
} from "./street-draw.ts";
import { splitChainId } from "./tiger/codec.ts";
import { PLACE_MINZOOM } from "./tiger/draw-zoom.ts";
import { inflate, type Landmark, type PlacesFile } from "./tiger/format.ts";
import { openLines, type LineBatch } from "./tiger/lines.ts";
import { promiseLru } from "./tiger/promise-lru.ts";
import { STREET_TILE_MICRO } from "./tiger/street-grid.ts";
import {
  coalesceRuns,
  openStreetStore,
  type StreetClass,
  type TileGeometry,
} from "./tiger/streets.ts";

// Both caches hold one whole view's tiles, or every 1/8-screen pan
// re-decodes most of the view: a z10 view of a 2560×1440 map, grown by the
// engine's margin, is ~10,900 tiles (4,096 thrashed on a 1920×1080 Wyoming
// view, Task 11). Measured per tile: decoded 8.7 KB / simplified at z10
// 11.4 KB mean in CT 1992, 1.9 / 1.3 KB in WY 2006. So 96 MB each holds a
// 1920×1080 view at CT density and a 2560×1440 one in rural country; the
// worker's worst case is 192 MB.
/** Decoded tiles kept, and their bytes. */
export const DRAW_GEOMETRY_CACHE_TILES = 12_288;
export const DRAW_GEOMETRY_CACHE_BYTES = 96_000_000;
/** Simplified (tile, zoom) entries kept, and their bytes. */
export const DRAW_SIMPLIFIED_CACHE_TILES = 12_288;
export const DRAW_SIMPLIFIED_CACHE_BYTES = 96_000_000;
/** Missing tiles `coalesceRuns` may join a run across. */
export const RUN_GAP_TILES = 8;

export interface StreetFiles {
  streets: Blob;
  /** Null on a disc with no lines.bin: nothing draws below the store's zooms. */
  lines: Blob | null;
  places: Blob;
  classes: StreetClass[];
  labelRoads?: boolean;
}

/** What one view read (a debug line's numbers). */
export interface ViewStats {
  tiles: number;
  decoded: number;
  runs: number;
  /** Tiles a run sliced across but did not decode, and their bytes. */
  gapTiles: number;
  gapBytes: number;
  readBytes: number;
  /** lines.bin cells this view decoded (missed in its cell cache). */
  lineCells: number;
  points: number;
  ms: number;
}

export interface RoadLabel extends Landmark {
  primary: boolean;
}

export interface ViewAnswer {
  roadLabels: RoadLabel[];
  batches: LineBatch[];
  landmarks: Landmark[];
  stats: ViewStats;
}

export interface StreetDrawer {
  /** The view's lines, or null when `current()` turned false while it waited. */
  view(
    box: readonly [number, number, number, number],
    z: number,
    current?: () => boolean,
    factor?: number,
  ): Promise<ViewAnswer | null>;
}

const geometryBytes = (g: TileGeometry): number =>
  g.coords.byteLength + g.starts.byteLength + g.classIdx.byteLength + g.ends.byteLength + 64;

/** Open a street disc's drawing files. */
export async function openStreetDrawer(files: StreetFiles): Promise<StreetDrawer> {
  const [store, lines, placesText] = await Promise.all([
    openStreetStore(files.streets, files.classes),
    files.lines === null ? null : openLines(files.lines),
    inflate(files.places),
  ]);
  // Some national surveys have roads but no route types. Their overview contains
  // the same unclassified lines as the detailed store, drawn at every road zoom.
  const unclassifiedOverview =
    lines !== null &&
    lines.lineCount > 0 &&
    files.classes.length === 1 &&
    files.classes[0]?.[0] === "O" &&
    files.classes[0][1] === null;
  const places = JSON.parse(placesText) as PlacesFile;
  const landmarks = places.landmarks ?? [];
  const geometry = promiseLru<number, TileGeometry>({
    count: DRAW_GEOMETRY_CACHE_TILES,
    bytes: DRAW_GEOMETRY_CACHE_BYTES,
    sizeOf: geometryBytes,
  });
  // Store tiles' ("<tile>:<z>") and lines.bin cells' ("L<level>:<cell>:<z>") drawn chains.
  const simplified = promiseLru<string, SimplifiedTile>({
    count: DRAW_SIMPLIFIED_CACHE_TILES,
    bytes: DRAW_SIMPLIFIED_CACHE_BYTES,
    sizeOf: simplifiedBytes,
  });

  return {
    async view(box, z, current = () => true, factor = US_LONGITUDE_SCALE) {
      const t0 = performance.now();
      const plan = drawPlan(z);
      if (unclassifiedOverview && plan.source !== "none") plan.classes = ["O"];
      const [w, s, e, n] = box;
      const shown =
        z >= PLACE_MINZOOM
          ? landmarks.filter((l) => l.lon >= w && l.lon <= e && l.lat >= s && l.lat <= n)
          : [];
      const micro: [number, number, number, number] = [
        Math.floor(w * 1e6),
        Math.floor(s * 1e6),
        Math.ceil(e * 1e6),
        Math.ceil(n * 1e6),
      ];
      const stats: ViewStats = {
        tiles: 0,
        decoded: 0,
        runs: 0,
        gapTiles: 0,
        gapBytes: 0,
        readBytes: 0,
        lineCells: 0,
        points: 0,
        ms: 0,
      };
      const roadLabels: RoadLabel[] = [];
      const done = (batches: LineBatch[]): ViewAnswer => {
        for (const b of batches) stats.points += b.coords.length / 2;
        stats.ms = performance.now() - t0;
        return { batches, landmarks: shown, roadLabels, stats };
      };
      if (plan.source === "none") return done([]);
      if (plan.source === "lines") {
        if (!lines) return done([]);
        // Each cell drawn whole for the zoom and kept (simplifyCell), then
        // only its lines that meet the box are sent.
        const before = lines.cellsDecoded();
        const level = plan.level ?? 0;
        const cells = await Promise.all(
          lines
            .cellsMeeting(micro)
            .map((ci) =>
              simplified.get(
                `L${String(level)}:${String(ci)}:${String(z)}:${String(factor)}`,
                async () =>
                  simplifyCell(ci, await lines.cellLines(ci, level, plan.classes), z, factor),
              ),
            ),
        );
        stats.lineCells = lines.cellsDecoded() - before;
        return current() ? done(assembleBatches(cells, plan.classes, micro)) : null;
      }

      // The box's tiles, one ring west and south (a chain's home is its
      // bbox's south-west tile), and the homes of chains visiting the box.
      const T = STREET_TILE_MICRO;
      const tx0 = Math.floor(micro[0] / T);
      const tx1 = Math.floor(micro[2] / T);
      const ty0 = Math.floor(micro[1] / T);
      const ty1 = Math.floor(micro[3] / T);
      const want = new Set<number>();
      for (let tx = tx0 - 1; tx <= tx1; tx++)
        for (let ty = ty0 - 1; ty <= ty1; ty++) {
          const i = store.find(tx, ty);
          if (i < 0) continue;
          want.add(i);
          if (tx >= tx0 && ty >= ty0)
            for (const id of store.visitors(i)) want.add(splitChainId(id)[0]);
        }
      stats.tiles = want.size;

      // Tiles with neither this zoom's simplified chains nor a decoded copy,
      // read in coalesced runs; a run's gap tiles are sliced but never decoded.
      const key = (i: number): string => `${String(i)}:${String(z)}:${String(factor)}`;
      const missing = [...want].filter((i) => !simplified.has(key(i)) && !geometry.has(i));
      const missingSet = new Set(missing);
      const pending = new Map<number, Promise<TileGeometry>>();
      for (const [a, b] of coalesceRuns(missing, RUN_GAP_TILES)) {
        stats.runs++;
        for (let i = a; i <= b; i++) {
          const len = store.entry(i).length;
          stats.readBytes += len;
          if (!missingSet.has(i)) {
            stats.gapTiles++;
            stats.gapBytes += len;
          }
        }
        const run = store.geometryRun(a, b, (i) => missingSet.has(i));
        let k = 0;
        for (let i = a; i <= b; i++) {
          if (!missingSet.has(i)) continue;
          const at = k++;
          pending.set(
            i,
            run.then((list) => atIndex(list, at)),
          );
        }
      }
      stats.decoded = pending.size;
      const tiles = await Promise.all(
        [...want].map((i) =>
          simplified.get(key(i), async () =>
            simplifyTile(
              await geometry.get(i, () => pending.get(i) ?? store.geometry(i)),
              files.classes,
              z,
              plan.classes,
              factor,
            ),
          ),
        ),
      );
      if (!current()) return null;
      if (files.labelRoads && z >= 14) {
        // Keep one legible street per screen-sized cell. Use a stable grid
        // so panning preserves anchors, and prefer longer named geometry.
        const degreesPerPixel = 360 / (256 * 2 ** z);
        const labels = new Map<string, { label: RoadLabel; length: number }>();
        for (const tile of want) {
          if (!current()) return null;
          const [names, g] = await Promise.all([
            store.names(tile),
            geometry.get(tile, () => store.geometry(tile)),
          ]);
          for (const [i, f] of names.primary.entries()) {
            if (!f) continue;
            const start = atIndex(g.starts, i),
              last = atIndex(g.starts, i + 1) - 1;
            const mid = Math.floor((start + last) / 2) * 2;
            const lon = atIndex(g.coords, mid) / 1e6,
              lat = atIndex(g.coords, mid + 1) / 1e6;
            if (lon < w || lon > e || lat < s || lat > n) continue;
            const width = (atIndex(g.coords, last * 2) - atIndex(g.coords, start * 2)) / 1e6;
            const height =
              (atIndex(g.coords, last * 2 + 1) - atIndex(g.coords, start * 2 + 1)) / 1e6 / factor;
            const length = Math.hypot(width, height) / degreesPerPixel;
            if (length < 35) continue;
            const key =
              String(Math.floor(lon / (degreesPerPixel * 150))) +
              "," +
              String(Math.floor(lat / (degreesPerPixel * 75 * factor)));
            if ((labels.get(key)?.length ?? 0) >= length) continue;
            const name = [f.dirp, f.name, f.type, f.dirs].filter(Boolean).join(" ");
            labels.set(key, {
              length,
              label: { name, lon, lat, primary: files.classes[g.classIdx[i] ?? -1]?.[0] === "P" },
            });
          }
        }
        const byName = new Map<string, RoadLabel[]>();
        for (const { label } of [...labels.values()].sort((a, b) => b.length - a.length)) {
          const others = byName.get(label.name) ?? [];
          if (
            others.some(
              (other) =>
                Math.hypot(other.lon - label.lon, (other.lat - label.lat) / factor) <
                degreesPerPixel * 280,
            )
          )
            continue;
          others.push(label);
          byName.set(label.name, others);
          roadLabels.push(label);
        }
      }
      return done(assembleBatches(tiles, plan.classes, micro));
    },
  };
}

// ---------------------------------------------------------------- the worker

type InMessage =
  | ({ type: "open"; debug?: boolean } & StreetFiles)
  | {
      type: "view";
      seq: number;
      box: [number, number, number, number];
      z: number;
      factor?: number;
    };

interface WorkerScope {
  onmessage: ((e: { data: InMessage }) => void) | null;
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void;
}

function serve(scope: WorkerScope): void {
  let drawer: Promise<StreetDrawer> | null = null;
  let latest = 0;
  const fail = (seq: number, err: unknown) => {
    scope.postMessage({
      type: "error",
      seq,
      message: err instanceof Error ? err.message : String(err),
    });
  };
  const answer = async (m: Extract<InMessage, { type: "view" }>): Promise<void> => {
    if (!drawer) throw new Error("street worker: a view before open");
    const d = await drawer;
    if (m.seq !== latest) return;
    const a = await d.view(m.box, m.z, () => m.seq === latest, m.factor);
    if (!a) return;
    const transfer: ArrayBuffer[] = [];
    for (const b of a.batches)
      transfer.push(b.coords.buffer as ArrayBuffer, b.starts.buffer as ArrayBuffer);
    scope.postMessage(
      {
        type: "roads",
        seq: m.seq,
        batches: a.batches,
        landmarks: a.landmarks,
        roadLabels: a.roadLabels,
        // A few numbers: always sent, for the engine's pan trace.
        stats: a.stats,
      },
      transfer,
    );
  };
  scope.onmessage = (e) => {
    const m = e.data;
    if (m.type === "open") {
      const opening = openStreetDrawer(m);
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

// Only as a worker: a test imports this module for `openStreetDrawer`.
if ("WorkerGlobalScope" in globalThis) serve(globalThis as unknown as WorkerScope);
