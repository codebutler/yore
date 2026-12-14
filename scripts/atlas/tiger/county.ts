// scripts/atlas/tiger/county.ts
// One county's TIGER/Line records assembled into road chains, landmarks and
// localities (towns) for the disc build. Consumes the strict reader (Task 1),
// the 1992 datum shift (Task 2) and the shared classes and names (Task 3).
//
// - A chain's points run start node → RT2 shape points (by RTSQ) → end node,
//   integer microdegrees NAD83 (1992 is shifted from NAD27).
// - Address ranges: RT1's sides, then each RT6 record's in RTSQ order, left
//   sides first. A side
//   is kept only when both ends are all digits; any other filled side
//   ("10-01", one end blank) counts in `skippedRanges`. A blank side is no
//   range. In 2000 and 2006 a `1` impute flag at either end marks the range
//   approximate. In 2006 a `2` ("exclude from geocoding", 2006 doc §3) drops
//   the side, counted in `excludedSides`. The 2000 doc defines no `2` (its
//   files carry some anyway): there a side flagged 2 is kept and counted in
//   `undocumentedFlags`. 1992's flags are source codes and mean neither
//   (ruling 2 of the TIGER plan).
// - Alternate names are RT4 (by RTSQ, FEAT1..5) → RT5; FEAT ids are scoped
//   to the county's own RT5.
// - A locality is a place or a county subdivision (ruling 5). Its point is
//   the midpoint of its fully inside routable chain nearest the
//   length-weighted mean of those chains' midpoints, so it is always on a
//   road inside it. A locality with no fully inside routable chain has no
//   point and is left out. `roads` counts those chains (Find ranks towns by
//   it).
//
// Strict: a missing required file (RT1; RTC in 2000/2006; the state's NAM in
// 1992), a link to a TLID or FEAT that is not filed, or an unknown CFCC
// throws. A place or county subdivision code on one of this county's sides
// that no name record names is counted in `unnamedCodes` and gives no
// locality: 1992's New Haven County, CT files place 47500 on 6,371 road
// chain sides, and TGR92S09.NAM has no 47500 (it names 47590, "Milford city
// (remainder)"). Classes that are not roads are left out of `chains` and
// counted in the stats.

import { atIndex, must } from "../../../apps/atlas/must.ts";
import {
  codeClass,
  effectiveClass,
  UnknownCfccError,
  type TigerClass,
} from "../../../apps/atlas/tiger/classes.ts";
import type { Locality } from "../../../apps/atlas/tiger/format.ts";
import { chainRoute, parseRoute, type Feature } from "../../../apps/atlas/tiger/names.ts";
import {
  datumFor,
  nad27ToNad83,
  territoryToNad83,
  unknownIslandDatum,
  type TerritoryDatum,
} from "./datum.ts";
import {
  readRecords,
  recordFileName,
  rtcYearUsed,
  type EntityName,
  type RangeRaw,
  type RecordType,
  type RT1,
  type RT2,
  type RT4,
  type RT7,
  type Vintage,
} from "./reader.ts";

