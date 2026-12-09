// tiled-source.ts — a streamed overlay's map data (the terrain and hydro
// discs), served as PMTiles vector tiles. The app range-reads only the handful
// of tiles in the current viewport, at a zoom-appropriate level of detail, so
// RAM and draw cost are bounded by the screen, never the country.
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

// Polygon winding in (lon, lat): outer rings <= 0 (MVT clockwise in lon/lat,
// which projects counter-clockwise in screen y-down), holes >= 0.
function signedRingArea(ring: readonly LonLat[]): number {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (a && b) area += a[0] * b[1] - b[0] * a[1];
  }
  return area / 2;
}

export function normalizePolygon(poly: LonLat[][]): LonLat[][] {
  return poly.map((ring, idx) => {
    const area = signedRingArea(ring);
    const reverse = idx === 0 ? area > 0 : area < 0;
    return reverse ? [...ring].reverse() : ring;
  });
}

// Decode one MVT tile into per-layer feature buckets. feature.toGeoJSON(x,y,z)
// reprojects tile coords back to lon/lat for us: land and water (polygons)
// and rivers (lines). Any layer the tile lacks just yields an empty bucket.
function decodeTile(
  buf: Uint8Array<ArrayBuffer> | ArrayBuffer,
  z: number,
  x: number,
  y: number,
): DecodedTile {
  const tile = new VectorTile(new Pbf(buf)) as VtTile;
  const land: PolyFeature[] = [];
  const water: PolyFeature[] = [];
  const rivers: RiverFeature[] = [];

  const eachFeature = (name: string, fn: (f: VtFeature) => void): void => {
    const layer = tile.layers[name];
    if (!layer) return;
    for (let i = 0; i < layer.length; i++) fn(layer.feature(i));
  };

  // line layer → { pts:[[lon,lat]…] }
  eachFeature("rivers", (f) => {
    const g = f.toGeoJSON(x, y, z).geometry;
    const lines = (g.type === "MultiLineString" ? g.coordinates : [g.coordinates]) as LonLat[][];
    for (const line of lines) if (line.length > 1) rivers.push({ pts: line });
  });

  const roads: TransportRoad[] = [];
  const rail: RiverFeature[] = [];
  const boundaries: RiverFeature[] = [];
  for (const layer of ["roads", "rail", "boundaries"])
    eachFeature(layer, (f) => {
      const g = f.toGeoJSON(x, y, z).geometry;
      const lines = (g.type === "MultiLineString" ? g.coordinates : [g.coordinates]) as LonLat[][];
      for (const pts of lines)
        if (pts.length > 1) {
          if (layer === "boundaries") boundaries.push({ pts });
          else if (layer === "rail") rail.push({ pts });
          else roads.push({ pts, cls: String(f.properties.cls) });
        }
    });
  // polygon layers → { rings:[[[lon,lat]…]…] } (normalized winding so batched
  // fillRule:"winding" keeps adjacent tiles solid without XOR cracks, while
  // holes still punch cleanly inside their polygon)
  const polys =
    (bucket: PolyFeature[]) =>
    (f: VtFeature): void => {
      const g = f.toGeoJSON(x, y, z).geometry;
      const list = (g.type === "MultiPolygon" ? g.coordinates : [g.coordinates]) as LonLat[][][];
      for (const poly of list) if (poly.length) bucket.push({ rings: normalizePolygon(poly) });
    };
  eachFeature("land", polys(land));
  eachFeature("water", polys(water));

  const cities: PlaceLabel[] = [];
  const annotations: PlaceLabel[] = [];
  for (const [layer, bucket] of [
    ["places", cities],
    ["annotations", annotations],
  ] as const)
    eachFeature(layer, (f) => {
      const g = f.toGeoJSON(x, y, z).geometry;
      if (typeof f.properties.name !== "string" || (g.type !== "Point" && g.type !== "MultiPoint"))
        return;
      const points = (g.type === "MultiPoint" ? g.coordinates : [g.coordinates]) as LonLat[];
      for (const [lon, lat] of points) {
        bucket.push({
          name: f.properties.name,
          lon,
          lat,
          pop: 0,
          weight: Number(f.properties.weight) || 0,
        });
      }
    });
  return { land, water, rivers, roads, rail, boundaries, cities, annotations };
}

