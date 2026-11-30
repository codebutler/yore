// The Businesses disc's shared vocabulary (atlas-businesses, docs/superpowers/
// specs/2026-11-22-atlas-businesses-design.md): the listing years, which
// year a map year shows in a state, the map categories a SIC falls in, and
// the "ATB1" tile file. Pure and headless, no node: imports (the builder,
// the businesses worker and the page all import it).

/** The listing years: the phone-directory discs' editions. */
export const BUSINESS_YEARS = [1995, 1996, 1997, 1998, 1999, 2000, 2002] as const;
export type BusinessYear = (typeof BUSINESS_YEARS)[number];

/** A map year shows a listing year at most this many years older (spec ruling 7). */
export const SHOWN_YEARS_AFTER = 3;

/** Bit `i` of an entry's years is BUSINESS_YEARS[i]. */
export function yearsOf(mask: number): BusinessYear[] {
  return BUSINESS_YEARS.filter((_, i) => (mask >> i) & 1);
}
export function yearBit(y: BusinessYear): number {
  return 1 << BUSINESS_YEARS.indexOf(y);
}

/** Which listing years cover each state: a year's disc set may lack a region. */
export type Coverage = Readonly<Record<string, readonly BusinessYear[]>>;

/**
 * The listing year a map of `year` shows in state `st` (spec ruling 7): the
 * newest year at or before it whose discs cover the state, if it is at most
 * SHOWN_YEARS_AFTER years older; else null (no listings for that map there).
 */
export function shownYear(
  year: number | null,
  st: string,
  coverage: Coverage,
): BusinessYear | null {
  if (year === null) return null;
  const years = coverage[st] ?? [];
  let best: BusinessYear | null = null;
  for (const y of years) if (y <= year && (best === null || y > best)) best = y;
  return best !== null && year - best <= SHOWN_YEARS_AFTER ? best : null;
}

/** "1995, 1997–2000" for an entry's years (a run of consecutive years joined: 2000 and 2002 are not). */
export function yearsLabel(mask: number): string {
  const ys = yearsOf(mask);
  const out: string[] = [];
  let i = 0;
  while (i < ys.length) {
    let j = i;
    while (j + 1 < ys.length && (ys[j + 1] ?? 0) === (ys[j] ?? 0) + 1) j++;
    out.push(j > i ? `${String(ys[i])}–${String(ys[j])}` : String(ys[i]));
    i = j + 1;
  }
  return out.join(", ");
}

// ---------------------------------------------------------------- categories

/** A map category: its id, legend label, the words Find lists the whole category by (plurals,
 *  so "pizza" or "inn" still searches names), and the SIC ranges in it. */
export interface BusinessCategory {
  id: string;
  label: string;
  words: readonly string[];
  /** Four-digit SIC ranges [from, to], inclusive. */
  sic: readonly (readonly [number, number])[];
}

/**
 * The map categories, each a range of 1987 SIC codes (the first four digits
 * of a listing's six), checked in order: the first that holds a code is its
 * category. A listing with no SIC (the 1996 disc, unless another year gave
 * one) is "other".
 */