export interface SideRange {
  side: "L" | "R";
  from: number;
  to: number;
  imputed: boolean;
  zip: string;
  place: string;
  cousub: string;
}
export interface TigerChain {
  tlid: number;
  cfcc: string;
  cls: TigerClass | null;
  primary: Feature | null;
  alts: Feature[];
  /** µdeg NAD83, start node → shape → end node. */
  pts: [number, number][];
  stateL: string;
  stateR: string;
  ranges: SideRange[];
  skippedRanges: number;
  /**
   * A chain with no routing class that still keeps its names and address
   * ranges (the 1980 DIME streets: no road class, so drawn only, but named
   * and addressed). Absent on every TIGER chain.
   */
  addressed?: true;
}
// The shape is the disc's (places.json.gz), so it lives with the formats.
export type { Locality };
export interface CountyStats {
  /** Every RT1 record. */
  chains: number;
  /** A/P chains (the `chains` returned). */
  roads: number;
  /** Road chains with an effective class. */
  routable: number;
  /** Every RT1 record by CFCC. */
  byCfcc: Record<string, number>;
  /** A0x/P0x chains whose names give a numbered route (ruling 1). */
  a0xRouted: number;
  /** Road names with a digit and Hwy/Highway/Rte/Route that `parseRoute` rejects. */
  unparsedRouteLike: Record<string, number>;
  skippedRanges: number;
  excludedSides: number;
  /**
   * Range sides whose impute flags (start then end, "12") include a code the
   * edition's doc does not define: 2000 files 2s its doc lacks. Such a side
   * is kept as filed (exact unless a flag is 1).
   */
  undocumentedFlags: Record<string, number>;
  /** "place 09:47500" → chain sides in this county filed with a code no name record names. */
  unnamedCodes: Record<string, number>;
  /** A code filed under two names in the name records → counties that read it (the first name is kept). */
  nameConflicts: Record<string, number>;
  /**
   * Records accepted though they break their dictionary, by reason (the
   * reader's `RT1.quirk`, `EntityName.quirk` and `RT7.quirk`): CT 1999's DATAYR 1999 RTC
   * rows with a blank NAME and 0xFF codes, read for their year only and never
   * named from; CT 2002's RT7 row with a blank FILE and a +0/+0 point; an RTC
   * row Atlas would name from with a blank ENTITY, or a blank NAME where the
   * release forbids one (reader.ts BLANK_EXCEPTIONS), never named from;
   * an RT1 side's all-0xFF COUSUB (`COUSUB_0XFF`) and an all-0xFF RTC FIPS
   * (`RTC_FIPS_0XFF`). Boundary class disagreements join them in the build
   * record (`classDisagreeQuirk`), counted by the bucket pass.
   */
  quirks: Record<string, number>;
}

const LSAD = [
  "city",
  "town",
  "borough",
  "village",
  "CDP",
  "township",
  "plantation",
  "municipality",
  "comunidad",
  "zona urbana",
];

/** Drop one trailing legal/statistical description: "Middletown city" → "Middletown". Case-sensitive. */
export function stripLsad(name: string): string {
  for (const w of LSAD) {
    if (name.endsWith(` ${w}`) && name.length > w.length + 1) {
      return name.slice(0, -w.length - 1).trimEnd();
    }
  }
  return name;
}

const DIGITS = /^\d+$/;

/** How one release's records are read into chains, beyond their layouts. */
export interface ReleaseRules {
  /** Where entity names are filed: the state's NAM file (1992), or the county's RTC. */
  readonly names: "NAM" | "C";
  /**
   * The impute flag codes the release's doc defines; any other flag is
   * counted in `undocumentedFlags`, not read. A `1` at either end marks a
   * range approximate. Null when the flags are not impute flags at all.
   */
  readonly imputeFlags: readonly string[] | null;
  /** The flag code that drops a range side ("exclude from geocoding"), or null. */
  readonly excludeFlag: string | null;
}

/**
 * Rules per release whose dictionary has been read. 1992's flags are source
 * codes (ruling 2 of the TIGER plan) and mean neither imputed nor excluded.
 * The 2000 doc (Census 2000 TIGER/Line, p. 3-22) lists blank, 0 (not
 * imputed) and 1 (imputed). The 2006 doc §3 adds 2, "exclude from
 * geocoding". The transcribed releases' come from dictionaries/<year>.json
 * `imputeFlags`: 1999's and 2002's are 2000's; 2003 and 2005 add 2, "Exclude
 * from geocoding", as 2006 does.
 */
export const RELEASE_RULES: Partial<Record<Vintage, ReleaseRules>> = {
  1990: { names: "NAM", imputeFlags: null, excludeFlag: null },
  1992: { names: "NAM", imputeFlags: null, excludeFlag: null },
  1999: { names: "C", imputeFlags: ["", "0", "1"], excludeFlag: null },
  2000: { names: "C", imputeFlags: ["", "0", "1"], excludeFlag: null },
  2001: { names: "C", imputeFlags: ["", "0", "1"], excludeFlag: null },
  2002: { names: "C", imputeFlags: ["", "0", "1"], excludeFlag: null },
  2003: { names: "C", imputeFlags: ["", "0", "1", "2"], excludeFlag: "2" },
  2004: { names: "C", imputeFlags: ["", "0", "1", "2"], excludeFlag: "2" },
  2005: { names: "C", imputeFlags: ["", "0", "1", "2"], excludeFlag: "2" },
  2006: { names: "C", imputeFlags: ["", "0", "1", "2"], excludeFlag: "2" },
};

