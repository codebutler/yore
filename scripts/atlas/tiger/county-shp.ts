// scripts/atlas/tiger/county-shp.ts
// One county's TIGER/Line Shapefile layers (2007-2025) read into the same
// AssembledCounty value `assembleCounty` makes from RT records, so everything
// after it (buckets, the street pass, the graph, addresses, places) is shared.
// Per-year field names come from the SHP_YEARS row, never a branch on the year.
//
// - EDGES (.shp + .dbf): an edge is a road when ROADFLG = Y (ruling 4). Its code
//   is the edge's MTFCC when that is an S code; otherwise the primary FEATNAMES
//   row's MTFCC when that is one; otherwise the edge counts in
//   quirks["road-without-s-code"] and is left out. A road's one part is its
//   points, file order, as integer microdegrees NAD83: unshifted, unless the
//   .prj names the Old Hawaiian datum (below).
// - FEATNAMES: the PAFLAG = P row is the primary (a blank NAME means none), A
//   rows with a NAME are the alternates, in file order.
// - FACES is read through its .dbf only: TFIDL/TFIDR give each side's state,
//   county, place and county subdivision (ruling 8). A side whose face is not
//   in this county's FACES belongs to the neighbouring county and stays blank;
//   mergeDuplicate fills it from that county's copy.
// - ADDR: per TLID, L rows then R rows, each in file order. FROMTYP/TOTYP "I"
//   marks a range end imputed; a side whose ends are not all digits counts in
//   `skippedRanges`.
// - TNID (when the year has it) is checked 1:1 with the microdegree endpoint
//   over road edges; each disagreement counts in quirks["tnid-coordinate"]
//   (ruling 1). The model still joins chains by coordinate.
//
// Strict: a .prj other than TIGER_PRJ, a shape type other than PolyLine, a
// road edge that is null, multipart or not a finite coordinate, a FEATNAMES
// or ADDR row on a TLID not in EDGES, two P rows for one TLID, a PAFLAG, SIDE
// or FROMTYP/TOTYP outside the documented values, a missing field, or an
// unknown MTFCC on a road edge (unless `unknownCfcc` collects it) throws,
// naming the county's file and the record (numbered from 1, as the readers
// number them). An ADDR row on an edge that is not read as a road counts in
// quirks["addr-off-road"] and is dropped with that edge.
// The datum is the .prj's, never the year's or the state's:
// - an Old Hawaiian GEOGCS (Clarke 1866) is shifted to NAD83 with NADCON's
//   Hawaii grid (datum.ts `oldHawaiianToNad83`), every road point and every
//   boundary stub, quirks["datum-old-hawaiian"] once per county. 2007's First
//   Edition files Hawaii, Kalawao, Kauai and Maui counties that way; 2008 and
//   2009 file all five in NAD83, and no other state's county differs.
// - Census's own "Undefined - See Tiger/Line Shapefile User Notes…" text
//   (`UNDEFINED_PRJ`, exactly) reads as NAD83 unshifted,
//   quirks["prj-undefined"]. Among the 50 states, 2007 writes it for Honolulu County alone, whose
//   metadata gives NAD83 for Oahu and local astronomic datums only for the
//   islands west of 161°W, which have no road edges. Oahu's roads agree with
//   2008's NAD83 file to a 26 m median (2008's realignment), where Kauai's
//   Old Hawaiian ones are 437 m off until shifted (then 30 m).
// - Anything else throws, naming the .prj.
// What the 2010 national survey found, each read and counted (Task 8):
// - a .prj that is TIGER_PRJ with its numbers written another way
//   ("6378137.0"; 04012 and 04015) reads, quirks["prj-number-format"];
// - a road edge off the microdegree grid (846 edges, 85 counties, at full
//   double precision) is rounded to it, quirks["off-grid-edge"] per edge;
// - a blank TFIDL/TFIDR on a road edge (1,067 sides, 76 counties, on state
//   lines) is a side with no face, quirks["side-without-face"];
// - a TLID filed twice in EDGES (17199: one row's shape is in Idaho) cannot
//   be told apart: every row of it is left out, quirks["duplicate-tlid"].
// - An unnamed S1400 road edge whose two distinct ends are each where one
//   numbered route stops (one other edge of it at each end, in this county)
//   takes that route's name as an alternate (`fillRouteGaps`), counted in
//   quirks["unnamed-route-gap"]. Census left new edges unattributed in some
//   years: CT 2010 has 39,000 unnamed S1400 road edges against 25,000 in
//   2020. Of the 502 this names in CT 2010, 2020 files 427 as the same route
//   (TLID 601764980 on US 1 in Greenwich), 7 as another route, and the rest
//   as no route, not a road, or not at all. Left unnamed, each was an A4 gap
//   in the long-distance graph: CT 2010's graph fell into 436 pieces, the
//   largest 77% of its length, and legs over the byte budget detoured up to
//   +149%. Named, it is 211 pieces, the largest 96%.
//   A gap at a county line stays, as does a road Census filed as a non-road
//   edge (P0001, ROADFLG N: US 44's TLID 610239954 in 2010).
// - Two road-edge ends joined by a two-point boundary edge (a P code,
//   ROADFLG N) under 2 m, and by no road edge, are one node
//   (`weldBoundaryStubs`), quirks["boundary-stub-weld"] per end moved. CT
//   2008 splits road lines and junctions at 1-2 m boundary stubs: I-95's
//   TLIDs 3251894 and 3251066 meet only through P0001 TLID 605378001
//   (1.7 m). CT has 846 such stubs in 2008, 59 in 2009, 24 in 2010 and 6 in
//   2020; from 2 to 10 m every year has 160 to 350, so longer ones are left
//   (they cannot be told from real gaps). Unwelded, half of CT 2008's A1-A3
//   and ramp dead ends sat on one: its long-distance graph fell into 428
//   pieces, the largest 78% of its length, and legs over the byte budget
//   detoured up to +101%. The stub is evidence only: it is not read as a
//   road. An end with a county-line road edge is not moved (the other
//   county's copy would not move with it), nor are ends a road edge would
//   close into a point.
//
// Memory: one county's files at a time; rows are reduced to compact per-TLID
// lists as they are read, never kept as row objects.

