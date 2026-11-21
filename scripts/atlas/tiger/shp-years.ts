// scripts/atlas/tiger/shp-years.ts
// The TIGER/Line Shapefile years (2007-2025) as data: per-year tree shape, file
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
  | 2025;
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
  /** Whether the UChicago mirror has this year (it has no 2025). */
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

export const SHP_YEARS: Partial<Record<ShpYear, ShpYearSpec>> = {
  2010: {
    year: 2010,
    root: "TIGER2010/",
    tree: "flat",
    prefix: "tl_2010",
    stateDirs: { place: "PLACE/2010/", cousub: "COUSUB/2010/", county: "COUNTY/2010/" },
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
    dpMeters: 4,
    released: null,
  },
};

export function isShpYear(y: number): y is ShpYear {
  return Number.isInteger(y) && y >= 2007 && y <= 2025;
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
