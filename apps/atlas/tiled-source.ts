// tiled-source.js — the vintage-edition map data, served as PMTiles vector tiles.
//
// The legacy TIGER vintages (atlas-1992/2000/2006) are FAR too dense to load as
// one array (the 1992 national set is ~29.5M road segments). Instead each year
// ships a PMTiles archive (built by scripts/atlas/build-tiger-edition.mjs
// --ndjson → tippecanoe). The app range-reads only the handful of tiles in the
// current viewport, at a zoom-appropriate level of detail — interstates at the
// national view, every street only once you zoom into a city. RAM + draw cost
// are bounded by the screen, never the country, so it can't freeze.
//
// Backed by a Blob (the mounted disc file) via blob.slice range reads, so the
// 2GB archive is never loaded whole — one fetch per visible tile (~KB each).
//
// This module is reached transitively from atlas/index.ts + view.ts (both
// no-DOM-gated — tsconfig.nodom.json, lib omits "dom") via data-source.ts, so
// its own types must not name a real DOM type either — plain structural
// interfaces (VtTile/VtLayer/VtFeature) describe the vendored VectorTile
// surface instead of relying on its (untyped, minified) inferred shape.

import { PMTiles, VectorTile, Pbf } from "../../vendor/atlas-tiles/atlas-tiles.mjs";

// A PMTiles byte source backed by a Blob — range reads via slice(), no full load.
class BlobSource {
  blob: Blob;
  _key: string;

  constructor(blob: Blob, key = "atlas") {
    this.blob = blob;
    this._key = key;
  }
  getKey() {
    return this._key;
  }
  async getBytes(offset: number, length: number) {
    const data = await this.blob.slice(offset, offset + length).arrayBuffer();
    return { data };
  }
}

// web-mercator tile indices for a lon/lat at zoom z
const lon2tx = (lon: number, z: number) => Math.floor(((lon + 180) / 360) * (1 << z));
const lat2ty = (lat: number, z: number) => {
  const r = (Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * (1 << z));
};
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

// A decoded lon/lat pair, as toGeoJSON() reprojects tile-local coordinates.
type LonLat = [number, number];

// Structural view of the vendored @mapbox/vector-tile surface this module
// reads (vendor/atlas-tiles/atlas-tiles.mjs's VectorTile/VectorTileLayer/
// VectorTileFeature — untyped/minified, so its own inferred shape isn't
// useful here). `toGeoJSON`'s geometry.coordinates stays `unknown`: its real
// depth varies by geometry type (Point vs LineString vs Polygon), narrowed
// per call site below via the sibling `geometry.type` discriminant.
interface VtGeoJsonFeature {
  geometry: { type: string; coordinates: unknown };
}
interface VtFeature {
  properties: Record<string, unknown>;
  toGeoJSON(x: number, y: number, z: number): VtGeoJsonFeature;
}
interface VtLayer {
  length: number;
  feature(i: number): VtFeature;
}
interface VtTile {
  layers: Record<string, VtLayer | undefined>;
}