export const BUSINESS_CATEGORIES: readonly BusinessCategory[] = [
  {
    id: "food",
    label: "Restaurants & bars",
    words: ["restaurants", "bars", "eating places", "food"],
    sic: [[5812, 5813]],
  },
  {
    id: "grocery",
    label: "Groceries & markets",
    words: ["groceries", "grocery stores", "supermarkets", "markets"],
    sic: [
      [5411, 5499],
      [5921, 5921],
    ],
  },
  {
    id: "auto",
    label: "Auto & gas",
    words: ["gas stations", "service stations", "auto repair", "car dealers"],
    sic: [
      [5511, 5599],
      [7500, 7549],
    ],
  },
  {
    id: "lodging",
    label: "Lodging",
    words: ["hotels", "motels", "lodging"],
    sic: [[7000, 7099]],
  },
  {
    id: "health",
    label: "Health",
    words: ["doctors", "dentists", "hospitals", "clinics", "health", "pharmacies"],
    sic: [
      [8000, 8099],
      [5912, 5912],
    ],
  },
  {
    id: "shops",
    label: "Shops",
    words: ["shops", "stores", "retail"],
    sic: [[5200, 5999]],
  },
  {
    id: "money",
    label: "Banks, insurance & property",
    words: ["banks", "insurance", "real estate", "finance"],
    sic: [[6000, 6799]],
  },
  {
    id: "fun",
    label: "Entertainment & recreation",
    words: ["theaters", "theatres", "cinemas", "movies", "bowling", "recreation", "entertainment"],
    sic: [
      [7800, 7999],
      [8400, 8499],
    ],
  },
  {
    id: "church",
    label: "Churches",
    words: ["churches", "temples", "synagogues", "mosques"],
    sic: [[8661, 8661]],
  },
  {
    id: "civic",
    label: "Schools & government",
    words: ["schools", "colleges", "libraries", "government", "post offices"],
    sic: [
      [8200, 8299],
      [9100, 9999],
      [4311, 4311],
    ],
  },
  {
    id: "services",
    label: "Services",
    words: ["services", "salons", "barbers", "laundries", "lawyers", "attorneys", "accountants"],
    sic: [
      [7200, 7399],
      [7600, 7699],
      [8100, 8199],
      [8300, 8399],
      [8600, 8999],
    ],
  },
  {
    id: "trades",
    label: "Contractors",
    words: ["contractors", "plumbers", "electricians", "builders", "roofers"],
    sic: [[1500, 1799]],
  },
  {
    id: "industry",
    label: "Industry & wholesale",
    words: ["factories", "manufacturers", "wholesale", "trucking", "farms", "industry"],
    sic: [
      [100, 1499],
      [2000, 5199],
    ],
  },
  { id: "other", label: "Other", words: [], sic: [] },
];

export const OTHER_CATEGORY = BUSINESS_CATEGORIES.length - 1;

/** The category index of a six-digit (or four-digit) SIC; OTHER_CATEGORY when none holds it. */
export function categoryOfSic(sic: string): number {
  const n = Number(sic.slice(0, 4));
  if (!sic || !Number.isFinite(n)) return OTHER_CATEGORY;
  for (const [i, c] of BUSINESS_CATEGORIES.entries())
    for (const [lo, hi] of c.sic) if (n >= lo && n <= hi) return i;
  return OTHER_CATEGORY;
}

// ---------------------------------------------------------------- tiles

export const TILES_MAGIC = "ATB1";
export const TILES_VERSION = 1;
/** A level-0 tile's side, degrees; level L's is BASE_DEG / 2^L. */
export const BASE_DEG = 0.2;
/** A tile holding more than this many entries is split in four (to MAX_LEVEL). */
export const TILE_TARGET = 3000;
export const MAX_LEVEL = 6;

/** Where an entry's point came from: a street disc's year, or a directory's own geocode. */
export const SOURCES = [
  1992,
  1999,
  2000,
  "Select Phone 2000",
  "Business Credit Ratings 2002",
] as const;
/**
 * Precision codes. "zip4" (the house number interpolated on the street its
 * ZIP+4 names in the 1996 ZIP+4 file) sits between "street" and "zip" in
 * quality, but was added last so older discs keep their codes.
 */
export const PRECISIONS = ["interpolated", "street", "zip", "zip4"] as const;
export type BusinessPrecision = (typeof PRECISIONS)[number];

/** One business as the builder hands it to the writer. */
export interface BusinessRow {
  name: string;
  street: string;
  city: string;
  st: string;
  zip: string;
  /** Ten digits or "". */
  phone: string;
  fax?: string;
  /** Six digits or "". */
  sic: string;
  years: number;
  /** 1e-5 degrees. */
  lon: number;
  lat: number;
  /** Index into PRECISIONS. */
  prec: number;
  /** Index into SOURCES. */
  src: number;
  /** The directory's raw precision code (Select Phone 2000's, Credit Ratings 2002's), −1 when the point is ours. */
  spc: number;
  /** "MM/YYYY" or "". */
  since: string;
}

/** One tile's columns, as JSON inside its deflated block. */
export interface TileColumns {
  /** Delta-coded 1e-5 degrees. */
  lon: number[];
  lat: number[];
  name: string[];
  street: string[];
  cities: string[];
  city: number[];
  zip: string[];
  phone: string[];
  fax?: Record<number, string>;
  sic: string[];
  years: number[];
  prec: number[];
  src: number[];
  spc: number[];
  /** Index into the meta's states. */
  st: number[];
  since: string[];
}

export function tileSide(level: number): number {
  return BASE_DEG / 2 ** level;
}

