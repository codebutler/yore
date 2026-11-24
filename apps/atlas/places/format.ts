// The Places disc's shared vocabulary (atlas-places, docs/superpowers/specs/
// 2026-11-22-atlas-places-design.md): which feature classes it keeps and
// what each one is called, the columnar features file, and the ATE1
// elevation grid. Pure and headless, no node: imports (the builder, the
// places worker and the page all import it).

import { atIndex } from "../must.ts";

/** A Layers › Points of interest switch. */
export type PoiKind = "parks" | "restAreas" | "airports" | "campgrounds" | "historic";
export const POI_KINDS: readonly PoiKind[] = [
  "parks",
  "restAreas",
  "airports",
  "campgrounds",
  "historic",
];

/** One class the disc keeps: its name on disc, the card's word for it, the
 *  words a Find query names it by, and the POI switch it belongs to. */
export interface PlaceClassInfo {
  /** The name in the features file's `classes` table. */
  name: string;
  /** The card's and Find's word ("Gap or pass"). */
  label: string;
  /** Lower-case words or phrases a query lists the whole class by. */
  words: readonly string[];
  poi?: PoiKind;
  /** Listed in Find's Places group (a populated place is not: Find's
   *  Cities come from the edition). */
  searchable: boolean;
  /** Its age is unknown and it is a modern thing (GNIS 2021): kept off a
   *  year's map before 2021 (spec ruling 10). */
  modern: boolean;
}

/** GNIS 2021's file date: modern POIs show on year maps from this year. */
export const MODERN_YEAR = 2021;

/** Every class on the disc, in the order the builder writes them. */
export const PLACE_CLASSES: readonly PlaceClassInfo[] = [
  {
    name: "Summit",
    label: "Summit",
    words: ["summit", "summits", "peak", "peaks", "mountain", "mountains"],
    searchable: true,
    modern: false,
  },
  {
    name: "Gap",
    label: "Gap or pass",
    words: ["gap", "gaps", "pass", "passes"],
    searchable: true,
    modern: false,
  },
  { name: "Lake", label: "Lake", words: ["lake", "lakes"], searchable: true, modern: false },
  {
    name: "Reservoir",
    label: "Reservoir",
    words: ["reservoir", "reservoirs"],
    searchable: true,
    modern: false,
  },
  {
    name: "Falls",
    label: "Falls",
    words: ["falls", "waterfall", "waterfalls"],
    searchable: true,
    modern: false,
  },
  {
    name: "Glacier",
    label: "Glacier",
    words: ["glacier", "glaciers"],
    searchable: true,
    modern: false,
  },
  { name: "Arch", label: "Arch", words: ["arch", "arches"], searchable: true, modern: false },
  {
    name: "Crater",
    label: "Crater",
    words: ["crater", "craters"],
    searchable: true,
    modern: false,
  },
  {
    name: "Island",
    label: "Island",
    words: ["island", "islands"],
    searchable: true,
    modern: false,
  },
  { name: "Beach", label: "Beach", words: ["beach", "beaches"], searchable: true, modern: false },
  {
    name: "Park",
    label: "Park",
    words: ["park", "parks"],
    poi: "parks",
    searchable: true,
    modern: true,
  },
  {
    name: "Airport",
    label: "Airport",
    words: ["airport", "airports", "airfield", "airfields"],
    poi: "airports",
    searchable: true,
    modern: true,
  },
  {
    name: "Campground",
    label: "Campground",
    words: ["campground", "campgrounds", "camping"],
    poi: "campgrounds",
    searchable: true,
    modern: true,
  },
  {
    name: "Rest area",
    label: "Rest area",
    words: ["rest area", "rest areas", "rest stop", "rest stops"],
    poi: "restAreas",
    searchable: true,
    modern: true,
  },
  {
    name: "Historic site",
    label: "Historic site",
    words: ["historic site", "historic sites", "national register", "historic places"],
    poi: "historic",
    searchable: true,
    // Its age is known: drawn on a year's map once listed (ruling 10).
    modern: false,
  },
  {
    name: "Populated Place",
    label: "Populated place",
    words: [],
    searchable: false,
    modern: false,
  },
];

