// scripts/atlas/businesses/geocode.ts — places a business listing on a
// published TIGER street disc, through the same address shards (ATA3) and
// matching rules Find's address search uses (apps/atlas/address-search.ts):
// `parseAddress`, the shard's `lookup`, `matchEntries` and `interpolate`.
// Spec ruling 4 sets the ladder:
//
//   interpolated  the number lies in a range of the street in the listing's
//                 ZIP (else its town), placed along the chain as Find does
//   street        the street exists in that ZIP (else town) but no range
//                 holds the number (or the listing has none): the middle of
//                 the chain whose range is nearest the number
//   zip           neither: the ZIP's centroid, the mean of the home tiles of
//                 every range filed under that ZIP on the same disc
//
// A street name is never matched anywhere else in the state. The disc is
// read off its ISO lazily (a Bun file Blob sliced per read), so a national
// disc is never loaded whole. Headless.

import { tigerMeta } from "../../../apps/atlas/editions.ts";
import { tigerFilesOf, type TigerFiles } from "../../../apps/atlas/tiger-files.ts";
import {
  interpolate,
  matchEntries,
  parseAddress,
  type AddressQuery,
} from "../../../apps/atlas/tiger/address.ts";
import { openAddressShard } from "../../../apps/atlas/tiger/address3.ts";
import {
  TILE_DEG,
  inflate,
  type AddressEntry,
  type AddressShard,
  type PlacesFile,
  type TileReader,
} from "../../../apps/atlas/tiger/format.ts";
import { streetTileReader } from "../../../apps/atlas/tiger/street-routing.ts";
import { openStreetStore } from "../../../apps/atlas/tiger/streets.ts";
import { foldWord } from "../../../apps/atlas/tiger/vocab.ts";
import { STATE_ABBR, STATE_FIPS } from "../../../apps/atlas/states.ts";
import { parseIso, type IsoNode } from "../../../sdk/system/files/internal/iso9660.ts";

export type Precision = "interpolated" | "street" | "zip";

export interface Placed {
  lon: number;
  lat: number;
  precision: Precision;
}

/** Why a listing's address is not one to interpolate (counted, not dropped). */
export type AddressKind = "street" | "nonumber" | "pobox" | "rural" | "blank";

const FIPS_BY_ABBR: ReadonlyMap<string, string> = new Map(
  Object.entries(STATE_FIPS).flatMap(([fips, name]) => {
    const abbr = STATE_ABBR[name];
    return abbr ? [[abbr, fips] as const] : [];
  }),
);

export function fipsOf(st: string): string | undefined {
  return FIPS_BY_ABBR.get(st);
}

const PO_BOX = /^(?:P\s*O\s*B(?:OX)?|POB|BOX|POST OFFICE BOX|DRAWER|PO DRAWER|CALLER)\b/;
const RURAL =
  /^(?:RR|R R|RT|RTE|RD|R D|HC|HCR|STAR RT|STAR ROUTE|RURAL ROUTE|GENERAL DELIVERY)\s*\d*\s*(?:BOX|BX)\b/;