/** A tile's directory entry. */
export interface TileEntry {
  level: number;
  tx: number;
  ty: number;
  count: number;
  offset: number;
  length: number;
}

/** A tile's bounds, degrees: [west, south, east, north]. */
export function tileBox(
  t: Pick<TileEntry, "level" | "tx" | "ty">,
): [number, number, number, number] {
  const s = tileSide(t.level);
  return [t.tx * s, t.ty * s, (t.tx + 1) * s, (t.ty + 1) * s];
}

const HEADER = 16;
const DIR_ENTRY = 17;

/** Encodes one tile's rows (in the order given) as columns. */
export function encodeTile(rows: readonly BusinessRow[], states: readonly string[]): TileColumns {
  const cities: string[] = [];
  const cityIx = new Map<string, number>();
  const stIx = new Map(states.map((s, i) => [s, i]));
  const c: TileColumns = {
    lon: [],
    lat: [],
    name: [],
    street: [],
    cities,
    city: [],
    zip: [],
    phone: [],
    sic: [],
    years: [],
    prec: [],
    src: [],
    spc: [],
    st: [],
    since: [],
  };
  let px = 0;
  let py = 0;
  for (const r of rows) {
    c.lon.push(r.lon - px);
    c.lat.push(r.lat - py);
    px = r.lon;
    py = r.lat;
    c.name.push(r.name);
    c.street.push(r.street);
    let ci = cityIx.get(r.city);
    if (ci === undefined) {
      ci = cities.length;
      cities.push(r.city);
      cityIx.set(r.city, ci);
    }
    c.city.push(ci);
    c.zip.push(r.zip);
    c.phone.push(r.phone);
    if (r.fax) (c.fax ??= {})[c.phone.length - 1] = r.fax;
    c.sic.push(r.sic);
    c.years.push(r.years);
    c.prec.push(r.prec);
    c.src.push(r.src);
    c.spc.push(r.spc);
    const s = stIx.get(r.st);
    if (s === undefined) throw new Error(`businesses: state ${r.st} is not in the states table`);
    c.st.push(s);
    c.since.push(r.since);
  }
  return c;
}

/** A tile's columns back to rows (absolute coordinates). */
export function decodeTile(c: TileColumns, states: readonly string[]): BusinessRow[] {
  const out: BusinessRow[] = [];
  let x = 0;
  let y = 0;
  for (let i = 0; i < c.name.length; i++) {
    x += c.lon[i] ?? 0;
    y += c.lat[i] ?? 0;
    out.push({
      name: c.name[i] ?? "",
      street: c.street[i] ?? "",
      city: c.cities[c.city[i] ?? 0] ?? "",
      st: states[c.st[i] ?? 0] ?? "",
      zip: c.zip[i] ?? "",
      phone: c.phone[i] ?? "",
      ...(c.fax?.[i] ? { fax: c.fax[i] } : {}),
      sic: c.sic[i] ?? "",
      years: c.years[i] ?? 0,
      lon: x,
      lat: y,
      prec: c.prec[i] ?? 2,
      src: c.src[i] ?? 0,
      spc: c.spc[i] ?? -1,
      since: c.since[i] ?? "",
    });
  }
  return out;
}

/**
 * The tile file: "ATB1", u32 version, u32 tile count, u32 directory bytes,
 * then per tile u8 level, i32 tx, i32 ty, u32 count, u32 block length (the
 * blocks follow the directory in its order), then each tile's block: its
 * columns as UTF-8 JSON, deflated (raw) by `deflate`.
 */
export function encodeTiles(
  tiles: readonly { level: number; tx: number; ty: number; count: number; block: Uint8Array }[],
): Uint8Array {
  const head = encodeTileDirectory(tiles.map((t) => ({ ...t, length: t.block.length })));
  const out = new Uint8Array(head.length + tiles.reduce((n, t) => n + t.block.length, 0));
  out.set(head, 0);
  let data = head.length;
  for (const t of tiles) {
    out.set(t.block, data);
    data += t.block.length;
  }
  return out;
}

