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
// "12 Elm Ct" stays Elm Court. A postal abbreviation is a state when it is
// a locality segment of its own (", Clinton, CT", ", CT") or the last word
// of a longer one (", Clinton CT"); a spelled-out state name is a state only
// after another locality segment or before a ZIP, because a lone one is
// usually a town ("12 Main St, Washington").
//
// A name whose last word is a street type is parsed two ways, typed first:
// "181 Cow Hill, Clinton" is core COW type HILL, or core COW HILL with any
// type (the street the index files as Cow Hill Rd). `matchEntries` takes the
// list and ranks the typed parse's matches first. A fraction after the house
// number ("12 1/2 Main St") is kept out of the street and matched as 12.
//
// A numbered route is filed however its county spelled it ("STATE HWY 9",
// "STATE HIGHWAY 8", "ST RTE 151", 1992's bare "ROUTE 34", "US HWY 1"), and
// people type it any way ("US 1", "Route 9", "CT 9", "I-95"). A street that
// names a route (`routeAliases`) is also parsed as each spelling of that
// route the index may hold, after the parse as typed.

import { atIndex, must } from "../must.ts";
import { haversineMeters } from "../network.ts";
import { STATE_ABBR } from "../states.ts";
import type { AddressEntry } from "./format.ts";
import { streetParts } from "./names.ts";
import { foldWord, ordinalKey } from "./vocab.ts";

/**
 * The towns a query names in one state: their place and county subdivision
 * codes, and, on a disc whose ranges name no town, their ZIP codes
 * (`Locality.zips`).
 */
export interface TownCodes {
  places: Set<string>;
  cousubs: Set<string>;
  zips?: Set<string>;
}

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
  /** `queries[0]` is the typed parse; an untyped alternate may follow. */
  | { kind: "query"; queries: AddressQuery[] }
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
/** A half number after the house number: "12 1/2". */
const FRACTION = /^\d+\/\d+$/;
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
export function looksLikeAddress(text: string, european = false): boolean {
  if (european && /^\s*[^,]*\p{L}[^,]*?\s+\d+\s*,/u.test(text)) return true;
  const words = text
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean);
  if (words.length > 2 && DIGITS.test(atIndex(words, 0)) && FRACTION.test(atIndex(words, 1)))
    words.splice(1, 1);
  if (words.length < 2) return false;
  return numberToken(atIndex(words, 0)).kind !== "none" && hasLetter(atIndex(words, 1));
}

/** The European disc indexes whole street labels and the postcodes supplied
 * by each country (for example the four-digit Dutch postcode district). */
export function parseEuropeanAddress(
  text: string,
  postcodes: Record<string, string>,
): AddressParse {
  const [street, ...location] = text.split(",").map((s) => s.trim());
  const parts = /^(.*?)\s+(\d+)$/.exec(street ?? "");
  const leading = /^(\d+)\s+(.+)$/.exec(street ?? "");
  const name = parts?.[1] ?? leading?.[2];
  const num = parts?.[2] ?? leading?.[1];
  if (!name || !num) return { kind: "not-address" };
  const locality = location.filter(Boolean).join(" ").trim();
  if (!locality) return { kind: "no-locality" };
  const zip = locality.toUpperCase();
  const where = Object.hasOwn(postcodes, zip) ? { zip } : { place: foldWord(locality) };
  return {
    kind: "query",
    queries: [
      {
        number: Number(num),
        core: name.trim().replace(/\s+/g, " ").toUpperCase(),
        dirp: "",
        type: "",
        dirs: "",
        ...where,
      },
    ],
  };
}