import { must } from "../../../apps/atlas/must.ts";
import {
  codeClass,
  UnknownMtfccError,
  type TigerClass,
} from "../../../apps/atlas/tiger/classes.ts";
import { chainRoute, parseRoute, routeKey, type Feature } from "../../../apps/atlas/tiger/names.ts";
import {
  assertFields,
  encodingFromCpg,
  readDbf,
  type DbfTable,
  type DbfValue,
} from "../shp/dbf.ts";
import { parsePrj, type Crs } from "../shp/prj.ts";
import { readShapefile } from "../shp/shapefile.ts";
import { oldHawaiianToNad83, territoryToNad83 } from "./datum.ts";
import {
  placeLocalities,
  type AssembleOptions,
  type AssembledCounty,
  type CountyStats,
  type SideGeo,
  type SideRange,
  type TigerChain,
} from "./county.ts";
import type { RT7 } from "./reader.ts";
import { TIGER_PRJ, type ShpYearSpec } from "./shp-years.ts";

/** One layer's table: the .dbf bytes and its .cpg text (null: none, so Latin-1). */
export interface DbfInput {
  dbf: Uint8Array;
  cpg: string | null;
}

/**
 * The .prj text 2007's First Edition writes where it names no coordinate
 * system (Honolulu County), compared after trimming. Read as NAD83, the
 * datum TIGER/Line files everywhere it does not say otherwise.
 */
export const UNDEFINED_PRJ =
  "Undefined - See Tiger/Line Shapefile User Notes for Coordinate System and Projection Information.";

/** How a county's EDGES .prj is read: the datum, and the quirk it is counted under. */
export interface EdgesDatum {
  datum: "NAD83" | "OldHawaiian" | "Guam1963" | "AmericanSamoa1962";
  quirk:
    | "prj-number-format"
    | "prj-undefined"
    | "datum-old-hawaiian"
    | "datum-guam-1963"
    | "datum-american-samoa-1962"
    | null;
}

/**
 * What a county's EDGES .prj says: TIGER_PRJ exactly, TIGER_PRJ with its
 * numbers written another way, `UNDEFINED_PRJ`, or a supported regional GEOGCS.
 * Anything else throws "not the TIGER/Line NAD83 GEOGCS", naming the file.
 */
export function edgesDatum(prj: string, what: string): EdgesDatum {
  if (prj === TIGER_PRJ) return { datum: "NAD83", quirk: null };
  if (sameNumbersAsTigerPrj(prj)) return { datum: "NAD83", quirk: "prj-number-format" };
  if (prj.trim() === UNDEFINED_PRJ) return { datum: "NAD83", quirk: "prj-undefined" };
  let crs: Crs | null = null;
  try {
    crs = parsePrj(prj, `${what}.prj`, ["OldHawaiian", "Guam1963", "AmericanSamoa1962"]);
  } catch {
    // Named below as the near miss it is.
  }
  if (crs?.kind === "geographic" && crs.datum === "OldHawaiian")
    return { datum: "OldHawaiian", quirk: "datum-old-hawaiian" };
  if (crs?.kind === "geographic" && crs.datum === "Guam1963")
    return { datum: crs.datum, quirk: "datum-guam-1963" };
  if (crs?.kind === "geographic" && crs.datum === "AmericanSamoa1962")
    return { datum: crs.datum, quirk: "datum-american-samoa-1962" };
  throw new Error(`${what}.prj: not the TIGER/Line NAD83 GEOGCS (${prj})`);
}

