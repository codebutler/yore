// places-worker.ts — the Places disc's module worker (spec ruling 7): it
// holds the disc's features and elevation grid and answers everything that
// reads them, so the page never parses 600k features or inflates a grid
// cell. places-source.ts is its client.
//
// Protocol, request { id, req: { type, … } } → response { id, result } | { id, error }:
//   open    { features: Blob, elevation: Blob } → { count }
//   route   { line: [lon, lat][] | null } → null (the route Find and the
//           profile measure against; null forgets it)
//   search  PlaceSearch less `along` (`alongMiles` set uses the route) → PlaceAnswer
//   pois    { box, kinds, year } → Poi[]
//   card    { lon, lat, id?, name?, year } → { card: PlaceCard | null, ground: number | null }
//           (`ground`: the grid's metres at the point)
//   profile { line } → Profile | null (that line's; null for under two points)
//
// `localStorage["yore.atlas.placesDebug"]="1"` (sent as `debug` on open)
// logs `[atlas-places]` lines: each request's kind, ms and counts. DOM-free.

import { inflate } from "./tiger/format.ts";
import { inflateRaw } from "./tiger/codec.ts";
import { promiseLru } from "./tiger/promise-lru.ts";
import { alongRoute, type AlongRoute } from "./places/along-route.ts";
import {
  cellOf,
  cellSamples,
  decodeFeatures,
  decodeParksBody,
  readElevationIndex,
  readParksHeader,
  sampleCell,
  type ElevationIndex,
  type ParksTable,
  type PoiKind,
} from "./places/format.ts";
import {
  buildPlacesIndex,
  cardOf,
  cardRow,
  parkAt,
  parkCardOf,
  parksInBox,
  parksShownIn,
  poisInBox,
  profileOf,
  profilePoints,
  searchPlaces,
  type PlaceSearch,
  type PlacesIndex,
} from "./places/model.ts";

export type PlacesRequest =
  | { type: "open"; features: Blob; elevation: Blob; parks?: Blob; debug?: boolean }
  | { type: "route"; line: [number, number][] | null }
  | { type: "search"; search: Omit<PlaceSearch, "along"> }
  | { type: "pois"; box: [number, number, number, number]; kinds: PoiKind[]; year: number | null }
  | {
      type: "parks";
      box: [number, number, number, number];
      year: number | null;
      includeLocal: boolean;
    }
  | { type: "card"; lon: number; lat: number; id?: string; name?: string; year: number | null }
  | { type: "profile"; line: [number, number][] };

interface WorkerScope {
  onmessage: ((e: { data: unknown }) => void) | null;
  postMessage(m: unknown): void;
}
const scope = self as unknown as WorkerScope;

let index: PlacesIndex | null = null;
let elevation: { bytes: Uint8Array; index: ElevationIndex } | null = null;
let parks: ParksTable | null = null;
let route: { along: AlongRoute; line: [number, number][] } | null = null;
let debug = false;
// 256 cells of 61×61 samples is 1.9 MB.
const cells = promiseLru<string, Int16Array | null>({
  count: 256,
  bytes: 4 << 20,
  sizeOf: (v) => v?.byteLength ?? 0,
});

function log(...a: unknown[]): void {
  if (debug) console.debug("[atlas-places]", ...a);
}

/** A grid cell's samples, or null when the disc has none there. */
function cell(west: number, south: number): Promise<Int16Array | null> {
  const key = `${String(west)},${String(south)}`;
  return cells.get(key, async () => {
    const e = elevation;
    const at = e?.index.cells.get(key);
    if (!e || !at) return null;
    return cellSamples(await inflateRaw(e.bytes.subarray(at[0], at[0] + at[1])), e.index.spd);
  });
}