/** A release's rules; throws for one whose dictionary has not been read. */
export function rulesFor(vintage: Vintage): ReleaseRules {
  const rules = RELEASE_RULES[vintage];
  if (!rules) throw new Error(`TIGER/Line ${String(vintage)} has no release rules`);
  return rules;
}
const ROUTE_WORD = /\b(?:Hwy|Highway|Rte|Route)\b/i;

function feature(f: { dirp: string; name: string; type: string; dirs: string }): Feature {
  return { dirp: f.dirp, name: f.name, type: f.type, dirs: f.dirs };
}

function required(
  files: Partial<Record<RecordType, string>>,
  type: RecordType,
  vintage: Vintage,
  state: string,
  county: string,
): string {
  const text = files[type];
  if (text === undefined) {
    throw new Error(
      `missing required ${recordFileName(type, vintage, state, county)} (${type === "C" ? "RTC" : type === "NAM" ? "NAM" : `RT${type}`})`,
    );
  }
  return text;
}

/** One county assembled: what `TigerDiscBuild.addAssembled` takes, from RT records or shapefiles. */
export type AssembledCounty = ReturnType<typeof assembleCounty>;

export interface AssembleOptions {
  /**
   * Collect unknown CFCCs here (code → chains) instead of throwing at the
   * first: a national build lists every unknown code once, after reading
   * every county. A chain with an unknown code is left out.
   */
  unknownCfcc?: Record<string, number>;
}