export function parseAddress(text: string, wholeStreet = false): AddressParse {
  const segments = text
    .split(",")
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (segments.length === 0) return { kind: "not-address" };
  const streetWords = atIndex(segments, 0).split(" ");
  const num = numberToken(atIndex(streetWords, 0));
  if (num.kind === "none") return { kind: "not-address" };
  if (num.kind === "number" && streetWords.length > 2 && FRACTION.test(atIndex(streetWords, 1)))
    streetWords.splice(1, 1);

  // The locality: every segment after the street's, read from the end.
  const segmentsAfter = segments.slice(1);
  let zip: string | undefined;
  let state: string | undefined;
  const lastWords = (
    segmentsAfter.length > 0 ? must(segmentsAfter.at(-1), "segmentsAfter.at(-1)") : ""
  )
    .split(" ")
    .filter(Boolean);
  const takeZip = (words: string[]): void => {
    const m = words.length > 0 ? ZIP.exec(must(words.at(-1), "words.at(-1)")) : null;
    if (m) {
      zip = m[1];
      words.pop();
    }
  };
  if (segmentsAfter.length > 0) {
    takeZip(lastWords);
    // "…, CT", "…, Clinton CT", "…, Clinton, Connecticut". A spelled-out
    // state alone is a town ("12 Main St, Washington" is Washington, CT):
    // it is a state only after another locality segment or before a ZIP.
    const text = lastWords.join(" ");
    const whole = lastWords.length > 0 ? stateOf(text) : null;
    const spelled = whole !== null && !POSTAL.has(foldWord(text));
    if (whole && (!spelled || segmentsAfter.length > 1 || zip !== undefined)) {
      state = whole;
      lastWords.length = 0;
    } else if (
      lastWords.length > 1 &&
      POSTAL.has(foldWord(must(lastWords.at(-1), "lastWords.at(-1)")))
    ) {
      state = foldWord(must(lastWords.pop(), "lastWords.pop()"));
    }
    segmentsAfter[segmentsAfter.length - 1] = lastWords.join(" ");
  } else {
    // No comma: only a trailing ZIP is read off the street.
    takeZip(streetWords);
  }
  const placeText = segmentsAfter.filter(Boolean);
  const place = placeText.length > 0 ? foldWord(placeText.join(" ")) : undefined;

  const name = streetWords.slice(1).join(" ");
  if (!hasLetter(name)) return { kind: "not-address" };
  if (num.kind === "compound") return { kind: "unsupported-number" };
  const parts = streetParts({ dirp: "", name, type: "", dirs: "" });
  if (!parts.core) return { kind: "not-address" };
  if (place === undefined && zip === undefined) return { kind: "no-locality" };

  const locality: Partial<AddressQuery> = {};
  if (place !== undefined) locality.place = place;
  if (state !== undefined) locality.state = state;
  if (zip !== undefined) locality.zip = zip;
  const queries: AddressQuery[] = [{ number: num.n, ...parts, ...locality }];
  // Regional indexes retain the entire source label, including a final directional.
  if (wholeStreet && name.toUpperCase() !== parts.core)
    queries.push({
      number: num.n,
      core: name.toUpperCase(),
      dirp: "",
      type: "",
      dirs: "",
      ...locality,
    });
  // The name ended in a type word: also the whole name as the core, any type.
  if (parts.type) {
    const words = foldWord(name).split(" ").filter(Boolean);
    if (parts.dirs) words.pop(); // the trailing directional was peeled first
    const typeWord = must(words.at(-1), "words.at(-1)");
    const core = `${parts.core} ${ordinalKey(typeWord) ?? typeWord}`;
    queries.push({ number: num.n, ...parts, core, type: "", ...locality });
  }
  // Puerto Rico files the street prefix as both Calle (RT) and Cll (EDGES).
  // Search both spellings without changing the name or the address range.
  if (state === "PR") {
    for (const q of queries.slice()) {
      const other = q.core.replace(/^(CALLE|CLL) /, (prefix) =>
        prefix === "CLL " ? "CALLE " : "CLL ",
      );
      if (other !== q.core) queries.push({ ...q, core: other });
    }
  }
  // An untyped parse's core keeps a variant word ("ROUTE 14 ALT"), whose
  // aliases are filed with it in the name. A typed parse whose type is a
  // variant word ("US 1" + BYP: "US Hwy 1" filed with type "Byp") is the
  // route's spellings with that type.
  for (const q of queries.slice()) {
    if (q.type && !VARIANT_TYPES.has(q.type)) continue;
    for (const alias of routeAliases(q.core, state)) {
      if (queries.some((x) => x.core === alias && x.type === q.type)) continue;
      queries.push({ ...q, core: alias });
    }
  }
  return { kind: "query", queries };
}