export const CLASS_BY_NAME: ReadonlyMap<string, PlaceClassInfo> = new Map(
  PLACE_CLASSES.map((c) => [c.name, c]),
);

/** Elevation unknown, in the `elev` column. */
export const NO_ELEV = -9999;
/** `flag` bit: a National Historic Landmark. */
export const FLAG_NHL = 1;

/** One feature as the builder hands it to `encodeFeatures`. */
export interface PlaceRow {
  id: number;
  name: string;
  /** A `PLACE_CLASSES` name. */
  cls: string;
  /** USPS code ("CT"). */
  state: string;
  /** The county's name without "County" ("Middlesex"), or "". */
  county: string;
  lon: number;
  lat: number;
  /** Metres, or null. */
  elev: number | null;
  /** 2010 census population, or 0. */
  pop: number;
  /** National Register certification year, or 0. */
  year: number;
  nhl: boolean;
}

/** features.json.gz: parallel columns over string tables. */
export interface FeatureColumns {
  version: 1;
  classes: string[];
  states: string[];
  counties: string[];
  id: number[];
  name: string[];
  cls: number[];
  st: number[];
  co: number[];
  /** 1e-5 degree integers. */
  lon: number[];
  lat: number[];
  elev: number[];
  pop: number[];
  year: number[];
  flag: number[];
}

const E5 = 1e5;
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The rows as columns, deterministic: rows sorted by class (table order),
 * state, name, then id; string tables sorted.
 */
export function encodeFeatures(rows: readonly PlaceRow[]): FeatureColumns {
  const classIndex = new Map(PLACE_CLASSES.map((c, i) => [c.name, i]));
  for (const r of rows)
    if (!classIndex.has(r.cls)) throw new Error(`places: unknown class ${r.cls} (${r.name})`);
  const sorted = rows
    .slice()
    .sort(
      (a, b) =>
        (classIndex.get(a.cls) ?? 0) - (classIndex.get(b.cls) ?? 0) ||
        byText(a.state, b.state) ||
        byText(a.name, b.name) ||
        a.id - b.id,
    );
  const states = [...new Set(sorted.map((r) => r.state))].sort(byText);
  const counties = [...new Set(sorted.map((r) => r.county))].sort(byText);
  const stIndex = new Map(states.map((s, i) => [s, i]));
  const coIndex = new Map(counties.map((s, i) => [s, i]));
  const out: FeatureColumns = {
    version: 1,
    classes: PLACE_CLASSES.map((c) => c.name),
    states,
    counties,
    id: [],
    name: [],
    cls: [],
    st: [],
    co: [],
    lon: [],
    lat: [],
    elev: [],
    pop: [],
    year: [],
    flag: [],
  };
  for (const r of sorted) {
    out.id.push(r.id);
    out.name.push(r.name);
    out.cls.push(classIndex.get(r.cls) ?? 0);
    out.st.push(stIndex.get(r.state) ?? 0);
    out.co.push(coIndex.get(r.county) ?? 0);
    out.lon.push(Math.round(r.lon * E5));
    out.lat.push(Math.round(r.lat * E5));
    out.elev.push(r.elev === null ? NO_ELEV : Math.round(r.elev));
    out.pop.push(r.pop);
    out.year.push(r.year);
    out.flag.push(r.nhl ? FLAG_NHL : 0);
  }
  return out;
}