// Decode one MVT tile into per-layer feature buckets. feature.toGeoJSON(x,y,z)
// reprojects tile coords back to lon/lat for us. Handles the two archive shapes
// the app streams:
//   • road discs (vintage TIGER): roads (lines, w/ cls) + places (points)
//   • terrain disc (detailed water/land): land + water (polygons) + rivers (lines)
// Any layer the tile lacks just yields an empty bucket, so one decoder serves
// both archive types.
function decodeTile(
  buf: Uint8Array<ArrayBuffer> | ArrayBuffer,
  z: number,
  x: number,
  y: number,
): DecodedTile {
  const tile = new VectorTile(new Pbf(buf)) as VtTile;
  const roads: RoadFeature[] = [];
  const places: CityFeature[] = [];
  const land: PolyFeature[] = [];
  const water: PolyFeature[] = [];
  const rivers: RiverFeature[] = [];

  const eachFeature = (name: string, fn: (f: VtFeature) => void): void => {
    const layer = tile.layers[name];
    if (!layer) return;
    for (let i = 0; i < layer.length; i++) fn(layer.feature(i));
  };

  // line layers → { pts:[[lon,lat]…] } (roads also carry a CFCC class)
  eachFeature("roads", (f) => {
    const g = f.toGeoJSON(x, y, z).geometry;
    const cls = f.properties.cls;
    const lines = (g.type === "MultiLineString" ? g.coordinates : [g.coordinates]) as LonLat[][];
    for (const line of lines) if (line.length > 1) roads.push({ pts: line, cls });
  });
  eachFeature("rivers", (f) => {
    const g = f.toGeoJSON(x, y, z).geometry;
    const lines = (g.type === "MultiLineString" ? g.coordinates : [g.coordinates]) as LonLat[][];
    for (const line of lines) if (line.length > 1) rivers.push({ pts: line });
  });

  // point layer → { lon, lat, name }
  eachFeature("places", (f) => {
    const [lon, lat] = f.toGeoJSON(x, y, z).geometry.coordinates as LonLat;
    places.push({ lon, lat, name: f.properties.name, pop: 0 });
  });

  // polygon layers → { rings:[[[lon,lat]…]…] } (rings grouped per polygon so
  // evenodd fill punches holes; matches world.json's shape for drawRings reuse)
  const polys =
    (bucket: PolyFeature[]) =>
    (f: VtFeature): void => {
      const g = f.toGeoJSON(x, y, z).geometry;
      const list = (g.type === "MultiPolygon" ? g.coordinates : [g.coordinates]) as LonLat[][][];
      for (const poly of list) if (poly.length) bucket.push({ rings: poly });
    };
  eachFeature("land", polys(land));
  eachFeature("water", polys(water));

  return { roads, places, land, water, rivers };
}

interface RoadFeature {
  pts: LonLat[];
  cls: unknown;
}
interface CityFeature {
  lon: number;
  lat: number;
  name: unknown;
  pop: number;
}
interface PolyFeature {
  rings: LonLat[][];
}
interface RiverFeature {
  pts: LonLat[];
}
interface DecodedTile {
  roads: RoadFeature[];
  places: CityFeature[];
  land: PolyFeature[];
  water: PolyFeature[];
  rivers: RiverFeature[];
}

const EMPTY_TILE = (): DecodedTile => ({ roads: [], places: [], land: [], water: [], rivers: [] });

// Structural view of the vendored PMTiles instance this module reads.
type PmTilesHandle = {
  getHeader: () => Promise<{ minZoom: number; maxZoom: number }>;
  getZxy: (
    z: number,
    x: number,
    y: number,
  ) => Promise<{ data: Uint8Array<ArrayBuffer> | ArrayBuffer } | undefined>;
};
type TileCacheEntry = {
  state: "loading" | "done" | "error";
  data: ReturnType<typeof decodeTile> | null;
};

export class TiledSource {
  pm: PmTilesHandle;
  minZoom: number;
  maxZoom: number;
  onLoad: () => void;
  cache: Map<string, TileCacheEntry>;
  roads: RoadFeature[];
  cities: CityFeature[];
  land: PolyFeature[];
  water: PolyFeature[];
  rivers: RiverFeature[];
  z: number;
  /** Which loaded tiles the last refresh collected ("z/x/y" keys): the same
   *  signature means the same features. */
  signature: string;

  constructor(
    pm: PmTilesHandle,
    { minZoom, maxZoom, onLoad }: { minZoom: number; maxZoom: number; onLoad?: () => void },
  ) {
    this.pm = pm;
    this.minZoom = minZoom;
    this.maxZoom = maxZoom;
    this.onLoad = onLoad || (() => {});
    this.cache = new Map(); // "z/x/y" -> { state, data }
    this.roads = []; // features for the current viewport (loaded tiles)
    this.cities = [];
    this.land = []; // terrain-disc polygon/line buckets (empty for road discs)
    this.water = [];
    this.rivers = [];
    this.z = minZoom;
    this.signature = "";
  }

