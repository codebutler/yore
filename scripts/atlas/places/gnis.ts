// USGS GNIS 2021 domestic names (Archive/MainDomestic, one pipe-delimited
// file per state, with a BOM): the features the Places disc keeps.
//
// - A row's class must be one PLACE_CLASSES keeps, or a `Locale` whose name
//   says it is a campground or a rest area (GNIS has no class for either;
//   spec ruling 3). Everything else is dropped and counted by class.
// - Rows with no coordinates (PRIM_LAT_DEC 0 or blank) never plot and are
//   counted.
// - The header must be exactly the 2021 field list, so a changed layout
//   fails the build instead of shifting columns.
//
// Pure and headless.

import { CLASS_BY_NAME, type PlaceRow } from "../../../apps/atlas/places/format.ts";
import { STATE_ABBR } from "../../../apps/atlas/states.ts";

/** The states the disc covers: the 50, DC and Puerto Rico (as NRHP). */
const COVERED = new Set(Object.values(STATE_ABBR));

export const GNIS_2021_HEADER = [
  "FEATURE_ID",
  "FEATURE_NAME",
  "FEATURE_CLASS",
  "STATE_ALPHA",
  "STATE_NUMERIC",
  "COUNTY_NAME",
  "COUNTY_NUMERIC",
  "PRIMARY_LAT_DMS",
  "PRIM_LONG_DMS",
  "PRIM_LAT_DEC",
  "PRIM_LONG_DEC",
  "SOURCE_LAT_DMS",
  "SOURCE_LONG_DMS",
  "SOURCE_LAT_DEC",
  "SOURCE_LONG_DEC",
  "ELEV_IN_M",
  "ELEV_IN_FT",
  "MAP_NAME",
  "DATE_CREATED",
  "DATE_EDITED",
] as const;

const CAMPGROUND = /\b(Campground|Campgrounds|Camp Ground)$/;
const REST_AREA = /\b(Rest Area|Rest Stop|Roadside Rest)$/;

/** The Places class a GNIS class and name make, or null when dropped. */
export function placeClass(gnisClass: string, name: string): string | null {
  if (gnisClass === "Locale") {
    if (CAMPGROUND.test(name)) return "Campground";
    if (REST_AREA.test(name)) return "Rest area";
    return null;
  }
  // Rest areas, campgrounds and historic sites never come as a GNIS class.
  if (gnisClass === "Campground" || gnisClass === "Rest area" || gnisClass === "Historic site")
    return null;
  return CLASS_BY_NAME.has(gnisClass) ? gnisClass : null;
}

export interface GnisRead {
  rows: PlaceRow[];
  /** Data rows read. */
  read: number;
  /** Rows of a kept class with no coordinates. */
  noCoords: number;
  /** Rows kept, by Places class. */
  kept: Record<string, number>;
  /** A feature on a state line is listed in each state's file: its second
   *  row (the same FEATURE_ID) is dropped and counted. */
  duplicate: number;
  /** Rows of a territory (Guam, American Samoa…) outside the 50 states, DC and PR. */
  otherState: number;
  seen: Set<number>;
}

/** Adds one state file's kept rows to `into` (only those of `states`, when given). */
export function readGnisFile(
  text: string,
  what: string,
  into: GnisRead,
  states?: ReadonlySet<string>,
): void {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const head = (lines[0] ?? "").split("|");
  if (head.length !== GNIS_2021_HEADER.length || head.some((h, i) => h !== GNIS_2021_HEADER[i]))
    throw new Error(`gnis: header of ${what} is not the 2021 list (${head.join("|")})`);
  for (let n = 1; n < lines.length; n++) {
    const line = lines[n] ?? "";
    if (line === "") continue;
    const f = line.split("|");
    if (f.length !== GNIS_2021_HEADER.length)
      throw new Error(
        `gnis: ${what} line ${String(n + 1)} has ${String(f.length)} fields, expected ${String(GNIS_2021_HEADER.length)}`,
      );
    into.read++;
    const name = f[1] ?? "";
    const cls = placeClass(f[2] ?? "", name);
    if (!cls || (states && !states.has(f[3] ?? ""))) continue;
    if (!COVERED.has(f[3] ?? "")) {
      into.otherState++;
      continue;
    }
    const lat = Number(f[9]);
    const lon = Number(f[10]);
    if (
      !f[9] ||
      !f[10] ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      (lat === 0 && lon === 0)
    ) {
      into.noCoords++;
      continue;
    }
    const id = Number(f[0]);
    if (!Number.isInteger(id) || id <= 0)
      throw new Error(`gnis: ${what} line ${String(n + 1)} id ${String(f[0])}`);
    if (into.seen.has(id)) {
      into.duplicate++;
      continue;
    }
    into.seen.add(id);
    const elevText = f[15] ?? "";
    const elev = elevText === "" ? null : Number(elevText);
    into.rows.push({
      id,
      name,
      cls,
      state: f[3] ?? "",
      county: f[5] ?? "",
      lon,
      lat,
      elev: elev !== null && Number.isFinite(elev) ? elev : null,
      pop: 0,
      year: 0,
      nhl: false,
    });
    into.kept[cls] = (into.kept[cls] ?? 0) + 1;
  }
}

export function emptyGnisRead(): GnisRead {
  return { rows: [], read: 0, noCoords: 0, kept: {}, duplicate: 0, otherState: 0, seen: new Set() };
}