/** The features file decoded: typed columns the worker searches. */
export interface PlacesTable {
  count: number;
  classes: PlaceClassInfo[];
  states: string[];
  counties: string[];
  id: Float64Array;
  name: string[];
  /** Lower-cased names, as search compares them. */
  lower: string[];
  cls: Uint8Array;
  st: Uint16Array;
  co: Uint16Array;
  /** Degrees. */
  lon: Float64Array;
  lat: Float64Array;
  elev: Int16Array;
  pop: Uint32Array;
  year: Uint16Array;
  flag: Uint8Array;
}

function numbers(v: unknown, n: number, what: string): number[] {
  if (!Array.isArray(v) || v.length !== n || v.some((x) => typeof x !== "number"))
    throw new TypeError(`places: column ${what} is not ${String(n)} numbers`);
  return v as number[];
}
function strings(v: unknown, what: string): string[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string"))
    throw new TypeError(`places: ${what} is not a list of strings`);
  return v as string[];
}

/** features.json.gz's parsed JSON, checked, as typed columns. */
export function decodeFeatures(json: unknown): PlacesTable {
  if (typeof json !== "object" || json === null) throw new TypeError("places: no features object");
  const o = json as Record<string, unknown>;
  if (o["version"] !== 1) throw new TypeError(`places: features version ${String(o["version"])}`);
  const name = strings(o["name"], "name");
  const n = name.length;
  const classes = strings(o["classes"], "classes").map((c) => {
    const info = CLASS_BY_NAME.get(c);
    if (!info) throw new TypeError(`places: unknown class ${c}`);
    return info;
  });
  const cls = numbers(o["cls"], n, "cls");
  for (const c of cls)
    if (c < 0 || c >= classes.length) throw new TypeError(`places: class ${String(c)}`);
  return {
    count: n,
    classes,
    states: strings(o["states"], "states"),
    counties: strings(o["counties"], "counties"),
    id: Float64Array.from(numbers(o["id"], n, "id")),
    name,
    lower: name.map((s) => s.toLowerCase()),
    cls: Uint8Array.from(cls),
    st: Uint16Array.from(numbers(o["st"], n, "st")),
    co: Uint16Array.from(numbers(o["co"], n, "co")),
    lon: Float64Array.from(numbers(o["lon"], n, "lon"), (v) => v / E5),
    lat: Float64Array.from(numbers(o["lat"], n, "lat"), (v) => v / E5),
    elev: Int16Array.from(numbers(o["elev"], n, "elev")),
    pop: Uint32Array.from(numbers(o["pop"], n, "pop")),
    year: Uint16Array.from(numbers(o["year"], n, "year")),
    flag: Uint8Array.from(numbers(o["flag"], n, "flag")),
  };
}

/** Feature `i`'s class. */
export function classOf(t: PlacesTable, i: number): PlaceClassInfo {
  return atIndex(t.classes, atIndex(t.cls, i));
}

// ── elevation.bin ("ATE1") ─────────────────────────────────────────────
//
// Little-endian: "ATE1", u16 samples per degree, u16 0, u32 cells, then per
// cell i16 west, i16 south, u32 offset, u32 length (offset from the file's
// start); then each cell's (spd+1)² int16 samples, north row first, west
// column first, edges shared with the neighbours, deflate-raw.

export const ELEV_MAGIC = "ATE1";
/** ETOPO1's samples per degree. */
export const SAMPLES_PER_DEGREE = 60;
/** No data in a sample (ETOPO1's own). */
export const ELEV_NODATA = -32768;

export interface ElevationCell {
  west: number;
  south: number;
  /** (spd+1)² samples, north row first. */
  samples: Int16Array;
}

/** The cells as one ATE1 file; `deflate` is deflate-raw. Cells are written
 *  sorted by south, then west (deterministic). */