/** The layer files of one county that the build reads. */
export interface ShpCountyFiles {
  edges: DbfInput & { shp: Uint8Array; prj: string };
  /** FACES is read for its .dbf only (side geography by TFID). */
  faces: DbfInput;
  featnames: DbfInput | null;
  addr: DbfInput | null;
}

/** The names a county's localities and the disc's county row take, for one state. */
export interface ShpNames {
  /** PLACEFP → NAME, this state. */
  places: Map<string, string>;
  /** COUNTYFP + COUSUBFP → NAME, this state. */
  cousubs: Map<string, string>;
  /** COUNTYFP → NAME, this state. */
  counties: Record<string, string>;
}

/** The fields county-shp.ts reads from each layer (a year missing one cannot be a year row). */
export const EDGES_FIELDS = ["TLID", "TFIDL", "TFIDR", "MTFCC", "ROADFLG"] as const;
export const TNID_FIELDS = ["TNIDF", "TNIDT"] as const;
export const FEATNAMES_FIELDS = [
  "TLID",
  "NAME",
  "PREDIRABRV",
  "PRETYPABRV",
  "PREQUALABR",
  "SUFDIRABRV",
  "SUFTYPABRV",
  "SUFQUALABR",
  "MTFCC",
  "PAFLAG",
] as const;
export const ADDR_FIELDS = ["TLID", "FROMHN", "TOHN", "SIDE", "ZIP", "FROMTYP", "TOTYP"] as const;

const DIGITS = /^\d+$/;
const ROUTE_WORD = /\b(?:Hwy|Highway|Rte|Route)\b/i;

/** A table's cells, read with the file and record named on a wrong type. */
class Rows {
  readonly table: DbfTable;
  /** The file messages name: "tl_2010_09007_edges.dbf". */
  readonly what: string;
  constructor(table: DbfTable, what: string, need: readonly string[]) {
    this.table = table;
    this.what = what;
    assertFields(table, need, what);
  }
  /** A layer's .dbf (its .cpg picks the encoding), its fields checked before the first row. */
  static read(input: DbfInput, layer: string, need: readonly string[]): Rows {
    const table = readDbf(input.dbf, {
      encoding: encodingFromCpg(input.cpg, `${layer}.cpg`),
      what: `${layer}.dbf`,
    });
    return new Rows(table, `${layer}.dbf`, need);
  }
  fail(i: number, why: string): never {
    throw new Error(`${this.what}: record ${String(i + 1)} ${why}`);
  }
  str(row: Readonly<Record<string, DbfValue>>, i: number, field: string): string {
    const v = row[field];
    if (typeof v !== "string") this.fail(i, `field ${field} is not text (${JSON.stringify(v)})`);
    return v;
  }
  int(row: Readonly<Record<string, DbfValue>>, i: number, field: string): number {
    const v = row[field];
    if (typeof v !== "number" || !Number.isSafeInteger(v))
      this.fail(i, `field ${field} is not an integer (${JSON.stringify(v)})`);
    return v;
  }
}

const NUMBER = /-?\d+(?:\.\d+)?/g;

/**
 * Whether a .prj is TIGER_PRJ with its numbers written another way
 * ("6378137.0", "0.0174532925199433"): the same text between the numbers, and
 * each number equal to TIGER_PRJ's to 1e-12 relative.
 */
function sameNumbersAsTigerPrj(prj: string): boolean {
  const words = (t: string): string[] => t.trim().split(NUMBER);
  const nums = (t: string): number[] => (t.match(NUMBER) ?? []).map(Number);
  const a = nums(prj);
  const b = nums(TIGER_PRJ);
  const wa = words(prj);
  const wb = words(TIGER_PRJ);
  return (
    a.length === b.length &&
    wa.length === wb.length &&
    wa.every((w, i) => w === wb[i]) &&
    a.every((x, i) => {
      const y = must(b[i], "b[i]");
      return Math.abs(x - y) <= 1e-12 * Math.max(Math.abs(x), Math.abs(y), 1);
    })
  );
}

/** Words joined by single spaces, blanks dropped. */
function join(...words: string[]): string {
  return words.filter((w) => w !== "").join(" ");
}

