// scripts/atlas/tiger/dime-assemble.ts
// One 1980 GBF/DIME file (dime-reader.ts) assembled into the disc build's
// chains and towns, one group per state the file's streets lie in, each
// shaped as `assembleCounty`'s result so `TigerDiscBuild.addAssembled`
// takes it unchanged.
//
// - Streets only: NONSTCO blank, 9 (one of several records for a segment)
//   and W (an addressed walkway). Railroads, shorelines, boundaries and
//   other features (1-4), and codes the codebook does not list, are counted
//   by code and left out, as TIGER's non-road CFCCs are.
// - Each street is one straight chain, From node → To node (DIME files no
//   shape points), a `DIME` draw code (`dimeDrawCode`), no routing class (DIME files no road
//   class, so a freeway overpass cannot be told from a crossing), and
//   `addressed`: drawn, named and address-searchable, never routed. Its id
//   is the record identification number (`DimeRecord.rin`).
// - Datum, measured (docs/superpowers/plans/2026-11-22-atlas-dime-1980.md):
//   NAD27 everywhere but Honolulu, whose nodes are Old Hawaiian. A node
//   inside NADCON's Hawaii grid is shifted Old Hawaiian → NAD83, every
//   other node NAD27 → NAD83 through the CONUS or Alaska grid; a node no
//   grid covers fails the build.
// - Address ranges: the From node is the low address end (codebook page
//   31), so a side runs low → high. A side is kept when both ends are all
//   digits; any other filled side (Chicago's "24W301", Queens' "47-01") is
//   counted in `skippedRanges`. Its place is the file's GBF/DIME code (the
//   files carry 1980 place codes but no place names); there are no county
//   subdivisions.
// - Towns: DIME names no place. The one name the source gives is the SMSA's
//   title, so each state the file's streets touch gets one locality named
//   by the title's central cities ("Abilene", "Albany-Schenectady-Troy"),
//   coded with the file's code, at ruling 5's point over the file's streets
//   in that state. "…, Abilene, TX" then finds an address; "Troy, NY" alone
//   does not.
// - A street's state is its left side's, else its right side's, else the
//   file's most common one (counted). Street types are spelled out from the
//   codebook's Appendix A ("AV" → "AVENUE"); a type it does not list is
//   kept as filed and counted.

import { DIME_CODE } from "../../../apps/atlas/tiger/classes.ts";
import { parseRoute } from "../../../apps/atlas/tiger/names.ts";
import type { Feature } from "../../../apps/atlas/tiger/names.ts";
import type { AssembledCounty, CountyStats, SideRange, TigerChain } from "./county.ts";
import { localityPoint } from "./county.ts";
import { inHawaiiGrid, nad27ToNad83Covered, oldHawaiianToNad83 } from "./datum.ts";
import type { DimeDataset } from "./dime-source.ts";
import { dimeDictionary, type DimeFile, type DimeRange, type DimeRecord } from "./dime-reader.ts";
import { ALL_STATES } from "./states.ts";

export { DIME_CODE };

/** 50 states and DC covered by GBF/DIME state fields (excludes placeholder territory digits). */
const DIME_STATES = new Set(ALL_STATES);

/** NONSTCO codes that are streets. */
const STREETS = new Set([" ", "9", "W"]);
const DIGITS = /^\d+$/;

/** One state's share of a file, ready for `addAssembled(state, slot, assembled)`. */
export interface DimeGroup {
  state: string;
  /** The build's county slot: the file's code (unique per file and state). */
  slot: string;
  assembled: AssembledCounty;
}

export interface DimeAssembly {
  groups: DimeGroup[];
  /** Reason → records, for the build record (the reader's quirks, then the assembly's). */
  quirks: Record<string, number>;
  /** Street records drawn (with a line). */
  streets: number;
  /** Every segment record by NONSTCO ("street", or the code). */
  byCode: Record<string, number>;
}

/** A NAD83 point for a node as filed (µdeg). Throws outside every grid. */
export function dimeNodeToNad83(p: [number, number]): [number, number] {
  if (inHawaiiGrid(p[0], p[1])) return oldHawaiianToNad83(p[0], p[1]);
  const s = nad27ToNad83Covered(p[0], p[1]);
  if (!s)
    throw new Error(
      `DIME node (${String(p[0] / 1e6)}, ${String(p[1] / 1e6)}) is outside every NADCON grid`,
    );
  return s;
}