/** A unit after the street: "# 1406", "STE 200", "SUITE B", "APT 3", "FL 2"… */
const UNIT =
  /\s+(?:#|STE\b|SUITE\b|APT\b|UNIT\b|FL\b|FLR\b|RM\b|ROOM\b|BLDG\b|DEPT\b|LOT\b|SPC\b|PMB\b|BSMT\b|OFC\b).*$/;

/** A listing's address line folded and classified, its unit removed. */
export function addressLine(street: string): { kind: AddressKind; line: string } {
  const s = foldWord(street.replace(/[,]/g, " "));
  if (!s) return { kind: "blank", line: "" };
  if (PO_BOX.test(s)) return { kind: "pobox", line: s };
  if (RURAL.test(s)) return { kind: "rural", line: s };
  const line = s.replace(UNIT, "").trim();
  if (!/^\d+[A-Z]?\s/.test(line)) return { kind: "nonumber", line };
  // "12A MAIN ST" → "12 MAIN ST": the house number only.
  return { kind: "street", line: line.replace(/^(\d+)[A-Z]\s/, "$1 ") };
}

/** A disc's files read straight off its ISO, lazily (each Blob a slice of the file). */
export async function isoBlobs(iso: Blob): Promise<(path: string) => Blob> {
  const { root } = await parseIso(iso);
  return (path) => {
    let node: IsoNode = root;
    for (const part of path.split("/").filter(Boolean)) {
      const next = node.children?.find((c) => c.name === part);
      if (!next) throw new Error(`${path}: not on the disc`);
      node = next;
    }
    return iso.slice(node.lba * 2048, node.lba * 2048 + node.size);
  };
}

/** How many decoded cores each disc keeps per state. */
const CORE_CACHE = 4000;
/** How many assembled street tiles each disc keeps. */
const TILE_CACHE = 512;

/** One opened street disc: its address shards, street tiles and places. */
export class StreetDisc {
  readonly year: number;
  readonly #files: TigerFiles;
  readonly #tiles: TileReader;
  readonly #homeTile: (id: number) => [number, number];
  readonly places: PlacesFile;
  readonly #shards = new Map<string, Promise<AddressShard>>();
  readonly #cores = new Map<string, Promise<CoreIndex>>();
  readonly #zips = new Map<string, Promise<Map<string, [number, number]>>>();
  readonly #towns = new Map<string, { places: Set<string>; cousubs: Set<string> }>();
  /** Lookups and tile reads, for the build report. */
  readonly stats = { lookups: 0, coreMisses: 0 };

  private constructor(
    year: number,
    files: TigerFiles,
    tiles: TileReader,
    homeTile: (id: number) => [number, number],
    places: PlacesFile,
  ) {
    this.year = year;
    this.#files = files;
    this.#tiles = tiles;
    this.#homeTile = homeTile;
    this.places = places;
  }

  static async open(iso: Blob): Promise<StreetDisc> {
    const at = await isoBlobs(iso);
    const meta = JSON.parse(await inflate(at("/meta.json"))) as unknown;
    const t = tigerMeta(meta as Parameters<typeof tigerMeta>[0]);
    if (!t) throw new Error("the disc has no TIGER street data");
    const files = await tigerFilesOf(t, at);
    const store = await openStreetStore(files.streets, files.classes);
    const places = JSON.parse(await inflate(files.places)) as PlacesFile;
    return new StreetDisc(
      t.year,
      files,
      streetTileReader(store),
      (id) => store.homeTile(id),
      places,
    );
  }

  hasState(st: string): boolean {
    const f = fipsOf(st);
    return f !== undefined && this.#files.address[f] !== undefined;
  }

  #shard(fips: string): Promise<AddressShard> {
    let s = this.#shards.get(fips);
    if (!s) {
      const blob = this.#files.address[fips];
      if (!blob) return Promise.reject(new Error(`no address shard for ${fips}`));
      s = openAddressShard(blob, this.#homeTile);
      this.#shards.set(fips, s);
    }
    return s;
  }

  /** Every street core a state's shard indexes, sorted. */
  async coresOf(fips: string): Promise<string[]> {
    return (await this.#shard(fips)).cores();
  }

  /** A core's entries in a state, memoised (the newest CORE_CACHE). */
  async lookup(fips: string, core: string): Promise<AddressEntry[]> {
    return (await this.index(fips, core)).all;
  }

  /**
   * A core's entries in a state by ZIP, place and county subdivision,
   * memoised (the newest CORE_CACHE): a big state's "MAIN" is tens of
   * thousands of ranges, and a listing only ever wants its ZIP's or town's.
   */
  index(fips: string, core: string): Promise<CoreIndex> {
    this.stats.lookups++;
    const k = `${fips}|${core}`;
    const hit = this.#cores.get(k);
    if (hit) {
      this.#cores.delete(k);
      this.#cores.set(k, hit);
      return hit;
    }
    this.stats.coreMisses++;
    const p = this.#shard(fips).then(async (s) => indexEntries(await s.lookup(core)));
    this.#cores.set(k, p);
    if (this.#cores.size > CORE_CACHE) {
      const first = this.#cores.keys().next().value;
      if (first !== undefined) this.#cores.delete(first);
    }
    return p;
  }

  /** The town codes named `city` (folded) in a state. */
  towns(fips: string, city: string): { places: Set<string>; cousubs: Set<string> } {
    const k = `${fips}|${city}`;
    let t = this.#towns.get(k);
    if (!t) {
      t = { places: new Set(), cousubs: new Set() };
      for (const l of this.places.localities)
        if (l.state === fips && foldWord(l.name) === city)
          (l.kind === "place" ? t.places : t.cousubs).add(l.code);
      this.#towns.set(k, t);
    }
    return t;
  }

  /**
   * Each ZIP's centroid in a state: the mean of the home-tile centres of
   * every range filed under it (one pass over the whole shard, once).
   */
  zipCentroids(fips: string): Promise<Map<string, [number, number]>> {
    let z = this.#zips.get(fips);
    if (!z) {
      z = (async () => {
        const shard = await this.#shard(fips);
        const sum = new Map<string, [number, number, number]>();
        if (!shard.scan) throw new Error("the address shard cannot be scanned");
        await shard.scan((e) => {
          const s = sum.get(e.zip) ?? [0, 0, 0];
          s[0] += (e.tile[0] + 0.5) * TILE_DEG;
          s[1] += (e.tile[1] + 0.5) * TILE_DEG;
          s[2]++;
          sum.set(e.zip, s);
        });
        const out = new Map<string, [number, number]>();
        for (const [zip, [x, y, n]] of sum) if (zip) out.set(zip, [x / n, y / n]);
        return out;
      })();
      this.#zips.set(fips, z);
    }
    return z;
  }

  /** A tile's chains by TLID, the newest TILE_CACHE tiles kept (assembling a tile walks every chain in it). */
  readonly #lines = new Map<string, Promise<Map<number, [number, number][]>>>();

  async line(e: AddressEntry): Promise<[number, number][] | null> {
    const k = `${String(e.tile[0])},${String(e.tile[1])}`;
    let m = this.#lines.get(k);
    if (m) {
      this.#lines.delete(k);
      this.#lines.set(k, m);
    } else {
      m = this.#tiles
        .tile(e.tile[0], e.tile[1])
        .then((cs) => new Map(cs.map((c) => [c.tlid, c.pts])));
      this.#lines.set(k, m);
      if (this.#lines.size > TILE_CACHE) {
        const first = this.#lines.keys().next().value;
        if (first !== undefined) this.#lines.delete(first);
      }
    }
    return (await m).get(e.tlid) ?? null;
  }
}

/** One core's entries, and the same by ZIP, place and county subdivision. */
export interface CoreIndex {
  all: AddressEntry[];
  zip: Map<string, AddressEntry[]>;
  place: Map<string, AddressEntry[]>;
  cousub: Map<string, AddressEntry[]>;
}

function indexEntries(all: AddressEntry[]): CoreIndex {
  const ix: CoreIndex = { all, zip: new Map(), place: new Map(), cousub: new Map() };
  const add = (m: Map<string, AddressEntry[]>, k: string, e: AddressEntry) => {
    if (!k) return;
    const l = m.get(k);
    if (l) l.push(e);
    else m.set(k, [e]);
  };
  for (const e of all) {
    add(ix.zip, e.zip, e);
    add(ix.place, e.place, e);
    add(ix.cousub, e.cousub, e);
  }
  return ix;
}

/** What one disc can say about one address. */
export interface DiscAnswer {
  interpolated: Placed | null;
  street: Placed | null;
}

/** The parse of a listing's address, shared by every disc it is tried on. */
export interface ParsedAddress {
  kind: AddressKind;
  st: string;
  fips: string;
  zip: string;
  city: string;
  /** The queries with the ZIP, and with the town instead (empty: none to try). */
  byZip: AddressQuery[];
  byTown: AddressQuery[];
  /** False: no house number ("HWY 111"), so only the street can be found. */
  numbered: boolean;
}

export function parseListingAddress(
  street: string,
  city: string,
  st: string,
  zip: string,
): ParsedAddress {
  const fips = fipsOf(st) ?? "";
  const folded = foldWord(city);
  const { kind, line } = addressLine(street);
  const base = { kind, st, fips, zip, city: folded, byZip: [], byTown: [], numbered: false };
  if ((kind !== "street" && kind !== "nonumber") || !fips) return base;
  const numbered = kind === "street";
  const text = numbered ? line : `1 ${line}`;
  const p = parseAddress(`${text}, ${st} ${zip}`);
  if (p.kind !== "query") return base;
  const byZip = p.queries.map((q) => ({ ...q, zip, state: st }));
  const byTown = folded
    ? p.queries.map((q) => ({ ...q, zip: undefined, place: folded, state: st }))
    : [];
  for (const q of byTown) delete q.zip;
  return { ...base, byZip, byTown, numbered };
}

const NO_TOWN = { places: new Set<string>(), cousubs: new Set<string>() };

/** The interpolated and street answers one disc gives an address. */
export async function askDisc(disc: StreetDisc, a: ParsedAddress): Promise<DiscAnswer> {
  const none: DiscAnswer = { interpolated: null, street: null };
  if (!a.byZip.length || !disc.hasState(a.st)) return none;
  const cores = [...new Set(a.byZip.map((q) => q.core))];
  const indices = await Promise.all(cores.map((c) => disc.index(a.fips, c)));
  const town = a.city ? disc.towns(a.fips, a.city) : NO_TOWN;
  const inZip = indices.flatMap((ix) => ix.zip.get(a.zip) ?? []);
  const inTown = a.city
    ? indices.flatMap((ix) => {
        const out = new Set<AddressEntry>();
        for (const p of town.places) for (const e of ix.place.get(p) ?? []) out.add(e);
        for (const c of town.cousubs) for (const e of ix.cousub.get(c) ?? []) out.add(e);
        return [...out];
      })
    : [];
  if (!inZip.length && !inTown.length) return none;
  const number = a.byZip[0]?.number ?? 0;

  let interpolated: Placed | null = null;
  if (a.numbered) {
    let hit = matchEntries(a.byZip, inZip, NO_TOWN)[0];
    if (!hit && a.byTown.length) hit = matchEntries(a.byTown, inTown, town)[0];
    if (hit) {
      const line = await disc.line(hit);
      if (line?.length) {
        const at = interpolate(hit, number, line);
        interpolated = { lon: at.lon, lat: at.lat, precision: "interpolated" };
      }
    }
  }
  if (interpolated) return { interpolated, street: null };

  // The street in that ZIP (else town), any number: the chain whose range is
  // nearest the number, at its middle.
  const sameParts = (e: AddressEntry) =>
    a.byZip.some(
      (q) =>
        q.core === e.core &&
        (!q.dirp || q.dirp === e.dirp) &&
        (!q.type || q.type === e.type) &&
        (!q.dirs || q.dirs === e.dirs),
    );
  let pool = inZip.filter(sameParts);
  if (!pool.length && a.city) pool = inTown.filter(sameParts);
  if (!pool.length) return none;
  let best = pool[0];
  let bestGap = Infinity;
  for (const e of pool) {
    const lo = Math.min(e.from, e.to);
    const hi = Math.max(e.from, e.to);
    const gap = a.numbered ? (number < lo ? lo - number : number > hi ? number - hi : 0) : 0;
    if (gap < bestGap) {
      bestGap = gap;
      best = e;
    }
  }
  if (!best) return none;
  const line = await disc.line(best);
  if (!line?.length) return none;
  const at = interpolate(best, (best.from + best.to) / 2, line);
  return { interpolated: null, street: { lon: at.lon, lat: at.lat, precision: "street" } };
}

/** A geocode's answer: where, how precisely, and which disc's year said so. */
export interface Geocode extends Placed {
  source: number;
}

/**
 * The ladder over two discs (spec ruling 4): interpolated on the nearest,
 * then the other; the street on the nearest, then the other; the ZIP's
 * centroid on the nearest, then the other; else null (unmatched).
 */
export async function geocode(
  discs: readonly StreetDisc[],
  a: ParsedAddress,
): Promise<Geocode | null> {
  const answers: DiscAnswer[] = [];
  for (const d of discs) {
    const ans = await askDisc(d, a);
    if (ans.interpolated) return { ...ans.interpolated, source: d.year };
    answers.push(ans);
  }
  for (const [i, ans] of answers.entries()) {
    const d = discs[i];
    if (ans.street && d) return { ...ans.street, source: d.year };
  }
  if (!a.fips || !a.zip) return null;
  for (const d of discs) {
    if (!d.hasState(a.st)) continue;
    const c = (await d.zipCentroids(a.fips)).get(a.zip);
    if (c) return { lon: c[0], lat: c[1], precision: "zip", source: d.year };
  }
  return null;
}
