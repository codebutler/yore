// scripts/atlas/tiger/shp-years.ts
// The TIGER/Line Shapefile years (2007-2026) as data: per-year tree shape, file
// prefix and field names. A year's differences are a row here, never a branch
// on the year (ruling 10 of the shapefile-years plan). A year with no row does
// not build: `shpYear` throws. Pure and headless.
//
// Only 2010 and 2020 have rows so far; their field names were read from
// Middlesex County, CT's own DBFs (2010 suffixes the geography fields with
// "10", 2020 does not).

export type ShpYear =
  | 2007
  | 2008
  | 2009
  | 2010
  | 2011
  | 2012
  | 2013
  | 2014
  | 2015
  | 2016
  | 2017
  | 2018
  | 2019
  | 2020
  | 2021
  | 2022
  | 2023
  | 2024
  | 2025
  | 2026;
export type ShpLayer = "edges" | "featnames" | "addr" | "faces";

/** The DBF field names county-shp.ts reads from each geography layer. */
export interface ShpFields {
  faces: { tfid: string; state: string; county: string; place: string; cousub: string };
  place: { state: string; code: string; name: string };
  cousub: { state: string; county: string; code: string; name: string };
  county: { state: string; county: string; name: string };
}

export interface ShpYearSpec {
  year: ShpYear;
  /** The year's directory on the source host, "TIGER2010/". */
  root: string;
  tree: "flat" | "nested";
  /** The file name prefix: "tl_2010" (or "fe_2007"). */
  prefix: string;
  /** Flat trees: where the per-state PLACE, COUSUB and COUNTY layers sit. */
  stateDirs?: { place: string; cousub: string; county: string };
  /** States/territories omitted from the national COUNTY file, whose county names come from per-state COUNTY zips instead (2010: AS, GU, MP, VI). */
  nationalCountyOmits?: readonly string[];
  /**
   * Whether the year is read from the UChicago mirror first (Census then
   * samples it). False where UChicago has no copy (2025): such a year comes
   * from Census alone, one request at a time.
   */
  uchicago: boolean;
  /** Whether EDGES carries TNIDF/TNIDT. */
  tnid: boolean;
  fields: ShpFields;
  /** The county holding Haddam, the fixture town (ruling 12): its EDGES file is the Census oracle's first sample. */
  haddam: string;
  /** The shipped Douglas-Peucker tolerance (ruling 11): 4, or 8 where the national disc measured over the CD at 4. */
  dpMeters: number;
  released: string | null;
}

/** The geography field names of the years that do not suffix them (all but 2010). */
const PLAIN_FIELDS: ShpFields = {
  faces: {
    tfid: "TFID",
    state: "STATEFP",
    county: "COUNTYFP",
    place: "PLACEFP",
    cousub: "COUSUBFP",
  },
  place: { state: "STATEFP", code: "PLACEFP", name: "NAME" },
  cousub: { state: "STATEFP", county: "COUNTYFP", code: "COUSUBFP", name: "NAME" },
  county: { state: "STATEFP", county: "COUNTYFP", name: "NAME" },
};

/** The flat years' state-file directories (all but 2010's, which sit one level down). */
const FLAT_DIRS = { place: "PLACE/", cousub: "COUSUB/", county: "COUNTY/" };

/** A flat year (2011–2026) whose files and fields are 2020's shape; only the values differ. */
function flat(year: ShpYear, haddam: string, uchicago = true): ShpYearSpec {
  return {
    year,
    root: `TIGER${String(year)}/`,
    tree: "flat",
    prefix: `tl_${String(year)}`,
    stateDirs: FLAT_DIRS,
    uchicago,
    tnid: true,
    fields: PLAIN_FIELDS,
    haddam,
    dpMeters: 4,
    released: null,
  };
}

