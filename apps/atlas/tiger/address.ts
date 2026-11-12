// apps/atlas/tiger/address.ts
// Street addresses on a TIGER edition: parsing a typed address, matching it
// against the address index (`AddressEntry`, one side of one chain's range)
// and placing it on the chain's line. Pure and headless; the routing worker
// runs it.
//
// An address is `number [dir] name [type] [dir]`, then a locality after a
// comma — `, place`, `, place, ST`, `, place ST`, `, ST ZIP`, `, place, ST
// ZIP` — or a bare trailing ZIP (`181 Cow Hill Rd 06413`). The street is
// folded by `streetParts`, the same fold the index is built with. A house
// number that is not all digits ("10-01", "12A") is `unsupported-number`:
// the index leaves such ranges out (county.ts counts them), so Find says
// the plain "Not found". A street with neither a town nor a ZIP is
// `no-locality` (ruling 4): the index is never searched nationally.
//
// A state is read only from the locality, never from the street words, so
// "12 Elm Ct" stays Elm Court.

import { haversineMeters } from "../network.ts";
import { STATE_ABBR } from "../search-index.ts";
import type { AddressEntry } from "./format.ts";
import { streetParts } from "./names.ts";
import { foldWord } from "./vocab.ts";

export interface AddressQuery {
  number: number;
  dirp: string;
  core: string;
  type: string;
  dirs: string;
  /** A town name, folded (`foldWord`). */
  place?: string;
  /** A postal abbreviation ("CT"). */
  state?: string;
  /** Five digits. */
  zip?: string;
}

export type AddressParse =
  | { kind: "query"; query: AddressQuery }
  | { kind: "not-address" }
  | { kind: "no-locality" }
  | { kind: "unsupported-number" };

/** Metres an address point sits off its road's line, on its side. */
export const ADDRESS_OFFSET_M = 12;

const DIGITS = /^\d+$/;
/** An ordinal ("1st", "22ND"): a street name, not a house number. */
const ORDINAL = /^\d+(?:ST|ND|RD|TH)$/i;
/** A house number with more than digits: "10-01", "12A", "12 1/2"'s "1/2". */
const COMPOUND_NUMBER = /^\d[\dA-Z]*(?:[-/][\dA-Z]+)*$/i;
const ZIP = /^(\d{5})(?:-\d{4})?$/;

const POSTAL: ReadonlySet<string> = new Set(Object.values(STATE_ABBR));
const STATE_BY_NAME: ReadonlyMap<string, string> = new Map(
  Object.entries(STATE_ABBR).map(([name, abbr]) => [foldWord(name), abbr]),
);

/** A state's postal abbreviation from its abbreviation or name, or null. */
function stateOf(text: string): string | null {
  const f = foldWord(text);
  if (POSTAL.has(f)) return f;
  return STATE_BY_NAME.get(f) ?? null;
}

function hasLetter(s: string): boolean {
  return /[A-Z]/i.test(s);
}

type NumberToken = { kind: "number"; n: number } | { kind: "compound" } | { kind: "none" };

function numberToken(tok: string): NumberToken {
  if (DIGITS.test(tok)) return { kind: "number", n: Number(tok) };
  if (ORDINAL.test(tok)) return { kind: "none" };
  if (COMPOUND_NUMBER.test(tok)) return { kind: "compound" };
  return { kind: "none" };
}

/** Text that starts like a street address: a house number, then a word. */
export function looksLikeAddress(text: string): boolean {
  const words = text
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean);
  if (words.length < 2) return false;
  return numberToken(words[0]!).kind !== "none" && hasLetter(words[1]!);
}