type RouteKindGuess = "I" | "US" | "S" | "any";

/** Street-type keys that are also route variants ("US Hwy 1" + "Byp"). */
const VARIANT_TYPES: ReadonlySet<string> = new Set(["ALT", "BUS", "BYP", "SPR", "LP"]);

const ROUTE_NUMBER = String.raw`(\d+[A-Z]?|S-\d+(?:-\d+)?)`;
/** A folded street core that names a numbered route, and its kind when the words say. */
const ROUTE_QUERY: readonly (readonly [RegExp, RouteKindGuess])[] = [
  [new RegExp(String.raw`^I(?:-| |- )?${ROUTE_NUMBER}$`), "I"],
  [new RegExp(String.raw`^INTERSTATE(?: HWY| HIGHWAY)? ?${ROUTE_NUMBER}$`), "I"],
  [
    new RegExp(
      String.raw`^(?:US|U S|UNITED STATES)(?:-| )?(?:(?:HWY|HIGHWAY|RTE|RT|ROUTE) ?)?${ROUTE_NUMBER}$`,
    ),
    "US",
  ],
  [
    new RegExp(
      String.raw`^(?:STATE|ST)(?: (?:HWY|HIGHWAY|RTE|RT|ROUTE|RD|ROAD))? ?${ROUTE_NUMBER}$`,
    ),
    "S",
  ],
  [new RegExp(String.raw`^(?:ROUTE|RTE|RT|HWY|HIGHWAY)(?:-| )?${ROUTE_NUMBER}$`), "any"],
];
/** "CT 9", "CT-9", "IL Route 4": a state's postal code and a number is that state's route. */
const POSTAL_ROUTE = new RegExp(
  String.raw`^([A-Z]{2})(?:-| )((?:ROUTE|RTE|HWY|HIGHWAY) )?${ROUTE_NUMBER}$`,
);

/** A state's route as its own name or code files it: "ILLINOIS ROUTE 4", "VT RTE 9". */
function stateNamed(state: string | undefined, n: string): string[] {
  if (!state || !POSTAL.has(state)) return [];
  const names = [...STATE_BY_NAME].filter(([, abbr]) => abbr === state).map(([name]) => name);
  return [...names, state].flatMap((p) =>
    ["ROUTE", "RTE", "HWY", "HIGHWAY", "STATE HIGHWAY", "STATE HWY"].map((w) => `${p} ${w} ${n}`),
  );
}

function routeSpellings(kind: "I" | "US" | "S", n: string, state?: string): string[] {
  switch (kind) {
    case "I":
      return [
        `I-${n}`,
        `I ${n}`,
        `I- ${n}`,
        `INTERSTATE ${n}`,
        `INTERSTATE HWY ${n}`,
        `INTERSTATE HIGHWAY ${n}`,
      ];
    case "US":
      return ["US", "U S", "UNITED STATES"].flatMap((p) =>
        ["HWY", "HIGHWAY", "RTE", "ROUTE"].map((w) => `${p} ${w} ${n}`),
      );
    case "S":
      return [
        ...["HWY", "HIGHWAY", "RTE", "ROUTE", "RD", "ROAD"].map((w) => `STATE ${w} ${n}`),
        `ST RTE ${n}`,
        `ST HWY ${n}`,
        // 1992 files many state routes as a bare "Route 34".
        `ROUTE ${n}`,
        `RTE ${n}`,
        ...stateNamed(state, n),
      ];
  }
}