/** Loads every cell the points need, then samples synchronously. */
async function sampler(points: readonly { lon: number; lat: number }[]) {
  const loaded = new Map<string, Int16Array | null>();
  for (const p of points) {
    const [w, s] = cellOf(p.lon, p.lat);
    const key = `${String(w)},${String(s)}`;
    if (!loaded.has(key)) loaded.set(key, await cell(w, s));
  }
  const spd = elevation?.index.spd ?? 60;
  return (lon: number, lat: number): number | null => {
    const [w, s] = cellOf(lon, lat);
    const samples = loaded.get(`${String(w)},${String(s)}`);
    return samples ? sampleCell(samples, spd, w, s, lon, lat) : null;
  };
}

function need(): PlacesIndex {
  if (!index) throw new Error("places: the disc is not open");
  return index;
}

async function answer(m: PlacesRequest): Promise<unknown> {
  const t0 = performance.now();
  switch (m.type) {
    case "open": {
      debug = m.debug === true;
      const [text, bytes, parkBytes] = await Promise.all([
        inflate(m.features),
        m.elevation.arrayBuffer(),
        m.parks ? m.parks.arrayBuffer() : Promise.resolve(null),
      ]);
      index = buildPlacesIndex(decodeFeatures(JSON.parse(text)));
      const b = new Uint8Array(bytes);
      elevation = { bytes: b, index: readElevationIndex(b) };
      if (parkBytes) {
        const pb = new Uint8Array(parkBytes);
        const hdr = readParksHeader(pb);
        parks = decodeParksBody(await inflateRaw(pb.subarray(hdr.bodyOffset)));
      } else {
        parks = null;
      }
      log(
        "open",
        index.table.count,
        "features",
        elevation.index.cells.size,
        "cells",
        `${(performance.now() - t0).toFixed(0)} ms`,
      );
      return { count: index.table.count };
    }
    case "route": {
      const along = m.line ? alongRoute(m.line) : null;
      route = along && m.line ? { along, line: m.line } : null;
      log(
        "route",
        m.line?.length ?? 0,
        "points",
        route ? `${route.along.miles.toFixed(0)} mi` : "",
      );
      return null;
    }
    case "search": {
      const a = searchPlaces(need(), { ...m.search, along: route?.along ?? null });
      log(
        "search",
        JSON.stringify(m.search.query),
        a.total,
        "matches",
        `${(performance.now() - t0).toFixed(1)} ms`,
      );
      return a;
    }
    case "pois": {
      const p = poisInBox(need(), m.box, new Set(m.kinds), m.year);
      log("pois", m.kinds.join(","), p.length, `${(performance.now() - t0).toFixed(1)} ms`);
      return p;
    }
    case "parks": {
      const out = parks
        ? parksInBox(parks, m.box, m.year, m.includeLocal)
        : { xy: [], starts: [], polyStarts: [], parks: 0, truncated: false };
      log("parks", out.parks, `${(performance.now() - t0).toFixed(1)} ms`);
      return out;
    }
    case "card": {
      const ix = need();
      const i = cardRow(ix, m);
      const park =
        i === null && !m.id && !m.name && parks && parksShownIn(m.year)
          ? parkAt(parks, m.lon, m.lat)
          : null;
      const sample = await sampler([m]);
      const ground = sample(m.lon, m.lat);
      log("card", i ?? park, ground);
      return {
        card:
          i !== null
            ? cardOf(ix.table, i)
            : park !== null && parks
              ? parkCardOf(parks, park)
              : null,
        ground: ground === null ? null : Math.round(ground),
      };
    }
    case "profile": {
      const along = alongRoute(m.line);
      if (!along) return null;
      const sample = await sampler(profilePoints(along));
      const p = profileOf(need(), along, m.line, sample);
      log(
        "profile",
        p.samples.length,
        "samples",
        p.labels.length,
        "labels",
        `${(performance.now() - t0).toFixed(0)} ms`,
      );
      return p;
    }
  }
}

scope.onmessage = (e) => {
  const { id, req } = e.data as { id: number; req: PlacesRequest };
  answer(req).then(
    (result) => {
      scope.postMessage({ id, result });
    },
    (err: unknown) => {
      scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
    },
  );
};