interface PolyFeature {
  rings: LonLat[][];
}
interface RiverFeature {
  pts: LonLat[];
}
interface PlaceLabel {
  weight: number;
  name: string;
  lon: number;
  lat: number;
  pop: number;
}
interface TransportRoad extends RiverFeature {
  cls: string;
}
interface DecodedTile {
  annotations: PlaceLabel[];
  cities: PlaceLabel[];
  roads: TransportRoad[];
  rail: RiverFeature[];
  boundaries: RiverFeature[];
  land: PolyFeature[];
  water: PolyFeature[];
  rivers: RiverFeature[];
}

const EMPTY_TILE = (): DecodedTile => ({
  land: [],
  water: [],
  rivers: [],
  roads: [],
  rail: [],
  boundaries: [],
  annotations: [],
  cities: [],
});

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

/** A view's tiles above this many are cut to the screen's. */
const MAX_TILES = 400;

export class TiledSource {
  pm: PmTilesHandle;
  minZoom: number;
  maxZoom: number;
  onLoad: () => void;
  cache: Map<string, TileCacheEntry>;
  land: PolyFeature[];
  water: PolyFeature[];
  rivers: RiverFeature[];
  roads: TransportRoad[] = [];
  rail: RiverFeature[] = [];
  boundaries: RiverFeature[] = [];
  cities: PlaceLabel[] = [];
  annotations: PlaceLabel[] = [];
  z: number;
  /** Which loaded tiles the last refresh collected ("z/x/y" keys): the same
   *  signature means the same features. */
  signature: string;
  // The last view's tiles, its screen's, and the loaded tiles shown.
  #want: string[] = [];
  #screen = new Set<string>();
  #shown = new Set<string>();

  constructor(
    pm: PmTilesHandle,
    { minZoom, maxZoom, onLoad }: { minZoom: number; maxZoom: number; onLoad?: () => void },
  ) {
    this.pm = pm;
    this.minZoom = minZoom;
    this.maxZoom = maxZoom;
    this.onLoad = onLoad || (() => {});
    this.cache = new Map(); // "z/x/y" -> { state, data }
    this.land = []; // features for the current viewport (loaded tiles)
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

  // The tiles a view needs at zoom z: the screen grown by `margin` of its
  // size on every side (a "z/x/y" key list), or the screen alone when that
  // would be more than MAX_TILES.
  #tiles(
    W: number,
    H: number,
    unproject: (x: number, y: number) => LonLat,
    z: number,
    margin: number,
  ): string[] {
    const n = 1 << z;
    const range = (m: number) => {
      const mx = W * m;
      const my = H * m;
      const corners = [
        unproject(-mx, -my),
        unproject(W + mx, -my),
        unproject(-mx, H + my),
        unproject(W + mx, H + my),
      ];
      const lons = corners.map((c) => c[0]);
      const lats = corners.map((c) => c[1]);
      return {
        xmin: clamp(lon2tx(Math.min(...lons), z), 0, n - 1),
        xmax: clamp(lon2tx(Math.max(...lons), z), 0, n - 1),
        ymin: clamp(lat2ty(Math.max(...lats), z), 0, n - 1),
        ymax: clamp(lat2ty(Math.min(...lats), z), 0, n - 1),
      };
    };
    const area = (r: ReturnType<typeof range>) => (r.xmax - r.xmin + 1) * (r.ymax - r.ymin + 1);
    let r = range(margin);
    if (area(r) > MAX_TILES) r = range(0);
    // Safety cap: at the matched zoom a screenful is tens of tiles.
    if (area(r) > MAX_TILES) {
      r.xmax = Math.min(r.xmax, r.xmin + 19);
      r.ymax = Math.min(r.ymax, r.ymin + 19);
    }
    const keys: string[] = [];
    for (let x = r.xmin; x <= r.xmax; x++)
      for (let y = r.ymin; y <= r.ymax; y++) keys.push(`${String(z)}/${String(x)}/${String(y)}`);
    return keys;
  }