export function assembleCounty(
  files: Partial<Record<RecordType, string>>,
  vintage: Vintage,
  state: string,
  county: string,
  opts: AssembleOptions = {},
): {
  chains: TigerChain[];
  landmarks: RT7[];
  localities: Locality[];
  counties: Record<string, string>;
  stats: CountyStats;
} {
  const rules = rulesFor(vintage);
  const fileName = (t: RecordType): string => recordFileName(t, vintage, state, county);
  const read = (t: RecordType): string => files[t] ?? "";
  const rt1 = readRecords(
    required(files, "1", vintage, state, county),
    "1",
    vintage,
    fileName("1"),
  );
  const names = readRecords(
    required(files, rules.names, vintage, state, county),
    rules.names,
    vintage,
    fileName(rules.names),
  );
  const rt2 = readRecords(read("2"), "2", vintage, fileName("2"));
  const rt4 = readRecords(read("4"), "4", vintage, fileName("4"));
  const rt5 = readRecords(read("5"), "5", vintage, fileName("5"));
  const rt6 = readRecords(read("6"), "6", vintage, fileName("6"));
  const rt7 = readRecords(read("7"), "7", vintage, fileName("7"));

  // RTs have no .prj. The early Pacific coordinates use local datums.
  // The 2007 .prj identifies the populated islands. Census gives no datum
  // for Rose, Swains or the Northern Islands in that release.
  const fips = state + county;
  if (unknownIslandDatum(fips))
    throw new Error(`${fileName("1")}: local datum has not been verified for ${fips}`);
  let region: TerritoryDatum | undefined;
  if (state === "66" || state === "69") region = "Guam1963";
  if (state === "60") region = "AmericanSamoa1962";
  if ((vintage === 1990 || vintage === 1992) && (state === "72" || state === "78"))
    region = "PuertoRico";
  const shift = datumFor(vintage) === "NAD27";
  const pt = (p: [number, number]): [number, number] => {
    if (region) return territoryToNad83(region, ...p);
    return shift ? nad27ToNad83(...p) : p;
  };

  const byTlid = new Map<number, RT1>();
  for (const r of rt1) {
    if (byTlid.has(r.tlid)) throw new Error(`${fileName("1")}: TLID ${String(r.tlid)} filed twice`);
    byTlid.set(r.tlid, r);
  }
  // Surviving openICPSR 1990 TGR21093.RT1 (Hardin County, KY) is missing TLIDs
  // 34617095–34630133 that RT2/RT4 still reference; keep the 3,718 surviving
  // chains rather than dropping the county, while failing on any other county.
  const allowOrphanLinked = vintage === 1990 && fips === "21093";
  const linked = <T extends { tlid: number; seq: number }>(
    recs: T[],
    t: RecordType,
  ): Map<number, T[]> => {
    const m = new Map<number, T[]>();
    for (const r of recs) {
      if (!byTlid.has(r.tlid)) {
        if (allowOrphanLinked) continue;
        throw new Error(`${fileName(t)}: TLID ${String(r.tlid)} is not in ${fileName("1")}`);
      }
      const list = m.get(r.tlid);
      if (list) list.push(r);
      else m.set(r.tlid, [r]);
    }
    // A blank sequence (NaN) takes the place after the one filed before it.
    for (const list of m.values()) {
      let last = 0;
      const seqs = list.map((r) => (Number.isNaN(r.seq) ? (last += 1e-3) : (last = r.seq)));
      const order = list
        .map((_, i) => i)
        .sort((a, b) => atIndex(seqs, a) - atIndex(seqs, b) || a - b);
      const sorted = order.map((i) => atIndex(list, i));
      list.splice(0, list.length, ...sorted);
    }
    return m;
  };
  const shapes = linked<RT2>(rt2, "2");
  const links = linked<RT4>(rt4, "4");
  const extra = linked(rt6, "6");
  const feats = new Map<number, Feature>();
  for (const r of rt5) feats.set(r.feat, feature(r));

  const stats = emptyStats();
  stats.chains = rt1.length;
  for (const r of [...rt1, ...names, ...rt7])
    if (r.quirk !== undefined) stats.quirks[r.quirk] = (stats.quirks[r.quirk] ?? 0) + 1;
  // South Carolina's secondary road numbers ("State Hwy S-10-123") are its own.
  const routeCtx = { sc: state === "45" };
  const noteRouteLike = (f: Feature): void => {
    const s = `${f.dirp} ${f.name} ${f.type} ${f.dirs}`.replace(/\s+/g, " ").trim();
    if (/\d/.test(s) && ROUTE_WORD.test(s) && parseRoute(f, routeCtx) === null) {
      stats.unparsedRouteLike[s] = (stats.unparsedRouteLike[s] ?? 0) + 1;
    }
  };

  const chains: TigerChain[] = [];
  for (const r of rt1) {
    stats.byCfcc[r.cfcc] = (stats.byCfcc[r.cfcc] ?? 0) + 1;
    const primary = r.name === "" ? null : feature(r);
    const alts: Feature[] = [];
    for (const link of links.get(r.tlid) ?? []) {
      for (const id of link.feats) {
        const f = feats.get(id);
        if (!f)
          throw new Error(
            `${fileName("4")}: TLID ${String(r.tlid)} links FEAT ${String(id)}, not in ${fileName("5")}`,
          );
        alts.push(f);
      }
    }
    const route = chainRoute(primary, alts, routeCtx);
    let cls: TigerClass | null;
    try {
      cls = effectiveClass(r.cfcc, route); // throws on an unknown code
    } catch (e) {
      if (!(e instanceof UnknownCfccError) || !opts.unknownCfcc) throw e;
      opts.unknownCfcc[r.cfcc] = (opts.unknownCfcc[r.cfcc] ?? 0) + 1;
      continue;
    }
    if (!/^[AP]/.test(r.cfcc)) continue; // not a road: counted in byCfcc only
    stats.roads++;
    if (cls !== null) stats.routable++;
    if (/^[AP]0/.test(r.cfcc) && route !== null) stats.a0xRouted++;
    if (primary) noteRouteLike(primary);
    for (const a of alts) noteRouteLike(a);

    const ranges: SideRange[] = [];
    let skipped = 0;
    const side = (raw: RangeRaw, s: "L" | "R", zip: string): void => {
      if (raw.from === "" && raw.to === "") return;
      const flags = rules.imputeFlags;
      if (flags !== null && [raw.impFrom, raw.impTo].some((f) => !flags.includes(f)))
        stats.undocumentedFlags[`${raw.impFrom}${raw.impTo}`] =
          (stats.undocumentedFlags[`${raw.impFrom}${raw.impTo}`] ?? 0) + 1;
      const exclude = rules.excludeFlag;
      if (exclude !== null && (raw.impFrom === exclude || raw.impTo === exclude)) {
        stats.excludedSides++;
        return;
      }
      if (!DIGITS.test(raw.from) || !DIGITS.test(raw.to)) {
        skipped++;
        return;
      }
      ranges.push({
        side: s,
        from: Number(raw.from),
        to: Number(raw.to),
        imputed: flags !== null && (raw.impFrom === "1" || raw.impTo === "1"),
        zip,
        place: s === "L" ? r.placeL : r.placeR,
        cousub: s === "L" ? r.cousubL : r.cousubR,
      });
    };
    side(r.left, "L", r.zipL);
    side(r.right, "R", r.zipR);
    for (const x of extra.get(r.tlid) ?? []) {
      side(x.left, "L", x.zipL || r.zipL);
      side(x.right, "R", x.zipR || r.zipR);
    }
    stats.skippedRanges += skipped;

    const pts: [number, number][] = [pt(r.from)];
    for (const s of shapes.get(r.tlid) ?? []) for (const p of s.pts) pts.push(pt(p));
    pts.push(pt(r.to));
    chains.push({
      tlid: r.tlid,
      cfcc: r.cfcc,
      cls,
      primary,
      alts,
      pts,
      stateL: r.stateL,
      stateR: r.stateR,
      // Left sides, then right, each in filing order (RT1, then RT6 by RTSQ).
      ranges: [...ranges.filter((x) => x.side === "L"), ...ranges.filter((x) => x.side === "R")],
      skippedRanges: skipped,
    });
  }

  const landmarks = rt7.map((l) => {
    if ((!shift && !region) || l.lon === undefined || l.lat === undefined) return l;
    const [lon, lat] = pt([l.lon, l.lat]);
    return { ...l, lon, lat };
  });

  const { places, cousubs, counties, conflicts } = entityNames(names, rules, state, county);
  for (const c of conflicts) stats.nameConflicts[c] = (stats.nameConflicts[c] ?? 0) + 1;
  const localities = placeLocalities(chains, byTlid, places, cousubs, state, county, stats);
  return { chains, landmarks, localities, counties, stats };
}