export const SHP_YEARS: Partial<Record<ShpYear, ShpYearSpec>> = {
  2007: {
    year: 2007,
    root: "TIGER2007FE/",
    tree: "nested",
    prefix: "fe_2007",
    uchicago: true,
    tnid: false,
    fields: PLAIN_FIELDS,
    haddam: "09007",
    dpMeters: 4,
    released: null,
  },
  2008: {
    year: 2008,
    root: "TIGER2008/",
    tree: "nested",
    prefix: "tl_2008",
    uchicago: true,
    tnid: true,
    fields: PLAIN_FIELDS,
    haddam: "09007",
    dpMeters: 4,
    released: null,
  },
  2009: {
    year: 2009,
    root: "TIGER2009/",
    tree: "nested",
    prefix: "tl_2009",
    uchicago: true,
    tnid: true,
    fields: PLAIN_FIELDS,
    haddam: "09007",
    dpMeters: 4,
    released: null,
  },
  2010: {
    year: 2010,
    root: "TIGER2010/",
    tree: "flat",
    prefix: "tl_2010",
    stateDirs: { place: "PLACE/2010/", cousub: "COUSUB/2010/", county: "COUNTY/2010/" },
    // tl_2010_us_county10.dbf holds 3,221 rows (50 states, DC and Puerto Rico);
    // AS (60), GU (66), MP (69) and VI (78) sit in per-state tl_2010_<st>_county10.zip.
    nationalCountyOmits: ["60", "66", "69", "78"],
    uchicago: true,
    tnid: true,
    fields: {
      faces: {
        tfid: "TFID",
        state: "STATEFP10",
        county: "COUNTYFP10",
        place: "PLACEFP10",
        cousub: "COUSUBFP10",
      },
      place: { state: "STATEFP10", code: "PLACEFP10", name: "NAME10" },
      cousub: { state: "STATEFP10", county: "COUNTYFP10", code: "COUSUBFP10", name: "NAME10" },
      county: { state: "STATEFP10", county: "COUNTYFP10", name: "NAME10" },
    },
    haddam: "09007",
    // Measured nationally (Task 8): 707,330,048 bytes at 4 m, over the CD;
    // 666,173,440 at 8 m.
    dpMeters: 8,
    released: null,
  },
  // Measured nationally by the vintage workflow (2026-11-21), each over the
  // CD at 4 m: 704,249,856, 702,808,064 and 704,905,216 bytes.
  2011: { ...flat(2011, "09007"), dpMeters: 8 },
  2012: { ...flat(2012, "09007"), dpMeters: 8 },
  2013: { ...flat(2013, "09007"), dpMeters: 8 },
  // Measured nationally by the vintage workflow (2026-11-22), over the CD at
  // 4 m and fitting at 8 m:
  //   2014: 705,888,256 -> 664,797,184 (run 44963709248)
  //   2015: 706,805,760 -> 665,714,688 (run 44977139162)
  //   2016: 692,322,304 -> 651,231,232 (run 44989506667)
  //   2017: 691,142,656 -> 650,117,120 (run 45001471249)
  //   2018: 684,589,056 -> 644,022,272 (run 45014420561)
  //   2019: 682,360,832 -> 641,990,656 (run 45028563780)
  2014: { ...flat(2014, "09007"), dpMeters: 8 },
  2015: { ...flat(2015, "09007"), dpMeters: 8 },
  2016: { ...flat(2016, "09007"), dpMeters: 8 },
  2017: { ...flat(2017, "09007"), dpMeters: 8 },
  2018: { ...flat(2018, "09007"), dpMeters: 8 },
  2019: { ...flat(2019, "09007"), dpMeters: 8 },
  2020: {
    year: 2020,
    root: "TIGER2020/",
    tree: "flat",
    prefix: "tl_2020",
    stateDirs: { place: "PLACE/", cousub: "COUSUB/", county: "COUNTY/" },
    uchicago: true,
    tnid: true,
    fields: {
      faces: {
        tfid: "TFID",
        state: "STATEFP",
        county: "COUNTYFP",
        place: "PLACEFP",
        cousub: "COUSUBFP",
      },
      place: { state: "STATEFP", code: "PLACEFP", name: "NAME" },
      cousub: { state: "STATEFP", county: "COUNTYFP", code: "COUSUBFP", name: "NAME" },
      county: { state: "STATEFP", county: "COUNTYFP", name: "NAME" },
    },
    haddam: "09007",
    // Measured nationally with the five territories (#2539): 684,720,128 bytes
    // at 4 m (over the CD); ships at 8 m (644,087,808 bytes).
    dpMeters: 8,
    released: null,
  },
  // Measured nationally with the five territories (run 48098438382, #2539):
  //   2021: 684,785,664 -> 644,153,344 bytes
  //   2023: 682,950,656 -> 642,383,872 bytes
  //   2024: 682,622,976 -> 642,121,728 bytes
  2021: { ...flat(2021, "09007"), dpMeters: 8 },
  // From 2022 Connecticut's county equivalents are its planning regions;
  // Haddam lies in Lower Connecticut River Valley (09130). Fits at 4 m (680,919,040 B).
  2022: flat(2022, "09130"),
  2023: { ...flat(2023, "09130"), dpMeters: 8 },
  // Census re-packaged every 2024 zip on June 27, 2025 (new metadata XML;
  // the .dbf, .shp, .shx, .prj and .cpg members are byte-identical), so
  // UChicago's September 2024 zips differ from Census's: the oracle checks
  // them by their data members (uchicago.ts `sameDataMembers`).
  2024: { ...flat(2024, "09130"), dpMeters: 8 },
  // The UChicago mirror has no 2025 or 2026: they come from Census, sequentially
  // (3,235 counties including all five territories).
  2025: flat(2025, "09130", false),
  2026: flat(2026, "09130", false),
};

export function isShpYear(y: number): y is ShpYear {
  return Number.isInteger(y) && y >= 2007 && y <= 2026;
}

/** A year's row; throws when the year has none. */
export function shpYear(y: number): ShpYearSpec {
  const spec = isShpYear(y) ? SHP_YEARS[y] : undefined;
  if (spec === undefined) throw new Error(`TIGER/Line ${String(y)} shapefiles have no year row`);
  return spec;
}

/** The only .prj a shapefile year may carry: NAD83, geographic, with no shift. */
export const TIGER_PRJ =
  'GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["Degree",0.017453292519943295]]';