/** A variant word as typed or filed, folded → every way a county files it. */
const VARIANT_FORMS: Readonly<Record<string, string[]>> = (() => {
  const groups = [
    ["ALT", "ALTERNATE"],
    ["BUS", "BUSINESS", "BUS RTE", "BUSINESS ROUTE"],
    ["BYP", "BYPASS"],
    ["SCENIC"],
    ["TRUCK", "TRK"],
    ["SPUR"],
    ["LOOP"],
    ["LINK"],
  ];
  const out: Record<string, string[]> = {};
  for (const g of groups) for (const w of g) out[w] = g;
  return out;
})();
const VARIANT_SUFFIX = new RegExp(
  String.raw` ?(?:\((${Object.keys(VARIANT_FORMS).join("|")})\)|(${Object.keys(VARIANT_FORMS).join("|")}))$`,
);

/**
 * The cores a numbered route may be filed under, when `typed` (a folded
 * core, as `streetParts` gives it) names one: "US 1" is every spelling of
 * US 1 ("US HWY 1", "UNITED STATES HIGHWAY 1", "US HWY1", …); "ROUTE 9" or
 * "HWY 9", whose kind the words do not say, is every state and US spelling;
 * a state route is also filed under its state's name or code ("ILLINOIS
 * ROUTE 4") when `state` (the query's postal code) says which. A trailing
 * variant word ("ALT", "(BUS)", "BYPASS", …) asks for the variant route's
 * filed names in every form ("STATE HIGHWAY 14 (ALT)", "US HWY 1 BUSINESS").
 * Empty for any other street. `typed` itself may be among them.
 */
export function routeAliases(typed: string, state?: string): string[] {
  const v = VARIANT_SUFFIX.exec(typed);
  const core = v ? typed.slice(0, v.index) : typed;
  const out = baseAliases(core, state);
  if (!v || out.length === 0) return out;
  const forms = must(VARIANT_FORMS[v[1] ?? atIndex(v, 2)], "VARIANT_FORMS entry");
  return out.flatMap((c) => forms.flatMap((w) => [`${c} (${w})`, `${c} ${w}`]));
}

/**
 * Every spelling of a route, also written without the space before its
 * number ("ST HWY106", as some counties file it).
 */
function withNoSpace(spellings: string[]): string[] {
  return spellings.flatMap((c) => {
    const tight = c.replace(/ (\d+[A-Z]?)$/, "$1");
    return tight === c || /-$|^I /.test(c) ? [c] : [c, tight];
  });
}

function baseAliases(core: string, state?: string): string[] {
  let kind: RouteKindGuess | null = null;
  let n = "";
  for (const [re, k] of ROUTE_QUERY) {
    const m = re.exec(core);
    if (m) {
      kind = k;
      n = atIndex(m, 1);
      break;
    }
  }
  if (!kind) {
    const m = POSTAL_ROUTE.exec(core);
    // "CO HWY 5" is a county highway (TIGER's "Co"), not Colorado's.
    if (m && m[1] !== "US" && POSTAL.has(atIndex(m, 1)) && !(m[2] && m[1] === "CO")) {
      kind = "S";
      n = atIndex(m, 3);
      state = atIndex(m, 1);
    }
  }
  if (!kind) return [];
  if (kind === "I") return routeSpellings("I", n);
  if (kind !== "any") return withNoSpace(routeSpellings(kind, n, state));
  return withNoSpace([
    ...routeSpellings("S", n, state),
    ...routeSpellings("US", n),
    `HWY ${n}`,
    `HIGHWAY ${n}`,
  ]);
}

/**
 * The entries an address falls on, for each parse in order (the typed parse
 * first), without repeats. The street parts a query gives must
 * equal the entry's (a missing type or directional matches any); a ZIP must
 * equal the side's; a town must be the side's place or county subdivision
 * (`codes`, the caller's resolution of `query.place`); the number lies in
 * the range, either way round, with the parity of `from`. A side filed
 * under several names (the primary and alternates) is one entry a name, so
 * the repeat key includes the name's parts.
 */