export function encodeElevation(
  cells: readonly ElevationCell[],
  spd: number,
  deflate: (b: Uint8Array) => Uint8Array,
): Uint8Array {
  const side = spd + 1;
  const sorted = cells.slice().sort((a, b) => a.south - b.south || a.west - b.west);
  const blobs = sorted.map((c) => {
    if (c.samples.length !== side * side)
      throw new Error(
        `elevation: cell ${String(c.west)},${String(c.south)} has ${String(c.samples.length)} samples`,
      );
    const raw = new Uint8Array(side * side * 2);
    const dv = new DataView(raw.buffer);
    c.samples.forEach((v, i) => {
      dv.setInt16(i * 2, v, true);
    });
    return deflate(raw);
  });
  const head = 12 + sorted.length * 12;
  const total = head + blobs.reduce((s, b) => s + b.length, 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) out[i] = ELEV_MAGIC.charCodeAt(i);
  dv.setUint16(4, spd, true);
  dv.setUint32(8, sorted.length, true);
  let at = head;
  sorted.forEach((c, i) => {
    const b = atIndex(blobs, i);
    const e = 12 + i * 12;
    dv.setInt16(e, c.west, true);
    dv.setInt16(e + 2, c.south, true);
    dv.setUint32(e + 4, at, true);
    dv.setUint32(e + 8, b.length, true);
    out.set(b, at);
    at += b.length;
  });
  return out;
}

/** An ATE1 file's directory: where each cell's block is. */
export interface ElevationIndex {
  spd: number;
  /** `${west},${south}` → [offset, length]. */
  cells: Map<string, [number, number]>;
}

export function readElevationIndex(bytes: Uint8Array): ElevationIndex {
  const magic = String.fromCharCode(...bytes.subarray(0, 4));
  if (magic !== ELEV_MAGIC) throw new TypeError(`elevation: magic ${JSON.stringify(magic)}`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const spd = dv.getUint16(4, true);
  const n = dv.getUint32(8, true);
  if (12 + n * 12 > bytes.length) throw new TypeError("elevation: directory past the end");
  const cells = new Map<string, [number, number]>();
  for (let i = 0; i < n; i++) {
    const e = 12 + i * 12;
    const off = dv.getUint32(e + 4, true);
    const len = dv.getUint32(e + 8, true);
    if (off + len > bytes.length) throw new TypeError("elevation: a cell past the end");
    cells.set(`${String(dv.getInt16(e, true))},${String(dv.getInt16(e + 2, true))}`, [off, len]);
  }
  return { spd, cells };
}

/** An inflated cell's raw bytes as samples. */
export function cellSamples(raw: Uint8Array, spd: number): Int16Array {
  const side = spd + 1;
  if (raw.length !== side * side * 2)
    throw new TypeError(`elevation: a cell of ${String(raw.length)} bytes`);
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const out = new Int16Array(side * side);
  for (let i = 0; i < out.length; i++) out[i] = dv.getInt16(i * 2, true);
  return out;
}

/**
 * The elevation at (lon, lat) in metres, bilinear between a cell's four
 * samples around it, or null when one of them is no data. `samples` is the
 * cell (west, south) holding the point.
 */
export function sampleCell(
  samples: Int16Array,
  spd: number,
  west: number,
  south: number,
  lon: number,
  lat: number,
): number | null {
  const side = spd + 1;
  const fx = Math.min(spd, Math.max(0, (lon - west) * spd));
  const fy = Math.min(spd, Math.max(0, (south + 1 - lat) * spd));
  const x0 = Math.min(spd - 1, Math.floor(fx));
  const y0 = Math.min(spd - 1, Math.floor(fy));
  const tx = fx - x0;
  const ty = fy - y0;
  const at = (x: number, y: number) => atIndex(samples, y * side + x);
  const v = [at(x0, y0), at(x0 + 1, y0), at(x0, y0 + 1), at(x0 + 1, y0 + 1)];
  if (v.some((s) => s === ELEV_NODATA)) return null;
  const [a, b, c, d] = v as [number, number, number, number];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

/** The cell (west, south) holding a point. */
export function cellOf(lon: number, lat: number): [number, number] {
  return [Math.floor(lon), Math.floor(lat)];
}