function emptyStats(): CountyStats {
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

/** Assembles one read file. `dataset` is its manifest row; `fileCode` its records' code. */
export function assembleDime(file: DimeFile, dataset: DimeDataset, fileCode: string): DimeAssembly {
  const types = dimeDictionary().streetTypes;
  const quirks: Record<string, number> = { ...file.quirks };
  const quirk = (reason: string): void => {
    quirks[reason] = (quirks[reason] ?? 0) + 1;
  };
  const byCode: Record<string, number> = {};
  const isState = (s: string): boolean => s !== "" && DIME_STATES.has(s);

  // The file's most common state, for streets that name none.
  const stateCount = new Map<string, number>();
  for (const r of file.records)
    for (const s of [r.stateL, r.stateR])
      if (isState(s)) stateCount.set(s, (stateCount.get(s) ?? 0) + 1);
  const main =
    [...stateCount].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null;

  const byState = new Map<string, TigerChain[]>();
  let streets = 0;
  for (const r of file.records) {
    const kind = STREETS.has(r.nonStreet) ? "street" : r.nonStreet;
    byCode[kind] = (byCode[kind] ?? 0) + 1;
    if (kind !== "street") continue;
    if (!r.from || !r.to) continue; // counted by the reader
    const a = dimeNodeToNad83(r.from);
    const b = dimeNodeToNad83(r.to);
    if (a[0] === b[0] && a[1] === b[1]) {
      quirk("street with both nodes at one point (no line)");
      continue;
    }
    const stateL = isState(r.stateL) ? r.stateL : "";
    const stateR = isState(r.stateR) ? r.stateR : "";
    let state = stateL || stateR;
    if (!state) {
      if (!main)
        throw new Error(`${dataset.ds}: line ${String(r.line)} has no state, nor does the file`);
      quirk("street with no state (the file's own)");
      state = main;
    }
    const ranges: SideRange[] = [];
    let skipped = 0;
    const side = (range: DimeRange, s: "L" | "R", zip: string): void => {
      if (range.low === "" && range.high === "") return;
      if (!DIGITS.test(range.low) || !DIGITS.test(range.high)) {
        skipped++;
        return;
      }
      ranges.push({
        side: s,
        from: Number(range.low),
        to: Number(range.high),
        imputed: false,
        zip,
        place: fileCode,
        cousub: "",
      });
    };
    side(r.left, "L", r.zipL);
    side(r.right, "R", r.zipR);
    const chain: TigerChain = {
      tlid: r.rin,
      cfcc: dimeDrawCode(r, state),
      cls: null,
      primary: feature(r, types, quirk),
      alts: [],
      pts: [a, b],
      stateL,
      stateR,
      ranges,
      skippedRanges: skipped,
      addressed: true,
    };
    const list = byState.get(state);
    if (list) list.push(chain);
    else byState.set(state, [chain]);
    streets++;
  }

  const groups: DimeGroup[] = [];
  for (const [state, chains] of [...byState].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
    const stats = emptyStats();
    stats.chains = chains.length;
    stats.roads = chains.length;
    for (const c of chains) stats.byCfcc[c.cfcc] = (stats.byCfcc[c.cfcc] ?? 0) + 1;
    stats.skippedRanges = chains.reduce((n, c) => n + c.skippedRanges, 0);
    const [lon, lat] = localityPoint(chains);
    groups.push({
      state,
      slot: fileCode,
      assembled: {
        chains,
        landmarks: [],
        localities: [
          {
            kind: "place",
            state,
            county: "",
            code: fileCode,
            name: dataset.cities,
            lon: lon / 1e6,
            lat: lat / 1e6,
            roads: chains.length,
          },
        ],
        counties: {},
        stats,
      },
    });
  }
  return { groups, quirks, streets, byCode };
}

/** Street types (Appendix A abbreviations) that name a limited-access road. */
const LIMITED_ACCESS = new Set(["FRWY", "EXWY", "TPKE", "MTWY", "THWY"]);
/** Street types that name a highway. */
const HIGHWAY = new Set(["HWY", "PKWY", "SKWY", "TFWY"]);
/** Street types that name an arterial. */
const ARTERIAL = new Set(["BLVD", "PKE"]);

/**
 * How a street draws (apps/atlas/tiger/classes.ts `DIME_DRAW_CODES`), from
 * the two things DIME files that say how big a road is: a numbered route in
 * its name and its street type. "DIME-P" (from z4) an Interstate or a
 * limited-access type (FRWY, EXWY, TPKE, MTWY, THWY); "DIME-S" (from z6) a
 * US route or a highway type (HWY, PKWY, SKWY, TFWY); "DIME-A" (from z8) a
 * state route or an arterial type (BLVD, PKE); "DIME" every other street.
 * A ramp (RAMP) is a street, and "I 20 N SERVICE RD" is no route (its type
 * says road). These set drawing only: the disc never routes.
 */
export function dimeDrawCode(r: DimeRecord, state: string): string {
  if (r.type === "RAMP") return DIME_CODE;
  const route = parseRoute(
    { dirp: r.dirp, name: r.name, type: r.type, dirs: r.dirs },
    { sc: state === "45" },
  );
  if (route?.kind === "I" || LIMITED_ACCESS.has(r.type)) return "DIME-P";
  if (route?.kind === "US" || HIGHWAY.has(r.type)) return "DIME-S";
  if (route?.kind === "S" || ARTERIAL.has(r.type)) return "DIME-A";
  return DIME_CODE;
}

/** A street's name as a Feature, its type spelled out (Appendix A); null when unnamed. */
function feature(
  r: DimeRecord,
  types: Readonly<Record<string, string>>,
  quirk: (reason: string) => void,
): Feature | null {
  if (r.name === "") return null;
  let type = r.type;
  if (type !== "") {
    const word = types[type];
    if (word === undefined) quirk(`street type ${JSON.stringify(type)} not in Appendix A`);
    else type = word.split(" ")[0]?.toUpperCase() ?? type;
  }
  return { dirp: r.dirp, name: r.name, type, dirs: r.dirs };
}