/**
 * Names by code from RTC or NAM: kinds Atlas names only, RTC rows of DATAYR
 * "2000" or blank (the codes RT1 uses; a blank row wins over a "2000" one),
 * NAM names without their legal suffix. Throws when two current rows name one
 * code differently.
 */
function entityNames(
  rows: EntityName[],
  rules: ReleaseRules,
  state: string,
  county: string,
): {
  places: Map<string, string>;
  cousubs: Map<string, string>;
  counties: Record<string, string>;
  conflicts: string[];
} {
  const conflicts: string[] = [];
  const places = new Map<string, string>();
  const cousubs = new Map<string, string>();
  const counties: Record<string, string> = {};
  const years = new Map<string, string>();
  for (const r of rows) {
    if (r.kind === null || r.state !== state) continue;
    if (rules.names === "C" && !rtcYearUsed(r.dataYear)) continue;
    const name = rules.names === "NAM" && r.kind !== "county" ? stripLsad(r.name) : r.name;
    let key: string;
    if (r.kind === "county") key = `C${String(r.county)}`;
    else if (r.kind === "cousub") {
      if (r.county !== county) continue;
      key = `M${r.code}`;
    } else key = `P${r.code}`;
    const prior = years.get(key);
    const map = r.kind === "place" ? places : r.kind === "cousub" ? cousubs : null;
    const have = map ? map.get(r.code) : counties[r.county ?? ""];
    if (prior !== undefined) {
      if (prior === r.dataYear) {
        // One code filed under two names in one year (PA 1992: place 69336 is
        // "Seven Springs" three times and "Three Springs" once): the first
        // filed name stays, and the conflict is counted.
        if (have !== name)
          conflicts.push(`${r.kind} ${state}:${key.slice(1)} "${String(have)}" / "${name}"`);
        continue;
      }
      if (r.dataYear !== "") continue; // the blank (current) row is kept
    }
    years.set(key, r.dataYear);
    if (map) map.set(r.code, name);
    else counties[r.county ?? ""] = name;
  }
  return { places, cousubs, counties, conflicts };
}

/** A real code: not blank and not all zeros ("00000" files a side in no entity). */
function isCode(code: string): boolean {
  return code !== "" && !/^0+$/.test(code);
}

/**
 * A chain's per-side geography: the state, county, place and county
 * subdivision codes on its left and right. RT years read it from RT1; a
 * shapefile year from the faces on each side of an edge.
 */
export interface SideGeo {
  stateL: string;
  stateR: string;
  countyL: string;
  countyR: string;
  placeL: string;
  placeR: string;
  cousubL: string;
  cousubR: string;
}

/**
 * The county's places and county subdivisions with their road chains, each
 * at the point `localityPoint` picks. `geo` gives every chain's sides by
 * TLID; a chain counts toward an entity only when both sides are in it, in
 * this county.
 */
