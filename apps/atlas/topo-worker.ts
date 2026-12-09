// topo-worker.ts — the Historical Topo disc's module worker: holds the
// `topo/tiles.bin` Blob (`ATT1`) and answers viewport queries with base64-
// encoded PNG/JPEG/WebP tiles for `map-worker.ts` without touching main-thread
// memory. `topo-source.ts` is its page client.
//
// Protocol, request { id, req: { type, ... } } -> response { id, result } | { id, error }:
//   open { tiles: Blob, debug?: boolean } -> { count: number }
//   view { box: [w, s, e, n], span: number, year: number | null } -> TopoTileFrame[]
//
// DOM-free: no document, no window.

import { inflateRaw, readRange } from "./tiger/codec.ts";
import { promiseLru } from "./tiger/promise-lru.ts";
import {
  TOPO_FILE,
  TOPO_HEADER_BYTES,
  decodeTopoDirectory,
  encodeBase64,
  readTopoHeader,
  selectTopoTiles,
  type TopoIndex,
} from "./topo/format.ts";

export type TopoRequest =
  | { type: "open"; tiles: Blob; debug?: boolean }
  | { type: "view"; box: [number, number, number, number]; span: number; year: number | null };

export interface TopoTileFrame {
  readonly key: string;
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
  readonly year: number;
  readonly sheet: string;
  readonly base64: string;
}

export interface TopoReader {
  readonly count: number;
  view(
    box: readonly [number, number, number, number],
    span: number,
    year: number | null,
  ): Promise<TopoTileFrame[]>;
}

/** Opens an `ATT1` `topo/tiles.bin` Blob for headless viewport queries. */
export async function openTopoReader(tiles: Blob, debug = false): Promise<TopoReader> {
  const head = await readRange(tiles, 0, Math.min(TOPO_HEADER_BYTES, tiles.size), TOPO_FILE);
  const hdr = readTopoHeader(head);
  const compressedDir = await readRange(tiles, hdr.dirOffset, hdr.dirLen, `${TOPO_FILE} directory`);
  const index: TopoIndex = decodeTopoDirectory(await inflateRaw(compressedDir), hdr.dirOffset);
  const cache = promiseLru<string, string>({
    count: 128,
    bytes: 16_000_000,
    sizeOf: (b64) => b64.length * 2,
  });

  if (debug) console.debug("[atlas-topo]", `open ${String(index.count)} tiles`);

  return {
    count: index.count,
    async view(box, span, year) {
      const t0 = performance.now();
      const chosen = selectTopoTiles(index, box, span, year);
      const frames = await Promise.all(
        chosen.map(async (entry) => {
          const key = `topo:${String(tiles.size)}:${String(entry.id)}`;
          const base64 = await cache.get(key, async () => {
            const raw = await readRange(
              tiles,
              entry.offset,
              entry.length,
              `${TOPO_FILE} ${entry.sheet}`,
            );
            return encodeBase64(raw);
          });
          return {
            key,
            west: entry.west,
            south: entry.south,
            east: entry.east,
            north: entry.north,
            year: entry.year,
            sheet: entry.sheet,
            base64,
          };
        }),
      );
      if (debug) {
        console.debug(
          "[atlas-topo]",
          `view ${String(frames.length)} tiles ${String(year ?? "latest")} ${(performance.now() - t0).toFixed(1)} ms`,
        );
      }
      return frames;
    },
  };
}

interface WorkerScope {
  onmessage: ((e: { data: { id: number; req: TopoRequest } }) => void) | null;
  postMessage(msg: unknown): void;
}

function serve(scope: WorkerScope): void {
  let reader: TopoReader | null = null;
  const answer = async (m: TopoRequest): Promise<unknown> => {
    if (m.type === "open") {
      reader = await openTopoReader(m.tiles, m.debug === true);
      return { count: reader.count };
    }
    if (!reader) throw new Error("topo worker: query before open");
    return reader.view(m.box, m.span, m.year);
  };
  scope.onmessage = (e) => {
    const { id, req } = e.data;
    answer(req).then(
      (result) => {
        scope.postMessage({ id, result });
      },
      (err: unknown) => {
        scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
      },
    );
  };
}

if ("WorkerGlobalScope" in globalThis) serve(globalThis as unknown as WorkerScope);