/** The state's place, county subdivision and county names, from the per-state and national layers (ruling 7). */
export function readShpNames(
  spec: ShpYearSpec,
  state: string,
  files: { place: DbfInput; cousub: DbfInput; county: DbfInput },
): ShpNames {
  const f = spec.fields;
  const out: ShpNames = { places: new Map(), cousubs: new Map(), counties: {} };
  const read = (
    input: DbfInput,
    what: string,
    fields: readonly string[],
    stateField: string,
    key: (rows: Rows, row: Readonly<Record<string, DbfValue>>, i: number) => string,
    nameField: string,
    put: (k: string, name: string) => boolean,
  ): void => {
    const rows: Rows = Rows.read(input, what, fields);
    for (let i = 0; i < rows.table.count; i++) {
      const row = rows.table.row(i);
      if (rows.str(row, i, stateField) !== state) continue;
      const k = key(rows, row, i);
      if (!put(k, rows.str(row, i, nameField))) rows.fail(i, `files code ${k} a second time`);
    }
  };
  const into = (m: Map<string, string>) => (k: string, name: string) => {
    if (m.has(k)) return false;
    m.set(k, name);
    return true;
  };
  read(
    files.place,
    `${spec.prefix}_${state}_place`,
    [f.place.state, f.place.code, f.place.name],
    f.place.state,
    (r, row, i) => r.str(row, i, f.place.code),
    f.place.name,
    into(out.places),
  );
  read(
    files.cousub,
    `${spec.prefix}_${state}_cousub`,
    [f.cousub.state, f.cousub.county, f.cousub.code, f.cousub.name],
    f.cousub.state,
    (r, row, i) => r.str(row, i, f.cousub.county) + r.str(row, i, f.cousub.code),
    f.cousub.name,
    into(out.cousubs),
  );
  read(
    files.county,
    `${spec.prefix}_us_county`,
    [f.county.state, f.county.county, f.county.name],
    f.county.state,
    (r, row, i) => r.str(row, i, f.county.county),
    f.county.name,
    (k, name) => {
      if (Object.hasOwn(out.counties, k)) return false;
      out.counties[k] = name;
      return true;
    },
  );
  return out;
}

interface Face {
  state: string;
  county: string;
  place: string;
  cousub: string;
}
const NO_FACE: Face = { state: "", county: "", place: "", cousub: "" };

interface FeatRow {
  primary: boolean;
  feature: Feature | null;
  mtfcc: string;
}

interface AddrRow {
  side: "L" | "R";
  from: string;
  to: string;
  imputed: boolean;
  zip: string;
}