export function placeLocalities(
  chains: TigerChain[],
  geo: ReadonlyMap<number, SideGeo>,
  places: ReadonlyMap<string, string>,
  cousubs: ReadonlyMap<string, string>,
  state: string,
  county: string,
  stats: CountyStats,
): Locality[] {
  const inside = new Map<string, TigerChain[]>();
  for (const c of chains) {
    const r = must(geo.get(c.tlid), "geo.get(c.tlid)");
    // A side outside this county (a boundary chain) carries its neighbour's
    // codes, which this county's name records need not hold.
    const ours = [
      r.stateL === state && r.countyL === county,
      r.stateR === state && r.countyR === county,
    ];
    for (const [kind, left, right, named] of [
      ["place", r.placeL, r.placeR, places],
      ["cousub", r.cousubL, r.cousubR, cousubs],
    ] as const) {
      [left, right].forEach((code, i) => {
        if (ours[i] && isCode(code) && !named.has(code)) {
          const k = `${kind} ${state}:${code}`;
          stats.unnamedCodes[k] = (stats.unnamedCodes[k] ?? 0) + 1;
        }
      });
      if (c.cls === null || left !== right || !isCode(left) || !named.has(left)) continue;
      if (r.stateL !== state || r.stateR !== state) continue;
      if (r.countyL !== county || r.countyR !== county) continue;
      const key = `${kind}:${left}`;
      const list = inside.get(key);
      if (list) list.push(c);
      else inside.set(key, [c]);
    }
  }
  const out: Locality[] = [];
  for (const [key, list] of inside) {
    const [kind, code] = key.split(":") as ["place" | "cousub", string];
    const name = must(
      (kind === "place" ? places : cousubs).get(code),
      '(kind === "place" ? places : cousubs).get(code)',
    );
    const [lon, lat] = localityPoint(list);
    out.push({
      kind,
      state,
      county,
      code,
      name,
      lon: lon / 1e6,
      lat: lat / 1e6,
      roads: list.length,
    });
  }
  out.sort((a, b) => (a.kind === b.kind ? a.code.localeCompare(b.code) : a.kind < b.kind ? -1 : 1));
  return out;
}

/** Ruling 5: the midpoint (µdeg) of the chain nearest the length-weighted mean of the chains' midpoints. */
export function localityPoint(list: readonly Pick<TigerChain, "tlid" | "pts">[]): [number, number] {
  const k = Math.cos(((atIndex(atIndex(list, 0).pts, 0)[1] / 1e6) * Math.PI) / 180);
  const mids = list.map((c) => ({ tlid: c.tlid, ...midpoint(c.pts, k) }));
  const total = mids.reduce((s, m) => s + m.len, 0);
  const w = (m: { len: number }): number => (total > 0 ? m.len / total : 1 / mids.length);
  const mx = mids.reduce((s, m) => s + m.p[0] * w(m), 0);
  const my = mids.reduce((s, m) => s + m.p[1] * w(m), 0);
  let best = atIndex(mids, 0);
  let bestD = Number.POSITIVE_INFINITY;
  for (const m of mids) {
    const d = Math.hypot((m.p[0] - mx) * k, m.p[1] - my);
    if (d < bestD || (d === bestD && m.tlid < best.tlid)) {
      best = m;
      bestD = d;
    }
  }
  return best.p;
}

/** The point halfway along a polyline, and its length (longitude scaled by k). */
function midpoint(pts: [number, number][], k: number): { p: [number, number]; len: number } {
  const seg: number[] = [];
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(
      (atIndex(pts, i)[0] - atIndex(pts, i - 1)[0]) * k,
      atIndex(pts, i)[1] - atIndex(pts, i - 1)[1],
    );
    seg.push(d);
    len += d;
  }
  let left = len / 2;
  for (let i = 1; i < pts.length; i++) {
    const d = atIndex(seg, i - 1);
    if (left <= d && d > 0) {
      const t = left / d;
      const [ax, ay] = atIndex(pts, i - 1);
      const [bx, by] = atIndex(pts, i);
      return { p: [ax + (bx - ax) * t, ay + (by - ay) * t], len };
    }
    left -= d;
  }
  return { p: atIndex(pts, 0), len };
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A chain read end → start: its left is the old right, each range runs the other way. */
/** A chain read in the other direction: points, sides and range ends reversed. */
export function reversed(c: TigerChain): TigerChain {
  const flip = (r: SideRange): SideRange => ({
    ...r,
    side: r.side === "L" ? "R" : "L",
    from: r.to,
    to: r.from,
  });
  return {
    ...c,
    pts: [...c.pts].reverse(),
    stateL: c.stateR,
    stateR: c.stateL,
    ranges: [
      ...c.ranges.filter((r) => r.side === "R").map(flip),
      ...c.ranges.filter((r) => r.side === "L").map(flip),
    ],
  };
}