export function matchEntries(
  queries: AddressQuery | AddressQuery[],
  entries: AddressEntry[],
  codes: TownCodes,
  mixedParity = false,
): AddressEntry[] {
  const out: AddressEntry[] = [];
  const seen = new Set<string>();
  for (const q of Array.isArray(queries) ? queries : [queries]) {
    for (const e of matchOne(q, entries, codes, mixedParity)) {
      const key = `${String(e.tlid)}:${e.side}:${String(e.from)}:${String(e.to)}:${e.dirp}:${e.core}:${e.type}:${e.dirs}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(e);
    }
  }
  return out;
}

function matchOne(
  q: AddressQuery,
  entries: AddressEntry[],
  codes: TownCodes,
  mixedParity: boolean,
): AddressEntry[] {
  return entries.filter((e) => {
    if (e.core !== q.core) return false;
    if (q.dirp && e.dirp !== q.dirp) return false;
    if (q.type && e.type !== q.type) return false;
    if (q.dirs && e.dirs !== q.dirs) return false;
    if (q.zip !== undefined && e.zip !== q.zip) return false;
    if (
      q.place !== undefined &&
      !codes.places.has(e.place) &&
      !codes.cousubs.has(e.cousub) &&
      !codes.zips?.has(e.zip)
    )
      return false;
    const lo = Math.min(e.from, e.to);
    const hi = Math.max(e.from, e.to);
    if (q.number < lo || q.number > hi) return false;
    return (
      (mixedParity && e.from % 2 !== e.to % 2) || Math.abs(q.number % 2) === Math.abs(e.from % 2)
    );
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
  const at = interpolateOnLine(e, n, line);
  return { lon: at.lon + at.offLon, lat: at.lat + at.offLat, approx: at.approx };
}

/**
 * `interpolate`'s point on the road line itself (degrees), before the side
 * offset, and the offset that `interpolate` then adds (`offLon`, `offLat`).
 */
export function interpolateOnLine(
  e: AddressEntry,
  n: number,
  line: [number, number][],
): { lon: number; lat: number; offLon: number; offLat: number; approx: boolean } {
  if (line.length === 0) throw new Error(`address: chain ${String(e.tlid)} has no line`);
  const t = e.from === e.to ? 0.5 : Math.min(1, Math.max(0, (n - e.from) / (e.to - e.from)));
  const pts = line.map(([x, y]) => [x / 1e6, y / 1e6] as const);
  const seg: number[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = haversineMeters(
      atIndex(pts, i - 1)[0],
      atIndex(pts, i - 1)[1],
      atIndex(pts, i)[0],
      atIndex(pts, i)[1],
    );
    seg.push(d);
    total += d;
  }
  if (total === 0)
    return {
      lon: atIndex(pts, 0)[0],
      lat: atIndex(pts, 0)[1],
      offLon: 0,
      offLat: 0,
      approx: e.imputed,
    };
  const target = t * total;
  let i = 0;
  let walked = 0;
  while (i < seg.length - 1 && (seg[i] === 0 || walked + atIndex(seg, i) < target))
    walked += atIndex(seg, i++);
  const f = atIndex(seg, i) === 0 ? 0 : Math.min(1, (target - walked) / atIndex(seg, i));
  const [ax, ay] = atIndex(pts, i);
  const [bx, by] = atIndex(pts, i + 1);
  const lon = ax + (bx - ax) * f;
  const lat = ay + (by - ay) * f;
  // Local metres: east and north.
  const mPerDegLat = haversineMeters(0, 0, 0, 1);
  const mPerDegLon = mPerDegLat * Math.cos((lat * Math.PI) / 180);
  const east = (bx - ax) * mPerDegLon;
  const north = (by - ay) * mPerDegLat;
  const len = Math.hypot(east, north);
  if (len === 0) return { lon, lat, offLon: 0, offLat: 0, approx: e.imputed };
  const sign = e.side === "L" ? 1 : -1;
  // Left of travel (east, north) is (−north, east).
  const offEast = ((-north / len) * ADDRESS_OFFSET_M * sign) / mPerDegLon;
  const offNorth = ((east / len) * ADDRESS_OFFSET_M * sign) / mPerDegLat;
  return { lon, lat, offLon: offEast, offLat: offNorth, approx: e.imputed };
}