/** One county's shapefile layers as road chains, localities and stats. */
export function assembleShpCounty(
  files: ShpCountyFiles,
  spec: ShpYearSpec,
  state: string,
  county: string,
  names: ShpNames,
  opts: AssembleOptions = {},
): AssembledCounty {
  const base = `${spec.prefix}_${state}${county}`;
  const countyName = names.counties[county];
  if (countyName === undefined)
    throw new Error(`${base}: county ${state}${county} is not in the county layer`);

  // EDGES: the .prj first, so a near miss is named as one. Its datum decides
  // the shift; an undefined .prj has no WKT to parse, so it is read as the
  // TIGER/Line GEOGCS it is taken for.
  const edgesWhat = `${base}_edges`;
  const prjDatum = edgesDatum(files.edges.prj, edgesWhat);
  if (prjDatum.quirk === "prj-undefined" && Number(state) >= 60)
    throw new Error(`${edgesWhat}: undefined territory datum; cannot assume NAD83`);
  const sf = readShapefile(
    prjDatum.quirk === "prj-undefined" ? { ...files.edges, prj: TIGER_PRJ } : files.edges,
    { accept: [3], what: edgesWhat, datums: [prjDatum.datum] },
  );
  if (sf.crs.kind !== "geographic")
    throw new Error(`${edgesWhat}.prj: not a geographic coordinate system`);
  // Every point the county keeps goes through this, in microdegrees: a pure
  // function of the point, so two counties' copies of a shared edge agree.
  const toNad83 = (lon: number, lat: number): [number, number] => {
    const { datum } = prjDatum;
    if (datum === "NAD83") return [lon, lat];
    if (datum === "OldHawaiian") return oldHawaiianToNad83(lon, lat);
    return territoryToNad83(datum, lon, lat);
  };
  const edges = new Rows(sf.table, `${edgesWhat}.dbf`, [
    ...EDGES_FIELDS,
    ...(spec.tnid ? TNID_FIELDS : []),
  ]);

  // FACES (.dbf only) → side geography by TFID.
  const ff = spec.fields.faces;
  const facesRows = Rows.read(files.faces, `${base}_faces`, [
    ff.tfid,
    ff.state,
    ff.county,
    ff.place,
    ff.cousub,
  ]);
  const faces = new Map<number, Face>();
  for (let i = 0; i < facesRows.table.count; i++) {
    const row = facesRows.table.row(i);
    const tfid = facesRows.int(row, i, ff.tfid);
    if (faces.has(tfid)) facesRows.fail(i, `files TFID ${String(tfid)} a second time`);
    faces.set(tfid, {
      state: facesRows.str(row, i, ff.state),
      county: facesRows.str(row, i, ff.county),
      place: facesRows.str(row, i, ff.place),
      cousub: facesRows.str(row, i, ff.cousub),
    });
  }

  // Every edge's TLID first: FEATNAMES and ADDR rows must name one. A TLID
  // filed twice cannot be told apart, so every row of it is left out (below).
  const tlids = new Set<number>();
  const twice = new Set<number>();
  for (let i = 0; i < sf.table.count; i++) {
    const tlid = edges.int(sf.table.row(i), i, "TLID");
    if (tlids.has(tlid)) twice.add(tlid);
    tlids.add(tlid);
  }

  const feats = new Map<number, FeatRow[]>();
  if (files.featnames) {
    const rows: Rows = Rows.read(files.featnames, `${base}_featnames`, FEATNAMES_FIELDS);
    for (let i = 0; i < rows.table.count; i++) {
      const row = rows.table.row(i);
      const tlid = rows.int(row, i, "TLID");
      if (!tlids.has(tlid)) rows.fail(i, `names TLID ${String(tlid)}, not in ${edgesWhat}`);
      const flag = rows.str(row, i, "PAFLAG");
      if (flag !== "P" && flag !== "A") rows.fail(i, `has PAFLAG ${JSON.stringify(flag)}`);
      const name = rows.str(row, i, "NAME");
      const list = feats.get(tlid) ?? [];
      if (flag === "P" && list.some((x) => x.primary))
        rows.fail(i, `is a second P row for TLID ${String(tlid)}`);
      list.push({
        primary: flag === "P",
        feature:
          name === ""
            ? null
            : {
                dirp: rows.str(row, i, "PREDIRABRV"),
                name: join(rows.str(row, i, "PREQUALABR"), rows.str(row, i, "PRETYPABRV"), name),
                type: join(rows.str(row, i, "SUFTYPABRV"), rows.str(row, i, "SUFQUALABR")),
                dirs: rows.str(row, i, "SUFDIRABRV"),
              },
        mtfcc: rows.str(row, i, "MTFCC"),
      });
      feats.set(tlid, list);
    }
  }

  const addrs = new Map<number, AddrRow[]>();
  if (files.addr) {
    const rows: Rows = Rows.read(files.addr, `${base}_addr`, ADDR_FIELDS);
    for (let i = 0; i < rows.table.count; i++) {
      const row = rows.table.row(i);
      const tlid = rows.int(row, i, "TLID");
      if (!tlids.has(tlid)) rows.fail(i, `ranges TLID ${String(tlid)}, not in ${edgesWhat}`);
      const side = rows.str(row, i, "SIDE");
      if (side !== "L" && side !== "R") rows.fail(i, `has SIDE ${JSON.stringify(side)}`);
      const types = [rows.str(row, i, "FROMTYP"), rows.str(row, i, "TOTYP")];
      for (const t of types)
        if (t !== "" && t !== "I") rows.fail(i, `has an address type ${JSON.stringify(t)}`);
      const list = addrs.get(tlid) ?? [];
      list.push({
        side,
        from: rows.str(row, i, "FROMHN"),
        to: rows.str(row, i, "TOHN"),
        imputed: types.includes("I"),
        zip: rows.str(row, i, "ZIP"),
      });
      addrs.set(tlid, list);
    }
  }

  const stats: CountyStats = {
    chains: sf.table.count,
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
  const quirk = (k: string, n = 1): void => {
    stats.quirks[k] = (stats.quirks[k] ?? 0) + n;
  };
  if (prjDatum.quirk) quirk(prjDatum.quirk);
  const routeCtx = { sc: state === "45" };
  const noteRouteLike = (f: Feature): void => {
    const s = `${f.dirp} ${f.name} ${f.type} ${f.dirs}`.replace(/\s+/g, " ").trim();
    if (/\d/.test(s) && ROUTE_WORD.test(s) && parseRoute(f, routeCtx) === null)
      stats.unparsedRouteLike[s] = (stats.unparsedRouteLike[s] ?? 0) + 1;
  };
  const side = (row: Readonly<Record<string, DbfValue>>, i: number, field: string): Face => {
    // A blank TFID (2010: road edges on some state lines) is a side with no
    // face, read as a face outside this county is.
    if (row[field] === null) {
      quirk("side-without-face");
      return NO_FACE;
    }
    const tfid = edges.int(row, i, field);
    return faces.get(tfid) ?? NO_FACE;
  };

  const chains: TigerChain[] = [];
  // Two-point boundary edges (weldBoundaryStubs), as lon, lat, lon, lat.
  const stubs: Float64Array[] = [];
  const geo = new Map<number, SideGeo>();
  const tnidAt = new Map<number, string>(); // TNID → "x,y"
  const atTnid = new Map<string, number>(); // "x,y" → TNID
  for (let i = 0; i < sf.table.count; i++) {
    const row = sf.table.row(i);
    const mtfcc = edges.str(row, i, "MTFCC");
    stats.byCfcc[mtfcc] = (stats.byCfcc[mtfcc] ?? 0) + 1;
    const tlid = edges.int(row, i, "TLID");
    if (twice.has(tlid)) {
      quirk("duplicate-tlid");
      continue;
    }
    const roadflg = edges.str(row, i, "ROADFLG");
    if (roadflg !== "Y") {
      if (mtfcc.startsWith("P")) {
        const part = sf.shapes[i]?.parts;
        const line = part?.length === 1 ? part[0] : undefined;
        if (line?.length === 4) {
          if (prjDatum.datum === "NAD83") stubs.push(line);
          else {
            const shifted = new Float64Array(4);
            for (let k = 0; k < 4; k += 2) {
              const [x, y] = toNad83(
                Math.round(must(line[k], "stub") * 1e6),
                Math.round(must(line[k + 1], "stub") * 1e6),
              );
              shifted[k] = x / 1e6;
              shifted[k + 1] = y / 1e6;
            }
            stubs.push(shifted);
          }
        }
      }
      continue;
    }

    const featRows = feats.get(tlid) ?? [];
    const p = featRows.find((x) => x.primary);
    let code: string;
    if (mtfcc.startsWith("S")) code = mtfcc;
    else if (p?.mtfcc.startsWith("S")) code = p.mtfcc;
    else {
      quirk("road-without-s-code");
      continue;
    }
    const primary = p?.feature ?? null;
    const alts = featRows
      .filter((x) => !x.primary && x.feature !== null)
      .map((x) => must(x.feature, "x.feature"));
    let cls: TigerClass | null;
    try {
      // An S code codeClass would not read as an MTFCC ("S14X0") is an unknown MTFCC too.
      if (!/^S\d{4}$/.test(code)) throw new UnknownMtfccError(code);
      cls = codeClass(code, chainRoute(primary, alts, routeCtx));
    } catch (e) {
      if (!(e instanceof UnknownMtfccError)) throw e;
      if (!opts.unknownCfcc) {
        // The same error, so callers can still tell it by class, naming the file and record.
        e.message = `${edgesWhat}.dbf: record ${String(i + 1)} (TLID ${String(tlid)}) ${e.message}`;
        throw e;
      }
      opts.unknownCfcc[code] = (opts.unknownCfcc[code] ?? 0) + 1;
      continue;
    }

    const shpFail = (why: string): never => {
      throw new Error(`${edgesWhat}.shp: record ${String(i + 1)} (TLID ${String(tlid)}) ${why}`);
    };
    const shape = must(sf.shapes[i], "sf.shapes[i]");
    if (shape.parts.length !== 1)
      shpFail(`is a road edge with ${String(shape.parts.length)} parts, expected 1`);
    const part = must(shape.parts[0], "shape.parts[0]");
    if (part.length < 4) shpFail("is a road edge with fewer than 2 points");
    // A coordinate off the microdegree grid (2010 files some edges at full
    // double precision) is rounded to it, as the disc stores every point;
    // the edge is counted once.
    const pts: [number, number][] = [];
    let offGrid = 0;
    const micro = (v: number): number => {
      if (!Number.isFinite(v)) shpFail(`has ${String(v)}, not a finite coordinate`);
      const m = v * 1e6;
      const r = Math.round(m);
      if (Math.abs(m - r) > 1e-6) offGrid++;
      return r;
    };
    for (let k = 0; k < part.length; k += 2)
      pts.push(toNad83(micro(must(part[k], "part[k]")), micro(must(part[k + 1], "part[k + 1]"))));
    if (offGrid > 0) quirk("off-grid-edge");

    if (spec.tnid) {
      const ends: [number, string][] = [
        [edges.int(row, i, "TNIDF"), must(pts[0], "pts[0]").join(",")],
        [edges.int(row, i, "TNIDT"), must(pts[pts.length - 1], "last").join(",")],
      ];
      for (const [tnid, at] of ends) {
        const had = tnidAt.get(tnid);
        if (had === undefined) tnidAt.set(tnid, at);
        else if (had !== at) quirk("tnid-coordinate");
        const by = atTnid.get(at);
        if (by === undefined) atTnid.set(at, tnid);
        else if (by !== tnid) quirk("tnid-coordinate");
      }
    }

    stats.roads++;
    if (cls !== null) stats.routable++;
    if (primary) noteRouteLike(primary);
    for (const a of alts) noteRouteLike(a);

    const left = side(row, i, "TFIDL");
    const right = side(row, i, "TFIDR");
    const ranges: SideRange[] = [];
    let skipped = 0;
    const list = addrs.get(tlid) ?? [];
    for (const s of ["L", "R"] as const) {
      const face = s === "L" ? left : right;
      for (const a of list) {
        if (a.side !== s) continue;
        if (!DIGITS.test(a.from) || !DIGITS.test(a.to)) {
          skipped++;
          continue;
        }
        ranges.push({
          side: s,
          from: Number(a.from),
          to: Number(a.to),
          imputed: a.imputed,
          zip: a.zip,
          place: face.place,
          cousub: face.cousub,
        });
      }
    }
    addrs.delete(tlid);
    stats.skippedRanges += skipped;

    chains.push({
      tlid,
      cfcc: code,
      cls,
      primary,
      alts,
      pts,
      stateL: left.state,
      stateR: right.state,
      ranges,
      skippedRanges: skipped,
    });
    geo.set(tlid, {
      stateL: left.state,
      stateR: right.state,
      countyL: left.county,
      countyR: right.county,
      placeL: left.place,
      placeR: right.place,
      cousubL: left.cousub,
      cousubR: right.cousub,
    });
  }
  weldBoundaryStubs(chains, stubs, geo, (n) => {
    quirk("boundary-stub-weld", n);
  });
  fillRouteGaps(chains, routeCtx, (n) => {
    quirk("unnamed-route-gap", n);
  });
  // What is left ranges edges not read as roads; they go with those edges.
  for (const list of addrs.values()) quirk("addr-off-road", list.length);

  // The county's subdivisions by their bare code, as placeLocalities reads sides.
  const cousubs = new Map<string, string>();
  for (const [k, name] of names.cousubs) if (k.startsWith(county)) cousubs.set(k.slice(3), name);
  const localities = placeLocalities(chains, geo, names.places, cousubs, state, county, stats);
  const landmarks: RT7[] = [];
  return { chains, landmarks, localities, counties: { [county]: countyName }, stats };
}

/** A boundary stub shorter than this joins two road ends into one node (weldBoundaryStubs). */
export const BOUNDARY_STUB_METERS = 2;

/**
 * Makes one node of each set of road-edge ends that two-point boundary edges
 * (`stubs`, lon, lat, lon, lat in degrees) under BOUNDARY_STUB_METERS join,
 * where no road edge joins the two ends itself. Every end in a set moves to
 * its smallest coordinate (x, then y), so the result does not depend on the
 * order of edges or stubs. A set is left as it is when a road edge with
 * sides in two counties ends in it (the other county's copy of that edge
 * would not move) or when a road edge has both ends in it. `count` hears how
 * many ends moved.
 */
function weldBoundaryStubs(
  chains: TigerChain[],
  stubs: readonly Float64Array[],
  geo: ReadonlyMap<number, SideGeo>,
  count: (n: number) => void,
): void {
  const key = (p: readonly [number, number]): string => `${String(p[0])},${String(p[1])}`;
  const first = (c: TigerChain) => must(c.pts[0], "pts[0]");
  const last = (c: TigerChain) => must(c.pts[c.pts.length - 1], "last");
  const at = new Map<string, TigerChain[]>();
  for (const c of chains)
    for (const k of new Set([key(first(c)), key(last(c))])) {
      const list = at.get(k);
      if (list) list.push(c);
      else at.set(k, [c]);
    }
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let r = k;
    for (let up = parent.get(r); up !== undefined && up !== r; up = parent.get(r)) r = up;
    return r;
  };
  const point = (k: string): [number, number] => {
    const [x, y] = k.split(",").map(Number);
    return [must(x, "x"), must(y, "y")];
  };
  const before = (a: string, b: string): boolean => {
    const [ax, ay] = point(a);
    const [bx, by] = point(b);
    return ax < bx || (ax === bx && ay < by);
  };
  for (const s of stubs) {
    const micro = (k: number): number => Math.round(must(s[k], "stub") * 1e6);
    const a: [number, number] = [micro(0), micro(1)];
    const b: [number, number] = [micro(2), micro(3)];
    const lat = ((a[1] + b[1]) / 2e6) * (Math.PI / 180);
    const meters = Math.hypot((b[0] - a[0]) * Math.cos(lat), b[1] - a[1]) * 0.111195;
    if (meters >= BOUNDARY_STUB_METERS) continue;
    const ka = key(a);
    const kb = key(b);
    const la = at.get(ka);
    const lb = at.get(kb);
    if (ka === kb || !la || !lb || la.some((c) => lb.includes(c))) continue;
    for (const k of [ka, kb]) if (!parent.has(k)) parent.set(k, k);
    const ra = find(ka);
    const rb = find(kb);
    if (ra === rb) continue;
    if (before(ra, rb)) parent.set(rb, ra);
    else parent.set(ra, rb);
  }
  const sets = new Map<string, string[]>();
  for (const k of parent.keys()) {
    const r = find(k);
    const list = sets.get(r);
    if (list) list.push(k);
    else sets.set(r, [k]);
  }
  let moved = 0;
  for (const [rep, members] of sets) {
    const inSet = new Set(members);
    const blocked = members.some((k) =>
      must(at.get(k), "at").some((c) => {
        const g = geo.get(c.tlid);
        return (
          (inSet.has(key(first(c))) && inSet.has(key(last(c)))) ||
          (g !== undefined && g.countyL !== g.countyR)
        );
      }),
    );
    if (blocked) continue;
    const to = point(rep);
    for (const k of members) {
      if (k === rep) continue;
      for (const c of must(at.get(k), "at")) {
        if (key(first(c)) === k) c.pts[0] = [to[0], to[1]];
        if (key(last(c)) === k) c.pts[c.pts.length - 1] = [to[0], to[1]];
      }
      moved++;
    }
  }
  if (moved > 0) count(moved);
}