/**
 * Two copies' CFCCs name one class: equal, or one provisional (P) and one
 * confirmed (A) code with the same numeric part — the CFCC list classes a P
 * code "as if an 'A' were preceding it". (NY 2006 TLID 120785321, County
 * Line Rd, is P41 in Cattaraugus and A41 in Chautauqua.) MTFCCs have no
 * provisional form: two name one class only when equal.
 */
export function sameClassCode(a: string, b: string): boolean {
  if (a === b) return true;
  const kinds = new Set([a[0], b[0]]);
  return kinds.has("A") && kinds.has("P") && a.slice(1) === b.slice(1);
}

/**
 * The code kept when two copies' CFCCs name different major classes of one
 * feature letter, or null when they do not: the more major class (the lower
 * class digit: A2 primary beats A4 local), and any known class over class 0
 * (A00, category unknown). Different letters (and P against A) and the same
 * class digit with different sub-codes (A40 vs A41) are not resolved.
 * (2002 DE/MD counties 10005/24019 file 19 chains A21 that the other files
 * A41; 2003 OH 39011/39149 file TLID 36425459 A41 and A00.) Always null for
 * MTFCCs (S1400): a disagreement between them is not resolved.
 */
export function majorClassCode(a: string, b: string): string | null {
  const re = /^([A-Z])(\d)\d$/;
  const ma = re.exec(a);
  const mb = re.exec(b);
  if (!ma || !mb || ma[1] !== mb[1] || ma[2] === mb[2]) return null;
  const ca = Number(ma[2]);
  const cb = Number(mb[2]);
  if (ca === 0) return b;
  if (cb === 0) return a;
  return ca < cb ? a : b;
}

/** The quirk key `mergeDuplicate` counts a class disagreement under. */
export function classDisagreeQuirk(kept: string, dropped: string): string {
  return `boundary-class-disagree: kept ${kept}, dropped ${dropped}`;
}

/** Kinds of disagreement `mergeDuplicate` resolves when told the copies' counties. */
export type MergeResolution = "nameCase" | "name" | "ranges" | "state";

/**
 * The counties that filed copy `a` and copy `b` (5-digit FIPS), and where to
 * report each disagreement resolved. Without it every disagreement throws.
 */
export interface MergeContext {
  counties: [string, string];
  resolved: (kind: MergeResolution) => void;
  /** A class disagreement resolved by `majorClassCode`, by the codes kept and dropped. */
  classDisagree: (kept: string, dropped: string) => void;
}

/**
 * The same TLID filed by two counties (a chain on their boundary): the union
 * of what each fills. Copies whose CFCCs differ only in the provisional
 * prefix (`sameClassCode`) keep the confirmed (A) code, whichever came first.
 * Alternate names are each county's own (RT4/RT5 are per county), so they
 * are the union, a's first, and the class is derived again from the merged
 * names. A copy filed in the other direction is reversed first.
 *
 * Where both fill a field differently it throws, naming the TLID and field,
 * unless `ctx` gives the counties; then (each counted through `ctx.resolved`):
 * - names: a's primary (the first county's) is kept; one differing only in
 *   case is dropped ("County Road Ff" / "FF"), any other becomes an alternate;
 * - a side's ranges: the copy whose ranges on that side carry its place or
 *   county subdivision codes wins (a county files a boundary chain's far
 *   side with them blank), else a's;
 * - the side states: the copy that names its own county's state on a side
 *   wins both (NM and TX both file TLID 131254846; only NM's copy has a
 *   TX side at all), else a's.
 * - CFCCs of different major classes of one feature letter: the more major
 *   class is kept (`majorClassCode`), counted through `ctx.classDisagree`.
 * Points, different letters and different sub-codes of one class still
 * throw: they are not one chain.
 */