  // Pick the tile zoom whose resolution matches the screen, from the lon span.
  zoomFor(W: number, unproject: (x: number, y: number) => LonLat): number {
    const left = unproject(0, 0)[0];
    const right = unproject(W, 0)[0];
    const degPerPx = Math.abs(right - left) / Math.max(1, W);
    const z = Math.round(Math.log2(360 / (256 * degPerPx)));
    return clamp(z, this.minZoom, this.maxZoom);
  }

  // Recompute the visible tile set for the current view. Synchronous: collects
  // already-loaded tiles into this.roads/this.cities and kicks async loads for
  // the rest (which call onLoad → redraw when they arrive).
  refresh(W: number, H: number, unproject: (x: number, y: number) => LonLat): void {
    const z = this.zoomFor(W, unproject);
    this.z = z;
    const lons = [unproject(0, 0)[0], unproject(W, 0)[0], unproject(0, H)[0], unproject(W, H)[0]];
    const lats = [unproject(0, 0)[1], unproject(W, 0)[1], unproject(0, H)[1], unproject(W, H)[1]];
    const n = 1 << z;
    let xmin = clamp(lon2tx(Math.min(...lons), z), 0, n - 1);
    let xmax = clamp(lon2tx(Math.max(...lons), z), 0, n - 1);
    let ymin = clamp(lat2ty(Math.max(...lats), z), 0, n - 1);
    let ymax = clamp(lat2ty(Math.min(...lats), z), 0, n - 1);
    // safety cap — at the matched zoom this is a screenful (~tens of tiles)
    if ((xmax - xmin + 1) * (ymax - ymin + 1) > 400) {
      xmax = Math.min(xmax, xmin + 19);
      ymax = Math.min(ymax, ymin + 19);
    }

    const roads: RoadFeature[] = [];
    const cities: CityFeature[] = [];
    const land: PolyFeature[] = [];
    const water: PolyFeature[] = [];
    const rivers: RiverFeature[] = [];
    const done: string[] = [];
    for (let x = xmin; x <= xmax; x++) {
      for (let y = ymin; y <= ymax; y++) {
        const key = `${String(z)}/${String(x)}/${String(y)}`;
        let e = this.cache.get(key);
        if (!e) {
          e = { state: "loading", data: null };
          this.cache.set(key, e);
          this._load(z, x, y, key).catch((error: unknown) => {
            console.warn("[atlas] tile update failed:", error);
          });
        }
        if (e.state === "done" && e.data) {
          done.push(key);
          for (const r of e.data.roads) roads.push(r);
          for (const p of e.data.places) cities.push(p);
          for (const f of e.data.land) land.push(f);
          for (const f of e.data.water) water.push(f);
          for (const r of e.data.rivers) rivers.push(r);
        }
      }
    }
    this.roads = roads;
    this.cities = cities;
    this.land = land;
    this.water = water;
    this.rivers = rivers;
    this.signature = done.join(" ");
  }

  async _load(z: number, x: number, y: number, key: string): Promise<void> {
    const e = this.cache.get(key);
    if (!e) return;
    try {
      const res = await this.pm.getZxy(z, x, y);
      e.data = res ? decodeTile(res.data, z, x, y) : EMPTY_TILE();
      e.state = "done";
    } catch {
      e.state = "error";
      e.data = EMPTY_TILE();
    }
    this.onLoad();
  }
}

// Open a PMTiles archive from a Blob (the mounted disc file).
/** @param {Blob} blob @param {{ onLoad?: () => void }} [opts] */
export async function openTiledSource(blob: Blob, { onLoad }: { onLoad?: () => void } = {}) {
  const pm = new PMTiles(new BlobSource(blob));
  const header = await pm.getHeader();
  return new TiledSource(pm, { minZoom: header.minZoom, maxZoom: header.maxZoom, onLoad });
}
