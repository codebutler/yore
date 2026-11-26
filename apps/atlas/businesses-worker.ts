// businesses-worker.ts — the Businesses disc's module worker (spec ruling 8):
// it reads the tile file's directory, inflates and decodes tiles as the view,
// Find and cards need them (an LRU of decoded tiles), and answers every
// query, so the page never parses a listing. businesses-source.ts is its
// client.
//
// Protocol, request { id, req: { type, … } } → response { id, result } | { id, error }:
//   open    { tiles: Blob, meta: BusinessesMeta } → { tiles, count }
//   marks   { box, year } → BizMark[] (the businesses a map of `year` shows in the box)
//   search  BusinessSearch → { hits, total, category }
//   card    { id?, lon, lat, year } → { card: BusinessCard, id } | null
//
// `localStorage["yore.atlas.businessesDebug"]="1"` (sent as `debug` on open)
// logs `[atlas-businesses]` lines: each request's kind, ms, tiles read. DOM-free.

import { inflateRaw } from "./tiger/codec.ts";
import { promiseLru } from "./tiger/promise-lru.ts";
import {
  decodeTile,
  readTileDirectory,
  type BusinessRow,
  type BusinessesMeta,
  type TileColumns,
  type TileEntry,
} from "./businesses/format.ts";
import {
  cardOfBusiness,
  marksInBox,
  nearestBusiness,
  parseBizId,
  searchBusinesses,
  tilesInBox,
  type BusinessSearch,
} from "./businesses/model.ts";

export type BusinessesRequest =
  | { type: "open"; tiles: Blob; meta: BusinessesMeta; debug?: boolean }
  | { type: "marks"; box: [number, number, number, number]; year: number | null }
  | { type: "search"; search: BusinessSearch }
  | { type: "card"; id?: string; lon: number; lat: number; year: number | null };

interface WorkerScope {
  onmessage: ((e: { data: unknown }) => void) | null;
  postMessage(m: unknown): void;
}
const scope = self as unknown as WorkerScope;

let disc: { blob: Blob; dir: TileEntry[]; meta: BusinessesMeta } | null = null;
let debug = false;
let tilesRead = 0;
// Decoded tiles, bounded by their row count (a dense downtown tile is ~3k rows).
const tiles = promiseLru<number, BusinessRow[]>({
  count: 512,
  bytes: 400_000,
  sizeOf: (rows) => rows.length,
});

/** Search widens its box around the centre until this many rows are looked at. */
const SEARCH_ROWS = 250_000;
/** …or the box is this wide, degrees. */
const SEARCH_MAX_DEG = 1.6;

function log(...a: unknown[]): void {
  if (debug) console.debug("[atlas-businesses]", ...a);
}

function need(): { blob: Blob; dir: TileEntry[]; meta: BusinessesMeta } {
  if (!disc) throw new Error("businesses: the disc is not open");
  return disc;
}

function tile(i: number): Promise<BusinessRow[]> {
  return tiles.get(i, async () => {
    const d = need();
    const t = d.dir[i];
    if (!t) throw new Error(`businesses: no tile ${String(i)}`);
    const packed = new Uint8Array(await d.blob.slice(t.offset, t.offset + t.length).arrayBuffer());
    const text = new TextDecoder().decode(await inflateRaw(packed));
    tilesRead++;
    return decodeTile(JSON.parse(text) as TileColumns, d.meta.states);
  });
}

async function load(indices: readonly number[]): Promise<Map<number, BusinessRow[]>> {
  const out = new Map<number, BusinessRow[]>();
  for (const i of indices) out.set(i, await tile(i));
  return out;
}

async function answer(m: BusinessesRequest): Promise<unknown> {
  const t0 = performance.now();
  const read0 = tilesRead;
  const ms = () => `${(performance.now() - t0).toFixed(1)} ms`;
  switch (m.type) {
    case "open": {
      debug = m.debug === true;
      const dir = await readTileDirectory(m.tiles);
      disc = { blob: m.tiles, dir, meta: m.meta };
      log("open", dir.length, "tiles", m.meta.count, "entries", ms());
      return { tiles: dir.length, count: m.meta.count };
    }
    case "marks": {
      const d = need();
      const loaded = await load(tilesInBox(d.dir, m.box));
      const marks = marksInBox(loaded, m.box, m.year, d.meta);
      log(
        "marks",
        m.year,
        marks.length,
        "marks",
        loaded.size,
        "tiles",
        tilesRead - read0,
        "read",
        ms(),
      );
      return marks;
    }
    case "search": {
      const d = need();
      const [cx, cy] = m.search.center;
      let half = 0.05;
      let loaded = new Map<number, BusinessRow[]>();
      let a = searchBusinesses(loaded, d.meta, m.search);
      for (;;) {
        const box = [cx - half, cy - half * 0.75, cx + half, cy + half * 0.75];
        const ids = tilesInBox(d.dir, box);
        const rows = ids.reduce((n, i) => n + (d.dir[i]?.count ?? 0), 0);
        loaded = await load(ids);
        a = searchBusinesses(loaded, d.meta, m.search);
        if (a.total >= m.search.limit || half * 2 >= SEARCH_MAX_DEG || rows >= SEARCH_ROWS) break;
        half *= 2;
      }
      log("search", JSON.stringify(m.search.query), a.total, "matches", loaded.size, "tiles", ms());
      return a;
    }
    case "card": {
      const d = need();
      let at = m.id ? parseBizId(m.id) : null;
      if (!at) {
        const r = 0.002;
        const loaded = await load(tilesInBox(d.dir, [m.lon - r, m.lat - r, m.lon + r, m.lat + r]));
        at = nearestBusiness(loaded, d.meta, m.lon, m.lat, m.year);
      }
      if (!at) return null;
      const row = (await tile(at.tile))[at.row];
      log("card", m.id ?? "here", row ? "found" : "none", ms());
      return row
        ? { card: cardOfBusiness(row, d.meta), id: `biz:${String(at.tile)}:${String(at.row)}` }
        : null;
    }
  }
}

scope.onmessage = (e) => {
  const { id, req } = e.data as { id: number; req: BusinessesRequest };
  answer(req).then(
    (result) => {
      scope.postMessage({ id, result });
    },
    (err: unknown) => {
      scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
    },
  );
};