export function mergeDuplicate(a: TigerChain, bIn: TigerChain, ctx?: MergeContext): TigerChain {
  // Two counties may file one chain in opposite directions (WY 2006 TLID
  // 159766953): read the second copy in the first's direction.
  const b = !same(a.pts, bIn.pts) && same(a.pts, [...bIn.pts].reverse()) ? reversed(bIn) : bIn;
  const fail = (field: string, x: unknown, y: unknown): never => {
    throw new Error(
      `TLID ${String(a.tlid)}: duplicate copies differ in ${field}: ${JSON.stringify(x)} vs ${JSON.stringify(y)}`,
    );
  };
  if (a.tlid !== b.tlid) fail("tlid", a.tlid, b.tlid);
  let cfcc: string;
  if (sameClassCode(a.cfcc, b.cfcc)) cfcc = a.cfcc.startsWith("P") ? b.cfcc : a.cfcc;
  else {
    const major = majorClassCode(a.cfcc, b.cfcc);
    if (major === null || !ctx) return fail("cfcc", a.cfcc, b.cfcc);
    cfcc = major;
  }
  if (!same(a.pts, b.pts)) fail("pts", a.pts, b.pts);
  // Counted only once the copies are known to be one chain.
  if (!sameClassCode(a.cfcc, b.cfcc))
    must(ctx, "ctx").classDisagree(cfcc, cfcc === a.cfcc ? b.cfcc : a.cfcc);
  const fill = <T>(field: string, x: T, y: T, empty: (v: T) => boolean): T | undefined => {
    if (empty(x)) return y;
    if (empty(y) || same(x, y)) return x;
    if (!ctx) fail(field, x, y);
    return undefined;
  };

  const owns = (rs: SideRange[]): boolean => rs.every((r) => r.place !== "" || r.cousub !== "");
  const ranges: SideRange[] = [];
  for (const s of ["L", "R"] as const) {
    const ra = a.ranges.filter((r) => r.side === s);
    const rb = b.ranges.filter((r) => r.side === s);
    const got = fill(`ranges ${s}`, ra, rb, (v) => v.length === 0);
    if (got) ranges.push(...got);
    else {
      must(ctx, "ctx").resolved("ranges");
      ranges.push(...(owns(rb) && !owns(ra) ? rb : ra));
    }
  }

  const alts = [...a.alts];
  const addAlt = (f: Feature) => {
    if (!alts.some((x) => same(x, f))) alts.push(f);
  };
  let primary = fill("primary", a.primary, b.primary, (v) => v === null) ?? null;
  if (primary === null && a.primary !== null && b.primary !== null) {
    primary = a.primary;
    const caseOnly =
      JSON.stringify(a.primary).toLowerCase() === JSON.stringify(b.primary).toLowerCase();
    must(ctx, "ctx").resolved(caseOnly ? "nameCase" : "name");
    if (!caseOnly) addAlt(b.primary);
  }
  for (const f of b.alts) addAlt(f);

  let stateL = fill("stateL", a.stateL, b.stateL, (v) => v === "");
  let stateR = fill("stateR", a.stateR, b.stateR, (v) => v === "");
  if (stateL === undefined || stateR === undefined) {
    must(ctx, "ctx").resolved("state");
    const [ca, cb] = must(ctx, "ctx").counties;
    const names = (c: TigerChain, county: string) =>
      c.stateL === county.slice(0, 2) || c.stateR === county.slice(0, 2);
    const from = names(b, cb) && !names(a, ca) ? b : a;
    stateL ??= from.stateL;
    stateR ??= from.stateR;
  }

  return {
    tlid: a.tlid,
    cfcc,
    cls: codeClass(cfcc, chainRoute(primary, alts, { sc: a.stateL === "45" && a.stateR === "45" })),
    primary,
    alts,
    pts: a.pts,
    stateL,
    stateR,
    ranges,
    // Each copy counts the sides it could not keep; the larger is the union's
    // best estimate without double-counting a side both filed.
    skippedRanges: Math.max(a.skippedRanges, b.skippedRanges),
  };
}

export function emptyStats(): CountyStats {
  return {
    chains: 0,
    roads: 0,
    routable: 0,
    byCfcc: {},
    a0xRouted: 0,
    unparsedRouteLike: {},
    skippedRanges: 0,
    excludedSides: 0,
    undocumentedFlags: {},
    unnamedCodes: {},
    nameConflicts: {},
    quirks: {},
  };
}