  // Recompute the tile set for the current view. Synchronous: starts loads
  // for the tiles the view grown by `margin` needs (each calls onLoad when it
  // lands on screen), and shows the loaded ones in land/water/rivers. The set
  // shown is kept while it still covers the screen, so a pan that crosses
  // tile edges does not change `signature` and the map moves what it built
  // instead of rebuilding per tile; a newer set waits for the next rebuild
  // (`adoptHeld`) or for the screen to leave what is shown.
  refresh(W: number, H: number, unproject: (x: number, y: number) => LonLat, margin = 0): void {
    const z = this.zoomFor(W, unproject);
    this.z = z;
    const want = this.#tiles(W, H, unproject, z, margin);
    for (const key of want) {
      if (this.cache.has(key)) continue;
      this.cache.set(key, { state: "loading", data: null });
      const [tz, tx, ty] = key.split("/").map(Number);
      this._load(tz ?? z, tx ?? 0, ty ?? 0, key).catch((error: unknown) => {
        console.warn("[atlas] tile update failed:", error);
      });
    }
    this.#want = want;
    this.#screen = new Set(this.#tiles(W, H, unproject, z, 0));
    if (!this.#covers()) this.#show(want);
  }

  // Whether the set shown holds the screen: some of its tiles, and every one
  // of them that has loaded. A set with none of them (after a jump or a zoom)
  // is another place's: what has loaded here is shown instead, as before.
  #covers(): boolean {
    let some = false;
    for (const key of this.#screen) {
      if (this.#shown.has(key)) {
        some = true;
        continue;
      }
      if (this.cache.get(key)?.state === "done") return false;
    }
    return some;
  }

  // Shows the loaded tiles of `keys`: the features, the signature.
  #show(keys: readonly string[]): void {
    const land: PolyFeature[] = [];
    const water: PolyFeature[] = [];
    const rivers: RiverFeature[] = [];
    const roads: TransportRoad[] = [];
    const rail: RiverFeature[] = [];
    const boundaries: RiverFeature[] = [];
    const cities: PlaceLabel[] = [];
    const annotations: PlaceLabel[] = [];
    const done: string[] = [];
    for (const key of keys) {
      const e = this.cache.get(key);
      if (e?.state !== "done" || !e.data) continue;
      done.push(key);
      for (const c of e.data.annotations) annotations.push(c);
      for (const c of e.data.cities) cities.push(c);
      for (const r of e.data.roads) roads.push(r);
      for (const r of e.data.boundaries) boundaries.push(r);
      for (const r of e.data.rail) rail.push(r);
      for (const f of e.data.land) land.push(f);
      for (const f of e.data.water) water.push(f);
      for (const r of e.data.rivers) rivers.push(r);
    }
    this.land = land;
    this.water = water;
    this.rivers = rivers;
    this.roads = roads;
    this.boundaries = boundaries;
    this.rail = rail;
    this.annotations = annotations;
    this.cities = cities.sort((a, b) => b.weight - a.weight);
    this.#shown = new Set(done);
    this.signature = done.join(" ");
  }

  /** Shows the loaded tiles of the last view's set: the engine calls this when
   *  it rebuilds anyway. True when `signature` changed. */
  adoptHeld(): boolean {
    const before = this.signature;
    this.#show(this.#want);
    return this.signature !== before;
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
    // A tile that lands off screen waits for the next rebuild.
    if (this.#screen.has(key)) this.onLoad();
  }
}

// Open a PMTiles archive from a Blob (the mounted disc file).
/** @param {Blob} blob @param {{ onLoad?: () => void }} [opts] */
export async function openTiledSource(blob: Blob, { onLoad }: { onLoad?: () => void } = {}) {
  const pm = new PMTiles(new BlobSource(blob));
  const header = await pm.getHeader();
  return new TiledSource(pm, { minZoom: header.minZoom, maxZoom: header.maxZoom, onLoad });
}