/** The tile file's header and directory alone (its blocks follow, in this order). */
export function encodeTileDirectory(
  tiles: readonly { level: number; tx: number; ty: number; count: number; length: number }[],
): Uint8Array {
  const dirBytes = tiles.length * DIR_ENTRY;
  const out = new Uint8Array(HEADER + dirBytes);
  const v = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) out[i] = TILES_MAGIC.charCodeAt(i);
  v.setUint32(4, TILES_VERSION, true);
  v.setUint32(8, tiles.length, true);
  v.setUint32(12, dirBytes, true);
  let at = HEADER;
  for (const t of tiles) {
    v.setUint8(at, t.level);
    v.setInt32(at + 1, t.tx, true);
    v.setInt32(at + 5, t.ty, true);
    v.setUint32(at + 9, t.count, true);
    v.setUint32(at + 13, t.length, true);
    at += DIR_ENTRY;
  }
  return out;
}

/** Reads the directory from the file's first bytes (HEADER, then the directory). */
export async function readTileDirectory(blob: Blob): Promise<TileEntry[]> {
  const head = new Uint8Array(await blob.slice(0, HEADER).arrayBuffer());
  const magic = String.fromCharCode(...head.subarray(0, 4));
  if (magic !== TILES_MAGIC)
    throw new Error(`businesses: magic ${JSON.stringify(magic)} is not ${TILES_MAGIC}`);
  const hv = new DataView(head.buffer);
  const version = hv.getUint32(4, true);
  if (version !== TILES_VERSION)
    throw new Error(`businesses: tile file version ${String(version)}`);
  const count = hv.getUint32(8, true);
  const dirBytes = hv.getUint32(12, true);
  if (dirBytes !== count * DIR_ENTRY)
    throw new Error("businesses: directory size does not match its count");
  const dir = new DataView(await blob.slice(HEADER, HEADER + dirBytes).arrayBuffer());
  const out: TileEntry[] = [];
  let data = HEADER + dirBytes;
  for (let i = 0; i < count; i++) {
    const at = i * DIR_ENTRY;
    const length = dir.getUint32(at + 13, true);
    out.push({
      level: dir.getUint8(at),
      tx: dir.getInt32(at + 1, true),
      ty: dir.getInt32(at + 5, true),
      count: dir.getUint32(at + 9, true),
      offset: data,
      length,
    });
    data += length;
  }
  if (data !== blob.size)
    throw new Error(
      `businesses: blocks end at ${String(data)}, the file is ${String(blob.size)} bytes`,
    );
  return out;
}

/** The disc's meta.json `businesses` member. */
export interface BusinessesMeta {
  tiles: string;
  states: string[];
  coverage: Record<string, BusinessYear[]>;
  /** SIC heading by six-digit code (the 1997 ABI Yellow Pages printouts), and by four-digit code (the 1987 SIC manual). */
  headings6: Record<string, string>;
  headings4: Record<string, string>;
  count: number;
}

/** A SIC's heading: the six-digit Yellow Pages heading, else its four-digit SIC title. */
export function headingOf(
  sic: string,
  meta: Pick<BusinessesMeta, "headings6" | "headings4">,
): string {
  if (!sic) return "";
  return meta.headings6[sic] ?? meta.headings4[sic.slice(0, 4)] ?? "";
}

function stringRecord(v: unknown, what: string): Record<string, string> {
  if (typeof v !== "object" || v === null) throw new TypeError(`businesses: meta has no ${what}`);
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v)) if (typeof x === "string") out[k] = x;
  return out;
}

/** The disc's meta.json `businesses` member, checked (a field the app reads that is missing throws). */
export function parseBusinessesMeta(v: unknown): BusinessesMeta {
  if (typeof v !== "object" || v === null) throw new TypeError("businesses: no meta.businesses");
  const o = v as Record<string, unknown>;
  const tiles = o["tiles"];
  const states = o["states"];
  const coverage = o["coverage"];
  if (typeof tiles !== "string" || !tiles) throw new TypeError("businesses: meta has no tiles");
  if (!Array.isArray(states) || !states.every((s) => typeof s === "string"))
    throw new TypeError("businesses: meta has no states");
  if (typeof coverage !== "object" || coverage === null)
    throw new TypeError("businesses: meta has no coverage");
  const cov: Record<string, BusinessYear[]> = {};
  for (const [st, ys] of Object.entries(coverage))
    cov[st] = Array.isArray(ys) ? BUSINESS_YEARS.filter((y) => ys.some((x) => x === y)) : [];
  return {
    tiles,
    states,
    coverage: cov,
    headings6: stringRecord(o["headings6"], "headings6"),
    headings4: stringRecord(o["headings4"], "headings4"),
    count: typeof o["count"] === "number" ? o["count"] : 0,
  };
}