export function parseAddress(text: string): AddressParse {
  const segments = text
    .split(",")
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (segments.length === 0) return { kind: "not-address" };
  const streetWords = segments[0]!.split(" ");
  const num = numberToken(streetWords[0]!);
  if (num.kind === "none") return { kind: "not-address" };

  // The locality: every segment after the street's, read from the end.
  const locality = segments.slice(1);
  let zip: string | undefined;
  let state: string | undefined;
  const lastWords = (locality.length > 0 ? locality.at(-1)! : "").split(" ").filter(Boolean);
  const takeZip = (words: string[]): void => {
    const m = words.length > 0 ? ZIP.exec(words.at(-1)!) : null;
    if (m) {
      zip = m[1];
      words.pop();
    }
  };
  if (locality.length > 0) {
    takeZip(lastWords);
    // "…, CT", "…, Clinton CT", "…, Clinton, Connecticut". A spelled-out
    // state alone is a town ("12 Main St, Washington" is Washington, CT):
    // it is a state only after another locality segment or before a ZIP.
    const text = lastWords.join(" ");
    const whole = lastWords.length > 0 ? stateOf(text) : null;
    const spelled = whole !== null && !POSTAL.has(foldWord(text));
    if (whole && (!spelled || locality.length > 1 || zip !== undefined)) {
      state = whole;
      lastWords.length = 0;
    } else if (lastWords.length > 1 && POSTAL.has(foldWord(lastWords.at(-1)!))) {
      state = foldWord(lastWords.pop()!);
    }
    locality[locality.length - 1] = lastWords.join(" ");
  } else {
    // No comma: only a trailing ZIP is read off the street.
    takeZip(streetWords);
  }
  const placeText = locality.filter(Boolean);
  const place = placeText.length > 0 ? foldWord(placeText.join(" ")) : undefined;

  const name = streetWords.slice(1).join(" ");
  if (!hasLetter(name)) return { kind: "not-address" };
  if (num.kind === "compound") return { kind: "unsupported-number" };
  const parts = streetParts({ dirp: "", name, type: "", dirs: "" });
  if (!parts.core) return { kind: "not-address" };
  if (place === undefined && zip === undefined) return { kind: "no-locality" };

  const query: AddressQuery = { number: num.n, ...parts };
  if (place !== undefined) query.place = place;
  if (state !== undefined) query.state = state;
  if (zip !== undefined) query.zip = zip;
  return { kind: "query", query };
}

/**
 * The entries an address falls on. The street parts the query gives must
 * equal the entry's (a missing type or directional matches any); a ZIP must
 * equal the side's; a town must be the side's place or county subdivision
 * (`codes`, the caller's resolution of `query.place`); the number lies in
 * the range, either way round, with the parity of `from`.
 */
export function matchEntries(
  q: AddressQuery,
  entries: AddressEntry[],
  codes: { places: Set<string>; cousubs: Set<string> },
): AddressEntry[] {
  return entries.filter((e) => {
    if (e.core !== q.core) return false;
    if (q.dirp && e.dirp !== q.dirp) return false;
    if (q.type && e.type !== q.type) return false;
    if (q.dirs && e.dirs !== q.dirs) return false;
    if (q.zip !== undefined && e.zip !== q.zip) return false;
    if (q.place !== undefined && !codes.places.has(e.place) && !codes.cousubs.has(e.cousub))
      return false;
    const lo = Math.min(e.from, e.to);
    const hi = Math.max(e.from, e.to);
    if (q.number < lo || q.number > hi) return false;
    return Math.abs(q.number % 2) === Math.abs(e.from % 2);
  });
}

/**
 * Where number `n` sits on an entry's chain: linear along `line` (µdeg,
 * start node → end node) at t = (n − from) / (to − from), or halfway when
 * from = to, then `ADDRESS_OFFSET_M` to the left (L) or right (R) of travel
 * from start to end. Degrees. `approx` is the range's imputed flag.
 */
export function interpolate(
  e: AddressEntry,
  n: number,
  line: [number, number][],
): { lon: number; lat: number; approx: boolean } {
  if (line.length === 0) throw new Error(`address: chain ${e.tlid} has no line`);
  const t = e.from === e.to ? 0.5 : Math.min(1, Math.max(0, (n - e.from) / (e.to - e.from)));
  const pts = line.map(([x, y]) => [x / 1e6, y / 1e6] as const);
  const seg: number[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = haversineMeters(pts[i - 1]![0], pts[i - 1]![1], pts[i]![0], pts[i]![1]);
    seg.push(d);
    total += d;
  }
  if (total === 0) return { lon: pts[0]![0], lat: pts[0]![1], approx: e.imputed };
  const target = t * total;
  let i = 0;
  let walked = 0;
  while (i < seg.length - 1 && (seg[i] === 0 || walked + seg[i]! < target)) walked += seg[i++]!;
  const f = seg[i]! === 0 ? 0 : Math.min(1, (target - walked) / seg[i]!);
  const [ax, ay] = pts[i]!;
  const [bx, by] = pts[i + 1]!;
  const lon = ax + (bx - ax) * f;
  const lat = ay + (by - ay) * f;
  // Local metres: east and north.
  const mPerDegLat = haversineMeters(0, 0, 0, 1);
  const mPerDegLon = mPerDegLat * Math.cos((lat * Math.PI) / 180);
  const east = (bx - ax) * mPerDegLon;
  const north = (by - ay) * mPerDegLat;
  const len = Math.hypot(east, north);
  if (len === 0) return { lon, lat, approx: e.imputed };
  const sign = e.side === "L" ? 1 : -1;
  // Left of travel (east, north) is (−north, east).
  const offEast = ((-north / len) * ADDRESS_OFFSET_M * sign) / mPerDegLon;
  const offNorth = ((east / len) * ADDRESS_OFFSET_M * sign) / mPerDegLat;
  return { lon: lon + offEast, lat: lat + offNorth, approx: e.imputed };
}