/**
 * Names each unnamed S1400 road edge whose two distinct ends are each where
 * one numbered route (a route identity, not a bare name) stops, on exactly one
 * other road edge of `chains`, with that route: the feature the lowest-TLID such neighbour at
 * its start carries, as an alternate, for each route both ends share, in that
 * neighbour's order. Neighbours are read as filed, before any edge is named,
 * so the result does not depend on edge order. The edge stays S1400 (A4);
 * `inGraphChain` then keeps it in the graph as a numbered route's stretch.
 */
function fillRouteGaps(
  chains: TigerChain[],
  ctx: { sc: boolean },
  count: (n: number) => void,
): void {
  const routes = (c: TigerChain): { key: string; feature: Feature }[] => {
    const out: { key: string; feature: Feature }[] = [];
    for (const f of c.primary ? [c.primary, ...c.alts] : c.alts) {
      const r = parseRoute(f, ctx);
      if (r && !out.some((x) => x.key === routeKey(r))) out.push({ key: routeKey(r), feature: f });
    }
    return out;
  };
  const end = (c: TigerChain, e: 0 | 1): string =>
    must(e === 0 ? c.pts[0] : c.pts[c.pts.length - 1], "end").join(",");
  const at = new Map<string, TigerChain[]>();
  for (const c of chains) {
    if (c.cls === null) continue;
    for (const e of [0, 1] as const) {
      const k = end(c, e);
      const list = at.get(k);
      if (list) list.push(c);
      else at.set(k, [c]);
    }
  }
  const named: [TigerChain, Feature[]][] = [];
  for (const c of chains) {
    if (c.cfcc !== "S1400" || c.primary !== null || c.alts.length > 0) continue;
    const a = end(c, 0);
    const b = end(c, 1);
    if (a === b) continue;
    const near = (k: string) =>
      (at.get(k) ?? []).filter((x) => x !== c).sort((x, y) => x.tlid - y.tlid);
    // A route's key → how many edges at the end carry it.
    const tally = (k: string): Map<string, number> => {
      const m = new Map<string, number>();
      for (const x of near(k)) for (const r of routes(x)) m.set(r.key, (m.get(r.key) ?? 0) + 1);
      return m;
    };
    const atA = tally(a);
    const atB = tally(b);
    const take: Feature[] = [];
    const keys: string[] = [];
    for (const x of near(a))
      for (const r of routes(x))
        if (atA.get(r.key) === 1 && atB.get(r.key) === 1 && !keys.includes(r.key)) {
          keys.push(r.key);
          take.push(r.feature);
        }
    if (take.length > 0) named.push([c, take]);
  }
  for (const [c, take] of named) c.alts = take;
  if (named.length > 0) count(named.length);
}
