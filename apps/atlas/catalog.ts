// apps/atlas/catalog.ts
// The edition catalog: every road map Atlas knows by year, and the years it
// does not have, with the honest reason. The single source of truth — the
// edition lists (editions.ts), the Layers panel's road rows (data-source.ts)
// and the manifest's packages derive from it, and catalog.test.ts holds the
// package registry and Help to it. Headless: no storage, no DOM.

/** How an edition's source files are laid out. */
export type EditionKind =
  | "tiger-rt"
  | "tiger-shp"
  | "tiger-ghp"
  | "dime"
  | "nhpn"
  | "expedia"
  | "regional"
  | "streets-trips"
  | "vmap0";

/** What an edition draws: every street, or the major roads only. */
export type EditionDetail = "streets" | "major";

/**
 * How an edition's lines were surveyed: the original TIGER lines, the years
 * the Census Bureau re-surveyed county after county (the MAF/TIGER Accuracy
 * Improvement Project), or the realigned lines every edition from 2009
 * carries. The road matcher's tolerance is keyed by it (road-match.ts
 * `SURVEY_RULES`; design 2026-11-22-atlas-time ruling 4).
 */
export type Survey = "original" | "resurveyed" | "realigned";

/** An edition's survey by its year (the one place a year becomes this fact). */
export function surveyOf(year: number): Survey {
  return year >= 2009 ? "realigned" : year >= 2002 ? "resurveyed" : "original";
}

/** One road map edition, as its card and the timeline describe it. */
export const REGIONS = {
  world: { label: "World", bounds: [-180, -85, 180, 85] },
  us: { label: "United States" },
  mexico: { label: "Guadalajara", bounds: [-103.667, 20.499, -102.999, 20.751] },
  "mexico-national": { label: "Mexico", bounds: [-118.5, 14.4, -86.6, 32.8] },
  canada: { label: "Canada", bounds: [-141, 41.6, -52.5, 83.1] },
  france: { label: "France", bounds: [-5.3, 41.3, 9.7, 51.2] },
  germany: { label: "Germany", bounds: [5.8, 47.2, 15.1, 55.1] },
  brazil: { label: "Brazil", bounds: [-74.0, -33.8, -32.3, 5.3] },
  argentina: { label: "Argentina", bounds: [-73.6, -55.1, -53.6, -21.8] },
  chile: { label: "Chile", bounds: [-75.7, -55.9, -66.4, -17.5] },
  colombia: { label: "Colombia", bounds: [-81.8, -4.3, -66.8, 13.4] },
  india: { label: "India", bounds: [68.1, 6.7, 97.4, 37.1] },
  indonesia: { label: "Indonesia", bounds: [95.0, -11.0, 141.1, 6.1] },
  "south-africa": { label: "South Africa", bounds: [16.4, -34.9, 32.9, -22.1] },
  malaysia: { label: "Malaysia", bounds: [99.6, 0.8, 119.3, 7.4] },
  philippines: { label: "Philippines", bounds: [116.9, 4.6, 126.7, 21.1] },
  algeria: { label: "Algeria", bounds: [-8.7, 19.0, 12.0, 37.1] },
  thailand: { label: "Thailand", bounds: [97.4, 5.6, 105.7, 20.5] },
  vietnam: { label: "Vietnam", bounds: [102.1, 8.5, 109.5, 23.4] },
  pakistan: { label: "Pakistan", bounds: [60.8, 20.7, 79.4, 37.0] },
  bangladesh: { label: "Bangladesh", bounds: [88.0, 20.7, 92.7, 26.7] },
  "saudi-arabia": { label: "Saudi Arabia", bounds: [34.5, 16.3, 55.7, 32.2] },
  "sri-lanka": { label: "Sri Lanka", bounds: [79.6, 5.9, 81.9, 9.9] },
  myanmar: { label: "Myanmar", bounds: [92.1, 9.8, 101.2, 28.5] },
  nepal: { label: "Nepal", bounds: [80.0, 26.3, 88.2, 30.5] },
  serbia: { label: "Serbia", bounds: [18.8, 41.8, 23.0, 46.2] },
  uruguay: { label: "Uruguay", bounds: [-58.5, -35.0, -53.1, -30.0] },
  cuba: { label: "Cuba", bounds: [-85.0, 19.8, -74.1, 23.3] },
  ethiopia: { label: "Ethiopia", bounds: [33.0, 3.4, 48.0, 14.9] },
  ghana: { label: "Ghana", bounds: [-3.3, 4.7, 1.3, 11.2] },
  tunisia: { label: "Tunisia", bounds: [7.5, 30.2, 11.6, 37.4] },
  sudan: { label: "Sudan", bounds: [21.8, 3.5, 38.6, 23.1] },
  japan: { label: "Japan", bounds: [122.7, 23.9, 149, 45.8] },
  australia: { label: "Australia", bounds: [112.9, -43.7, 153.7, -10.2] },
  "new-zealand": { label: "New Zealand", bounds: [166.4, -48.1, 178.7, -34.1] },
  "new-caledonia": { label: "New Caledonia", bounds: [163.5, -22.8, 168.2, -19.5] },
  africa: { label: "Africa", bounds: [-17.6, -34.9, 51.5, 37.4] },
  kenya: { label: "Kenya", bounds: [33.9, -4.7, 41.9, 5.1] },
  norway: { label: "Norway", bounds: [4.5, 57.9, 31.2, 71.2] },
  svalbard: { label: "Svalbard", bounds: [10.0, 74.3, 33.6, 80.8] },
  "north-macedonia": { label: "North Macedonia", bounds: [20.4, 40.8, 23.1, 42.4] },
  kyrgyzstan: { label: "Kyrgyzstan", bounds: [69.2, 39.1, 80.4, 43.4] },
  kazakhstan: { label: "Kazakhstan", bounds: [46.4, 40.5, 87.4, 55.5] },
  bulgaria: { label: "Bulgaria", bounds: [22.3, 41.2, 28.7, 44.3] },
  romania: { label: "Romania", bounds: [20.2, 43.5, 29.8, 48.4] },
  moldova: { label: "Moldova", bounds: [26.5, 45.4, 30.3, 48.6] },
  latvia: { label: "Latvia", bounds: [20.9, 55.6, 28.3, 58.2] },
  azerbaijan: { label: "Azerbaijan", bounds: [44.7, 38.4, 50.7, 41.9] },
  georgia: { label: "Georgia", bounds: [39.9, 41, 46.9, 43.7] },
  netherlands: { label: "Netherlands", bounds: [3.2, 50.7, 7.3, 53.6] },
  europe: { label: "Europe", bounds: [-25, 35, 45, 72] },
  "roman-empire": { label: "Roman Empire", bounds: [-9.5, 22.6, 41.6, 56.0] },
} as const;
export type AtlasRegion = keyof typeof REGIONS;
export function isRegionalMap(value: unknown): value is Exclude<AtlasRegion, "us"> {
  return typeof value === "string" && value !== "us" && Object.hasOwn(REGIONS, value);
}
export interface EditionSpec {
  readonly region?: AtlasRegion;
  /** "atlas-<year>" (or "atlas-<year>-<kind>" for a year's second map): the
   *  edition id and its disc package id. */
  readonly id: string;
  readonly year: number;
  /** "1992 Edition". */
  readonly label: string;
  readonly kind: EditionKind;
  /** "TIGER/Line 1992". */
  readonly source: string;
  /** "Census". */
  readonly publisher: string;
  /** The release date, from the release's own documentation; null until read. */
  readonly released: string | null;
  readonly licence?: string;
  /** The datum the source was filed in. */
  readonly datum:
    | "NAD27"
    | "NAD83"
    | "WGS84"
    | "GDA94"
    | "Arc 1960"
    | "ETRS89"
    | "RGNC91-93"
    | "RD New"
    | "RGF93"
    | "ITRF92"
    | "Unverified";
  readonly routable: boolean;
  readonly addresses: boolean;
  readonly detail: EditionDetail;
  /** How its lines were surveyed (Compare's tolerance). */
  readonly survey: Survey;
  /** "Every county". */
  readonly coverage: string;
  /** Distribution of source sheet editions when the map assembles a number of vintages. */
  readonly sheetEditions?: string;
  /** The card's one catalog note line. */
  readonly note: string | null;
  /**
   * Why there are no directions on this map, as the Directions panel says
   * it; null on an edition that routes. Set exactly when `routable` is false.
   */
  readonly noDirections: string | null;
  /**
   * The Map drop-down's row for a year with more than one map ("1997 Streets
   * (Expedia)"); null when the year has one map (the row is `yearLabel`).
   */
  readonly mapLabel: string | null;
}

/** A year Atlas has no edition for, and why. */
export interface MissingEdition {
  readonly year: number;
  readonly label: string;
  readonly reason: string;
}

/** A road map that is not a year: the built-in highways and Detailed. */
export interface BaseMap {
  readonly id: "base" | "atlas-data";
  readonly label: string;
  readonly sub: string;
  readonly builtin?: true;
}

/** The road-less map: land, water and state lines, no roads. */
export const NO_ROADS = "none";

/** The maps that are not years. */
export const BASE_MAPS: readonly BaseMap[] = Object.freeze([
  Object.freeze({ id: "base", label: "Built-in highways", sub: "Natural Earth", builtin: true }),
  Object.freeze({ id: "atlas-data", label: "Detailed", sub: "Natural Earth" }),
] as const);

const tigerRt = (
  year: number,
  source: string,
  datum: "NAD27" | "NAD83",
  note: string | null,
  released: string | null = null,
): EditionSpec =>
  Object.freeze({
    id: `atlas-${String(year)}`,
    year,
    label: `${String(year)} Edition`,
    kind: "tiger-rt",
    source,
    publisher: "Census",
    released,
    datum,
    routable: true,
    addresses: true,
    detail: "streets",
    survey: surveyOf(year),
    coverage: "Every county",
    note,
    noDirections: null,
    mapLabel: null,
  });

/** A TIGER/Line Shapefiles edition (2007 on): NAD83, roads classed by MTFCC. */
export const tigerShp = (year: number, released: string | null, note: string | null): EditionSpec =>
  Object.freeze({
    id: `atlas-${String(year)}`,
    year,
    label: `${String(year)} Edition`,
    kind: "tiger-shp",
    source: `TIGER/Line Shapefiles ${String(year)}`,
    publisher: "Census",
    released,
    datum: "NAD83",
    routable: true,
    addresses: true,
    detail: "streets",
    survey: surveyOf(year),
    coverage: "Every county",
    note,
    noDirections: null,
    mapLabel: null,
  });

/**
 * The 1980 city maps: the Census Bureau's GBF/DIME files (ICPSR 8378), one
 * per metropolitan area, city cores only. Streets carry names and address
 * ranges but no road class, so there are no directions; the towns Find
 * knows are the metropolitan areas' own names (scripts/atlas/tiger/
 * dime-assemble.ts). San Juan's file is undigitized and not on the disc.
 */
export const DIME_1980: EditionSpec = Object.freeze({
  id: "atlas-1980",
  year: 1980,
  label: "1980 Edition",
  kind: "dime",
  source: "GBF/DIME 1980",
  publisher: "Census",
  released: null,
  datum: "NAD27",
  routable: false,
  addresses: true,
  detail: "streets",
  // Not routable, so never compared; its own survey, before TIGER's.
  survey: "original",
  coverage: "323 metropolitan areas, city cores only",
  note: "Only the cores of 323 metropolitan areas were mapped in 1980; rural roads and small towns are missing. Addresses are found by ZIP code or by the area's name.",
  noDirections:
    "The 1980 city maps have no road classes, so Atlas cannot tell a freeway overpass from a crossing. No directions on this map.",
  mapLabel: null,
});

/**
 * The 1997 street map: Microsoft Expedia Streets 98's own road data (June
 * 1997), read from the product's `.mad` files (scripts/atlas/mappoint/,
 * spec 2026-11-24-atlas-commercial-atlases.md § 5.8–5.10). Every road part
 * with its road category, its name where the map labels it, and the address
 * ranges of its address index (GeoStreetFind), so Find searches addresses
 * and the towns those ranges name. No directions: its roads failed the
 * topology measurement (scripts/atlas/mappoint/expedia-topology.ts). The
 * default map of 1997; the NHPN highways stay as 1997's alternate.
 */
export const EXPEDIA_1997: EditionSpec = Object.freeze({
  id: "atlas-1997-streets",
  year: 1997,
  label: "1997 Streets",
  kind: "expedia",
  source: "Microsoft Expedia Streets 98",
  publisher: "Microsoft",
  released: "Data June 1997",
  datum: "NAD83",
  routable: false,
  addresses: true,
  detail: "streets",
  // Not routable, so never compared.
  survey: "original",
  coverage: "Every state",
  note: "From Microsoft Expedia Streets 98 (data June 1997), digitised by Microsoft's map supplier, not the Census Bureau. Addresses are its own ranges, found by town or ZIP code. Streets the original map leaves unnamed (mostly rural roads) are drawn without a name.",
  noDirections:
    "The 1997 street map's roads do not join up into a network Atlas can trust (many meet without a junction), so there are no directions on it. The 1997 highway map (NHPN) has directions.",
  mapLabel: "1997 Streets (Expedia)",
});

/**
 * The 1994 edition: TIGER/Line 1994 as Strategic Mapping's geocoder files
 * keep it, read from the street files of ABI's 1996 STREETS disc
 * (scripts/atlas/tiger94/; docs/superpowers/specs/2026-11-24-atlas-
 * tiger94.md). Every street with its names and address ranges, on the files'
 * 1e-4 degree grid. The files carry ZIP codes but no town names, and a
 * drawing layer rather than a road class (a ramp is filed as a street), so
 * the disc finds addresses by ZIP, or by the Postal Service's names for a
 * ZIP from the disc's city table (scripts/atlas/tiger94/ctyst.ts), and
 * never routes.
 */
export const TIGER_1994: EditionSpec = Object.freeze({
  id: "atlas-1994",
  year: 1994,
  label: "1994 Edition",
  kind: "tiger-ghp",
  source: "TIGER/Line 1994",
  publisher: "Census",
  released: null,
  datum: "NAD27",
  routable: false,
  addresses: true,
  detail: "streets",
  survey: "original",
  coverage: "Every county",
  mapLabel: null,
  note: "Read from the street files of a 1996 business-directory CD, which keep TIGER/Line 1994 on an 11 m grid. The files name a ZIP code for each address, not a town; an address is found by its ZIP code or by any name the Postal Service accepts for that ZIP, from the same CD's city table.",
  noDirections:
    "This copy of the 1994 map files no road classes (a ramp is filed as a street), so Atlas cannot route on it. No directions on this map.",
});

/**
 * An NHPN edition (1995, 1997, 1998, 2004): the FHWA National Highway
 * Planning Network of a year no TIGER/Line copy survives for — the major
 * roads, no streets or addresses. `routable` is the topology measurement's
 * verdict (scripts/atlas/nhpn/measurements.json; catalog.test.ts holds the
 * two together). The note is the year's missing-TIGER reason.
 */
const nhpn = (
  year: number,
  version: string,
  released: string,
  routable: boolean,
  note: string,
): EditionSpec =>
  Object.freeze({
    id: `atlas-${String(year)}`,
    year,
    label: `${String(year)} Edition`,
    kind: "nhpn",
    source: `National Highway Planning Network ${version}`,
    publisher: "FHWA",
    released,
    datum: "NAD83",
    routable,
    addresses: false,
    detail: "major",
    // FHWA's own lines, never measured against each other: Compare between
    // NHPN years takes the wider tolerance (road-match.ts SURVEY_RULES).
    survey: "resurveyed",
    coverage: "Every state",
    note,
    noDirections: null,
    mapLabel: null,
  });

/** The note on every edition from 2022: Connecticut's counties are its planning regions. */
export const CT_PLANNING_REGIONS =
  "In Connecticut, Find lists the nine planning regions, which took the place of its eight counties in 2022.";

/** Every edition, ascending by year. */
export const EDITIONS: readonly EditionSpec[] = Object.freeze([
  DIME_1980,
  tigerRt(
    1990,
    "TIGER/Line 1990",
    "NAD27",
    "Hawaii is drawn as filed and may sit a little off. Hardin County, KY is incomplete in the surviving 1990 archive, and New York place names come from the 1992 TIGER/Line name table.",
  ),
  tigerRt(1992, "TIGER/Line 1992", "NAD27", "Hawaii is drawn as filed and may sit a little off."),
  TIGER_1994,
  nhpn(
    1995,
    "2.02",
    "Issued 1996",
    true,
    "No copy of the 1995 TIGER/Line edition can be downloaded today, so this year shows the national major roads.",
  ),
  {
    id: "atlas-1996",
    year: 1996,
    label: "1996 Edition",
    kind: "expedia",
    source: "Microsoft Automap Streets Plus 1997 Edition",
    publisher: "Microsoft",
    released: "Map file dated August 1996",
    datum: "Unverified",
    routable: false,
    addresses: true,
    detail: "streets",
    survey: "original",
    coverage: "50 states and DC",
    note: "Built locally from the 1997 Edition CD. August 1996 dates the map file. The road survey date is unknown.",
    noDirections: "Road connectivity has not been qualified for directions.",
    mapLabel: null,
  },
  EXPEDIA_1997,
  nhpn(
    1998,
    "2.2",
    "Issued 1999",
    true,
    "No copy of the 1998 TIGER/Line edition can be downloaded today, so this year shows the national major roads.",
  ),
  // `released` is each release's documentation, verbatim
  // (scripts/atlas/tiger/dictionaries/<year>.json `source.released`).
  // 1999's Nebraska 31137–31185 survive nowhere (scripts/atlas/tiger/
  // expected-counties.ts ARCHIVE_GAPS); Help carries this note verbatim.
  tigerRt(
    1999,
    "TIGER/Line 1999",
    "NAD83",
    "Western Nebraska (25 counties) is missing from every surviving copy of this release.",
    "Issued June 2000",
  ),
  tigerRt(2000, "TIGER/Line 2000", "NAD83", null),
  tigerRt(2001, "TIGER/Line 2001", "NAD83", null),
  tigerRt(2002, "TIGER/Line 2002", "NAD83", null, "Issued January 2003"),
  tigerRt(2003, "TIGER/Line 2003", "NAD83", null, "Issued March 2004"),
  tigerRt(2004, "TIGER/Line 2004 Second Edition", "NAD83", null),
  tigerRt(2005, "TIGER/Line 2005 Second Edition", "NAD83", null, "Issued May 2006"),
  tigerRt(2006, "TIGER/Line 2006 Second Edition", "NAD83", null),
  // The TIGER/Line Shapefile years, one edition each (scripts/atlas/tiger/shp-years.ts).
  // From 2022 the Census Bureau files Connecticut by its nine planning
  // regions in place of its eight counties; Help carries the note verbatim.
  ...Array.from({ length: 2026 - 2007 + 1 }, (_, i) =>
    tigerShp(2007 + i, null, 2007 + i >= 2022 ? CT_PLANNING_REGIONS : null),
  ),
]);

/**
 * A year's second (third, …) maps: catalog editions that are not the year's
 * default. The Map drop-down lists them under the year by `mapLabel`, and
 * a choice may name one (map-choice.ts `MapChoice.edition`); the timeline
 * and the years after it use the default (`EDITIONS`).
 */
export const ALTERNATE_EDITIONS: readonly EditionSpec[] = Object.freeze([
  Object.freeze({
    ...nhpn(
      1997,
      "2.1",
      "Issued 1997",
      true,
      "The only 1997 TIGER/Line copy online was corrected by a third party, so the 1997 highway map shows the national major roads.",
    ),
    mapLabel: "1997 Highways (NHPN)",
  }),
  Object.freeze({
    id: "atlas-1997-trip",
    year: 1997,
    label: "1997 Trip Planner",
    kind: "expedia",
    source: "Microsoft Expedia Trip Planner 98",
    publisher: "Microsoft",
    released: "Data August 1997",
    datum: "NAD83",
    routable: false,
    addresses: false,
    detail: "major",
    survey: "original",
    coverage: "50 states and DC",
    note: "The August 1997 Trip Planner map shows named highways across all 50 states and DC. Some freeway overpasses share a junction with the road below.",
    noDirections:
      "Trip Planner joins some roads at overpasses. Choose 1997 Highways (NHPN) for directions.",
    mapLabel: "1997 Highways (Trip Planner)",
  }),
  Object.freeze({
    id: "atlas-2004-streets",
    year: 2004,
    label: "2004 Streets",
    kind: "streets-trips",
    source: "Microsoft Streets & Trips 2005",
    publisher: "Microsoft",
    released: "Data May 2004",
    datum: "NAD83",
    routable: false,
    addresses: true,
    detail: "streets",
    survey: "original",
    coverage: "Every state",
    note: "Microsoft Streets & Trips 2005 combines Geographic Data Technology (2003) and NAVTEQ (2004) street data. Find searches the map’s house numbers by town or ZIP code.",
    noDirections: "Choose 2004 Edition for directions.",
    mapLabel: "2004 Streets (Streets & Trips)",
  } as const),
]);

/** Regional rows use independent package channels. Europe 2005 stays
 * unavailable until the verified MapPoint build is published. */
const EUROPE_EDITIONS: readonly EditionSpec[] = [
  {
    region: "europe",
    id: "atlas-europe-2005",
    year: 2005,
    label: "Europe 2005",
    kind: "regional",
    source: "MapPoint Europe 2006",
    publisher: "NAVTEQ 2005 / OS",
    released: null,
    datum: "WGS84",
    routable: false,
    addresses: true,
    detail: "streets",
    survey: "original",
    coverage: "Europe",
    note: "Street names and house-number ranges where supplied by the installed disc.",
    noDirections: "The European street edition has no verified routing graph.",
    mapLabel: "Europe 2005",
  },
];

const MEXICO_EDITIONS: readonly EditionSpec[] = [
  {
    region: "mexico",
    id: "atlas-mexico-2004",
    year: 2004,
    label: "Guadalajara 2004",
    mapLabel: "Guadalajara 2004",
    kind: "regional",
    source: "INEGI F13D65 + F13D66 (1995), Jalisco (2004)",
    publisher: "INEGI",
    released: null,
    licence: "INEGI Términos de Libre Uso",
    datum: "ITRF92",
    routable: false,
    addresses: false,
    detail: "streets",
    survey: "original",
    coverage: "Guadalajara Oeste and Este, Jalisco",
    note: "F13D65 Oeste (June 1995) and F13D66 Este (January 1995) draw unnamed streets. Selected avenues carry names on the Jalisco 1:250,000 lines, surveyed October 2003 and revised May 2004.",
    noDirections: "Street topology is unverified. The source has no house-number ranges.",
  },
];
// Distinct from the two-sheet pilot. Its "mexico" key survives in saved trips.
const mexicoSheetCounts: readonly (readonly [number, number, number])[] = [
  [110, 109, 99],
  [130, 129, 117],
  [281, 277, 257],
  [491, 485, 446],
  [737, 729, 642],
  [1007, 996, 823],
  [1288, 1274, 988],
  [1515, 1498, 1105],
  [1925, 1903, 1295],
  [2235, 2207, 1478],
  [2281, 2253, 1506],
  [2304, 2276, 1520],
  [2313, 2285, 1527],
];
// INEGI's dated Series II inventory has no sheet repeated across edition years.
const mexicoSheetVintages = [
  [1991, 1],
  [1994, 19],
  [1995, 90],
  [1996, 20],
  [1997, 151],
  [1998, 210],
  [1999, 246],
  [2000, 270],
  [2001, 281],
  [2002, 227],
  [2003, 410],
  [2004, 310],
  [2005, 46],
  [2006, 23],
  [2007, 9],
] as const;
const MEXICO_NATIONAL_EDITIONS: readonly EditionSpec[] = mexicoSheetCounts.map(
  ([sheets, roads, streets], i) => {
    const year = 1995 + i;
    const label = "Mexico " + String(year);
    const coverage =
      String(sheets) +
      " available sheets (1991–" +
      String(year) +
      "), " +
      String(roads) +
      " with roads or tracks, " +
      String(streets) +
      " with streets";
    return {
      region: "mexico-national",
      id: "atlas-mexico-national-" + String(year),
      year,
      label,
      mapLabel: label,
      kind: "regional",
      source: "INEGI Serie II · " + coverage + (year >= 2005 ? " · Urban census text omitted" : ""),
      publisher: "INEGI",
      released: null,
      licence: "INEGI Términos de Libre Uso",
      datum: "ITRF92",
      routable: false,
      addresses: false,
      detail: "streets",
      survey: "original",
      coverage,
      sheetEditions:
        "Sheet editions by year: " +
        mexicoSheetVintages
          .filter(([vintage]) => vintage <= year)
          .map(([vintage, count]) => String(vintage) + " (" + String(count) + ")")
          .join(", ") +
        ".",
      note:
        year < 2004
          ? "Street lines are unnamed. Numbered highways appear where recorded."
          : year === 2004
            ? "The 2004 state maps supply named avenues, highways, railways and settlements."
            : "Street names come from the 2004 state maps. The urban census text layer is omitted." +
              (year === 2007
                ? " The 2007 municipal boundary metadata records projection and municipal key processing in 2010."
                : ""),
      noDirections: "Street topology is unverified. The source has no house-number ranges.",
    };
  },
);
const CANADA_EDITIONS: readonly EditionSpec[] = [
  {
    region: "canada",
    id: "atlas-canada-1997",
    year: 1997,
    label: "Canada 1997",
    mapLabel: "Canada 1997",
    kind: "regional",
    source: "NRCan VMap Level 1 (1:250,000)",
    publisher: "Natural Resources Canada",
    released: "1997",
    licence: "Open Government Licence – Canada",
    datum: "WGS84",
    routable: false,
    addresses: false,
    detail: "major",
    survey: "original",
    coverage: "Canada (24 VMap1 libraries)",
    note: "534,610 operational road segments at 1:250,000 across 24 NRCan VMap Level 1 libraries (201,438 named) and 23,359 named built-up areas and settlements.",
    noDirections:
      "VMap Level 1 topographic roads have no verified routing topology or address ranges.",
  },
  ...[2001, 2005, 2006, 2007].map((year) => ({
    region: "canada" as const,
    id: "atlas-canada-" + String(year),
    year,
    label: "Canada " + String(year),
    mapLabel: "Canada " + String(year),
    kind: "regional" as const,
    source: "Road Network File and 2006 Census geographic attributes",
    publisher: "Statistics Canada",
    released: null,
    licence: "Open Government Licence – Canada",
    datum: "NAD83" as const,
    routable: false,
    addresses: true,
    detail: "streets" as const,
    survey: "original" as const,
    coverage: "Canada",
    note: "Municipality searches use matching 2006 census subdivisions. Civic ranges may be imputed. Freeway overpasses share endpoints with the streets below, so directions are unavailable.",
    noDirections: "The census road network joins freeway overpasses to surface streets.",
  })),
];
const FRANCE_EDITIONS: readonly EditionSpec[] = [1999, 2000, 2001, 2003, 2006, 2007].map(
  (year) => ({
    region: "france",
    id: `atlas-france-${String(year)}`,
    year,
    label: `France ${String(year)}`,
    kind: "regional",
    source: "ROUTE 500 and GEOFLA",
    publisher: "IGN",
    released: null,
    datum: "RGF93",
    routable: true,
    addresses: false,
    detail: "major",
    survey: "original",
    coverage: "Metropolitan France",
    note: "Classified roads and commune boundaries. Directions omit turn restrictions and one-way rules.",
    noDirections: null,
    mapLabel: `France ${String(year)}`,
  }),
);
const NETHERLANDS_EDITIONS: readonly EditionSpec[] = [1997, 2006, 2016, 2026].map((year) => ({
  region: "netherlands",
  id: "atlas-netherlands-" + String(year),
  year,
  label: "Netherlands " + String(year),
  kind: "regional",
  source: "NWB-Wegen",
  publisher: "Rijkswaterstaat",
  released: null,
  datum: "RD New",
  routable: year !== 2026,
  addresses: true,
  detail: "streets",
  survey: "original",
  coverage: "Netherlands",
  note: "Each edition shows the register filtered to 1 January of its year. Before about 1997 its folders show roads present at the start of the record. Directions use sections recorded as bidirectional.",
  noDirections:
    year === 2026
      ? "The bidirectional 2026 road sections do not connect the Amsterdam and Utrecht test stops. Choose 2016 for directions."
      : null,
  mapLabel: "Netherlands " + String(year),
}));
function globalMapEdition(
  region: AtlasRegion,
  released: string,
  publisher: string,
  licence: string,
  note = "Road classes and named settlements at 1:1 million.",
  source = "Global Map " + REGIONS[region].label + " 1.0",
): EditionSpec {
  const country = REGIONS[region].label;
  const year = Number(released.slice(0, 4));
  const label = country + " " + String(year);
  return {
    region,
    id: "atlas-" + region + "-" + String(year),
    year,
    label,
    kind: "regional",
    source,
    publisher,
    released,
    licence,
    datum: "WGS84",
    routable: false,
    addresses: false,
    detail: "major",
    survey: "original",
    coverage: country,
    note,
    noDirections: "Global Map supplies unnamed roads without routing or address data.",
    mapLabel: label,
  };
}
const GEORGIA_EDITIONS = [
  globalMapEdition(
    "georgia",
    "2008-01-18",
    "ISCGM / NAPR",
    "Attribution required. Report commercial use to NAPR.",
  ),
];
const AZERBAIJAN_EDITIONS = [
  globalMapEdition(
    "azerbaijan",
    "2008-10-20",
    "ISCGM / State Committee Land and Cartography",
    "Attribution required. Report commercial use to the State Committee Land and Cartography.",
  ),
];
const JAPAN_EDITIONS = [
  globalMapEdition(
    "japan",
    "2000-11-28",
    "ISCGM / Geographical Survey Institute, Japan",
    "Global Map of Japan ©ISCGM/GSI, Japan. Adapted by Atlas. GSI terms require source and edit credit.",
    "55,004 operational roads. The original transport layer also contains rail lines and tunnels. Named settlements come from the population point layer.",
  ),
];
const AUSTRALIA_EDITIONS: readonly EditionSpec[] = [
  globalMapEdition(
    "australia",
    "2001-01-01",
    "ISCGM / Geoscience Australia",
    "Global Map Australia 1M 2001 © Commonwealth of Australia (Geoscience Australia).",
    "81,553 roads at 1:1 million and 10,128 named settlements from two point layers.",
  ),
  {
    region: "australia",
    id: "atlas-australia-2006",
    year: 2006,
    label: "Australia 2006",
    kind: "regional",
    source: "GEODATA TOPO 250K Series 3",
    publisher: "Geoscience Australia",
    released: "2006-08-18",
    licence: "CC BY 4.0 (Commonwealth of Australia / Geoscience Australia)",
    datum: "GDA94",
    routable: false,
    addresses: false,
    detail: "major",
    survey: "original",
    coverage: "Australia",
    note: "459,525 roads at 1:250,000, including 80,975 named or route-numbered segments and 1,681 named populated places.",
    noDirections: "TOPO 250K supplies no house-number ranges or verified routing topology.",
    mapLabel: "Australia 2006",
  },
];
const AFRICA_EDITIONS: readonly EditionSpec[] = [
  {
    region: "africa",
    id: "atlas-africa-1985",
    year: 1985,
    label: "Africa 1985",
    kind: "regional",
    source: "Michelin Africa 1:4,000,000 road maps (1985–1986)",
    publisher: "Jedwab & Storeygard / Princeton University Library",
    released: "2021-08-19",
    licence: "CC BY-NC-SA 4.0",
    datum: "WGS84",
    routable: false,
    addresses: false,
    detail: "major",
    survey: "original",
    coverage: "Africa",
    note: "20,099 classified continental road segments digitised from three 1985–1986 Michelin 1:4M sheets (major rail excluded).",
    noDirections: "Digitised continental road maps supply unnamed roads without routing data.",
    mapLabel: "Africa 1985",
  },
  {
    region: "africa",
    id: "atlas-africa-1994",
    year: 1994,
    label: "Africa 1994",
    kind: "regional",
    source: "Michelin Africa 1:4,000,000 road maps (1993–1995)",
    publisher: "Jedwab & Storeygard / Princeton University Library",
    released: "2021-08-19",
    licence: "CC BY-NC-SA 4.0",
    datum: "WGS84",
    routable: false,
    addresses: false,
    detail: "major",
    survey: "original",
    coverage: "Africa",
    note: "21,862 classified continental road segments digitised from 1993–1995 Michelin 1:4M sheets (major rail excluded).",
    noDirections: "Digitised continental road maps supply unnamed roads without routing data.",
    mapLabel: "Africa 1994",
  },
];
const KENYA_EDITIONS: readonly EditionSpec[] = [
  {
    region: "kenya",
    id: "atlas-kenya-1988",
    year: 1988,
    label: "Kenya 1988",
    kind: "regional",
    source: "Historical road network of Kenya (1950s–1980s, v1.2)",
    publisher: "University of Cologne (CRC TRR 228)",
    released: "2025-05-14",
    licence: "CC BY 4.0 (DOI 10.5880/TRR228DB.37)",
    datum: "Arc 1960",
    routable: false,
    addresses: false,
    detail: "major",
    survey: "original",
    coverage: "Kenya",
    sheetEditions: "Extracted from 520 Survey of Kenya / DOS topographic sheets dated 1947–1988.",
    note: "16,648 classified road segments across 3 surface classes (Main Road, Secondary Road, Dry Weather Road/Track), reprojected from Arc 1960 UTM 37N to WGS84.",
    noDirections:
      "Digitised topographic sheets supply unnamed roads without routing or address data.",
    mapLabel: "Kenya 1988",
  },
];
const NORWAY_EDITIONS: readonly EditionSpec[] = [
  {
    region: "norway",
    id: "atlas-norway-2006",
    year: 2006,
    label: "Norway 2006",
    kind: "regional",
    source: "N50 Kartdata Historiske Data 2006",
    publisher: "Kartverket",
    released: "2006-02-07",
    licence: "CC BY 4.0 (Kartverket)",
    datum: "ETRS89",
    routable: false,
    addresses: false,
    detail: "streets",
    survey: "original",
    coverage: "Norway (431 municipalities)",
    note: "732,625 road segments at 1:50,000 across 431 municipalities, including 164,424 numbered European, national and county routes and 2,877 named settlements.",
    noDirections:
      "N50 topographic road centrelines supply no house-number ranges or routing topology.",
    mapLabel: "Norway 2006",
  },
  {
    region: "norway",
    id: "atlas-norway-2007",
    year: 2007,
    label: "Norway 2007",
    kind: "regional",
    source: "N50 Kartdata Historiske Data 2007",
    publisher: "Kartverket",
    released: "2007-01-11",
    licence: "CC BY 4.0 (Kartverket)",
    datum: "ETRS89",
    routable: false,
    addresses: false,
    detail: "streets",
    survey: "original",
    coverage: "Norway (431 municipalities)",
    note: "723,553 road segments at 1:50,000 across 431 municipalities, including 161,934 numbered European, national and county routes and 2,878 named settlements.",
    noDirections:
      "N50 topographic road centrelines supply no house-number ranges or routing topology.",
    mapLabel: "Norway 2007",
  },
];
const SVALBARD_EDITIONS: readonly EditionSpec[] = [
  {
    region: "svalbard",
    id: "atlas-svalbard-2009",
    year: 2009,
    label: "Svalbard 2009",
    kind: "regional",
    source: "S100 Kartdata 2009",
    publisher: "Norwegian Polar Institute",
    released: "2009-08-01",
    licence: "CC BY 4.0 (Norwegian Polar Institute)",
    datum: "ETRS89",
    routable: false,
    addresses: false,
    detail: "streets",
    survey: "original",
    coverage: "Svalbard",
    note: "447 roads and 341 vehicle tracks at 1:100,000 with 47 named settlements, stations and mines across Spitsbergen and the archipelago.",
    noDirections: "S100 topographic roads are unnamed and supply no routing graph.",
    mapLabel: "Svalbard 2009",
  },
];
const NEW_CALEDONIA_EDITIONS: readonly EditionSpec[] = [
  {
    region: "new-caledonia",
    id: "atlas-new-caledonia-2019",
    year: 2019,
    label: "New Caledonia 2019",
    kind: "regional",
    source: "BDROUTE-NC (DITTT / Géorep, 2019)",
    publisher: "DITTT Nouvelle-Calédonie",
    released: "2019-12-31",
    licence: "Licence Ouverte / Etalab 2.0 (DITTT Nouvelle-Calédonie)",
    datum: "RGNC91-93",
    routable: false,
    addresses: false,
    detail: "streets",
    survey: "realigned",
    coverage: "New Caledonia",
    note: "274,570 road and track segments valid through 2019, including 44,518 named street and route segments across 5,194 street names and 779 named localities.",
    noDirections: "BDROUTE-NC is built without house-number ranges or verified turn rules.",
    mapLabel: "New Caledonia 2019",
  },
];
const NEW_ZEALAND_EDITIONS = [
  globalMapEdition(
    "new-zealand",
    "2007-06-14",
    "ISCGM / Land Information New Zealand",
    "Attribution required for commercial and non-commercial use. Global Map of New Zealand © ISCGM / Land Information New Zealand, New Zealand Crown Copyright Reserved",
    "24,161 roads. The source gives no route class for any road. Named built-up areas appear as polygons.",
  ),
];
const NORTH_MACEDONIA_EDITIONS = [
  globalMapEdition(
    "north-macedonia",
    "2006-03-08",
    "ISCGM / Republic of Macedonia, Agency for Real Estate Cadastre",
    "Attribution required for non-commercial use. Commercial use prohibited.",
    "644 classified roads and 291 named settlement points. Skopje appears in the source’s separate built-up polygon layer.",
    "Global Map Macedonia 1.0",
  ),
];
const KYRGYZSTAN_EDITIONS = [
  globalMapEdition(
    "kyrgyzstan",
    "2003-07-12",
    "ISCGM / State Service of Cartography and Geodesy of Kyrgyz Republic",
    "Attribution required for non-commercial use. Commercial use prohibited.",
    "The source marks all 1,731 roads as “Doubtful”. Two point layers supply 436 named settlements.",
    "Global Map Kyrgyz 1.0",
  ),
];
const KAZAKHSTAN_EDITIONS = [
  globalMapEdition(
    "kazakhstan",
    "2003-07-12",
    "ISCGM / STE Kartinform, Kazakhstan",
    "Attribution required for non-commercial use. Commercial use prohibited.",
    "4,272 classified roads and 234 named settlement points. The release retains Soviet-era place names.",
  ),
];
const BULGARIA_EDITIONS = [
  globalMapEdition(
    "bulgaria",
    "2009-12-25",
    "ISCGM / The Agency by Geodesy, cartography and cadastre, Bulgaria",
    "Credit required for non-commercial use. For commercial use, inquire with Bulgaria’s geodesy, cartography and cadastre agency.",
    "246 classified road records and 4,642 named places from two point layers.",
  ),
];
const ROMANIA_EDITIONS = [
  globalMapEdition(
    "romania",
    "2008-02-18",
    "ISCGM / National Agency for Cadastre and Land Registration",
    "Credit required for non-commercial use. Inquire with NACLR for commercial use.",
    "5,658 roads, including 13 under construction, and 243 named settlement points.",
  ),
];
const MOLDOVA_EDITIONS = [
  globalMapEdition(
    "moldova",
    "2008-06-03",
    "ISCGM / Agency for Land Relations and Cadastre, Moldova",
    "Credit required for non-commercial use. For commercial use, inquire with the Agency for Land Relations and Cadastre.",
    "316 classified roads and 1,040 named settlement points.",
  ),
];
const LATVIA_EDITIONS = [
  globalMapEdition(
    "latvia",
    "2006-08-22",
    "ISCGM / Latvian Geospatial Information Agency",
    "Credit required for non-commercial use. Contact LGIA for commercial use.",
    "Classified roads at 1:500,000 accuracy. City labels come from the Atlas base map.",
  ),
];
const ROMAN_EMPIRE_EDITIONS: readonly EditionSpec[] = [
  {
    region: "roman-empire",
    id: "atlas-roman-empire-150",
    year: 150,
    label: "Roman Empire 150",
    kind: "regional",
    source: "Itiner-e (2024) & Hanson OXREP (2016)",
    publisher: "Itiner-e / OXREP",
    released: "2024",
    licence: "CC BY 4.0",
    datum: "WGS84",
    routable: true,
    addresses: false,
    detail: "major",
    survey: "original",
    coverage: "Roman Empire (Europe, North Africa, Near East)",
    note: "14,769 named Roman road segments (299,171 km) from Itiner-e and 1,387 ancient cities from Hanson (2016). Directions route on the ancient road network; travel times use modern highway estimates.",
    noDirections: null,
    mapLabel: "Roman Empire c. 150 CE",
  },
];
const WORLD_EDITIONS: readonly EditionSpec[] = [
  {
    region: "world",
    id: "atlas-world-1985",
    year: 1985,
    label: "World c. 1980s",
    kind: "vmap0",
    source: "Vector Map Level 0 (VMap0)",
    publisher: "NIMA / GIS-Lab",
    released: null,
    datum: "WGS84",
    routable: false,
    addresses: false,
    detail: "major",
    survey: "original",
    coverage: "World",
    note: "Roads and railways from navigation charts revised between 1967 and 1998. Soviet names include Ustinov (1984–87). Roads have no names or numbers.",
    noDirections:
      "VMap0 classifies roads by route type. Access control and freeway junctions are unverified.",
    mapLabel: "World c. 1980s",
  },
  {
    region: "world",
    id: "atlas-world-2005",
    year: 2005,
    label: "World c. 2005",
    kind: "vmap0",
    source: "Global Roads Open Access Data Set (gROADS) v1",
    publisher: "CIESIN / ITOS (SEDAC)",
    released: "2013",
    licence: "CC BY 4.0 (CIESIN / ITOS & GeoNames)",
    datum: "WGS84",
    routable: false,
    addresses: false,
    detail: "major",
    survey: "original",
    coverage: "World",
    note: "2,198,706 global road segments compiled from national and regional road datasets spanning roughly 1980–2010 across all six inhabited continents, paired with 34,264 populated places (population 15,000+) from GeoNames.",
    noDirections:
      "gROADS v1 merges heterogeneous national sources without verified global routing topology.",
    mapLabel: "World c. 2005",
  },
];
const GERMANY_EDITIONS: readonly EditionSpec[] = [
  {
    region: "germany",
    id: "atlas-germany-2007",
    year: 2007,
    label: "Germany 2007",
    kind: "regional",
    source: "BKG DLM250 2007",
    publisher: "BKG",
    released: "2007",
    licence: "dl-de/by-2-0 (BKG)",
    datum: "ETRS89",
    routable: true,
    addresses: false,
    detail: "major",
    survey: "original",
    coverage: "Germany (16 Länder)",
    note: "256,266 operational road segments at 1:250,000 across Germany (20,625 Autobahn, 44,998 Bundesstraße, 65,822 Landesstraße, and 124,821 Kreis- and connecting road segments; 194,318 named) with 12,340 inhabited municipalities.",
    noDirections: null,
    mapLabel: "Germany 2007",
  },
];
const BRAZIL_EDITIONS = [
  globalMapEdition(
    "brazil",
    "2007-10-17",
    "ISCGM / IBGE",
    "Global Map of Brazil © ISCGM/IBGE. Attribution required for non-commercial use; contact IBGE for commercial use.",
    "53,426 roads at 1:1 million across Brazil and 21,771 named settlements from two point layers.",
  ),
];
const ARGENTINA_EDITIONS = [
  globalMapEdition(
    "argentina",
    "2007-01-15",
    "ISCGM / IGM Argentina",
    "Global Map of Argentina © ISCGM / Instituto Geografico Militar de Argentina. Attribution required for non-commercial use.",
    "8,039 classified primary and secondary roads at 1:1 million and 26 named settlement points.",
  ),
];
const CHILE_EDITIONS = [
  globalMapEdition(
    "chile",
    "2008-02-21",
    "ISCGM / IGM Chile",
    "Global Map of Chile © ISCGM / Instituto Geografico Militar de Chile. Attribution required.",
    "22,079 classified roads at 1:1 million and 595 named settlement points.",
  ),
];
const COLOMBIA_EDITIONS = [
  globalMapEdition(
    "colombia",
    "2009-08-25",
    "ISCGM / IGAC",
    "Global Map of Colombia © ISCGM / IGAC. Attribution required for non-commercial use.",
    "7,801 unclassified roads at 1:1 million drawn as Other roads, with 1,105 named administrative centres.",
  ),
];
const INDIA_EDITIONS = [
  globalMapEdition(
    "india",
    "2007-09-19",
    "ISCGM / Survey of India",
    "Global Map of India © ISCGM/Survey of India. Attribution required for non-commercial use.",
    "31,684 roads at 1:1 million across India and 15,873 named settlement points.",
  ),
];
const INDONESIA_EDITIONS = [
  globalMapEdition(
    "indonesia",
    "2007-10-11",
    "ISCGM / BIG Indonesia",
    "Global Map of Indonesia ©ISCGM/Indonesia. Attribution required.",
    "4,233 roads at 1:1 million across the Indonesian archipelago and 3,041 named settlement points.",
  ),
];
const SOUTH_AFRICA_EDITIONS = [
  globalMapEdition(
    "south-africa",
    "2007-05-21",
    "ISCGM / Chief Directorate NGI",
    "Global Map of the Republic of South Africa © ISCGM/State Copyright, Chief Directorate of National Geo-spatial Information.",
    "3,615 classified primary and secondary roads at 1:1 million and 772 named settlement points.",
  ),
];
const MALAYSIA_EDITIONS = [
  globalMapEdition(
    "malaysia",
    "2007-03-26",
    "ISCGM / JUPEM Malaysia",
    "Global Map of Malaysia ©ISCGM/ The Department of Survey and Mapping Malaysia. Attribution required for non-commercial use.",
    "4,467 unclassified roads at 1:1 million drawn as Other roads, with 2,328 named settlements from two point layers.",
  ),
];
const PHILIPPINES_EDITIONS = [
  globalMapEdition(
    "philippines",
    "2009-08-26",
    "ISCGM / NAMRIA",
    "Global Map of Philippines ©ISCGM/ National Mapping and Resource Information Authority, Philippines. Non-commercial attribution required.",
    "1,470 classified primary and secondary roads at 1:1 million and 1,411 named settlement points.",
  ),
];
const ALGERIA_EDITIONS = [
  globalMapEdition(
    "algeria",
    "2007-07-19",
    "ISCGM / INCT Algeria",
    "Global Map of Algeria © ISCGM/The National Institute of Cartography and Remote Sensing, Algeria. Attribution required for non-commercial use.",
    "3,988 roads at 1:1 million across Algeria and 864 named settlement points.",
  ),
];
const THAILAND_EDITIONS = [
  globalMapEdition(
    "thailand",
    "2000-11-28",
    "ISCGM / Royal Thai Survey Department",
    "Global Map of Thailand ©ISCGM/ Royal Thai Survey Department. Attribution required for non-commercial use.",
    "2,697 classified roads at 1:1 million across Thailand and 28 named settlement points.",
  ),
];
const VIETNAM_EDITIONS = [
  globalMapEdition(
    "vietnam",
    "2007-03-23",
    "ISCGM / DSM MONRE Vietnam",
    "Global Map of Vietnam ©ISCGM/ Department of Survey and Mapping, Ministry of Natural Resources and Environment - Vietnam. Attribution required for non-commercial use.",
    "1,457 roads at 1:1 million across Vietnam (from 1:500,000 topographic maps) and 660 named settlement points.",
  ),
];
const PAKISTAN_EDITIONS = [
  globalMapEdition(
    "pakistan",
    "2008-04-14",
    "ISCGM / Survey of Pakistan",
    "Global Map of Pakistan © ISCGM/Survey of Pakistan. Attribution required for non-commercial use.",
    "8,044 roads at 1:1 million across Pakistan and 550 named settlement points.",
  ),
];
const BANGLADESH_EDITIONS = [
  globalMapEdition(
    "bangladesh",
    "2001-07-22",
    "ISCGM / Survey of Bangladesh",
    "Global Map of Bangladesh © ISCGM/ Survey of Bangladesh. Attribution required for non-commercial use; commercial use not permitted.",
    "1,558 primary roads at 1:1 million across Bangladesh and 462 named settlements from two point layers.",
  ),
];
const SAUDI_ARABIA_EDITIONS = [
  globalMapEdition(
    "saudi-arabia",
    "2007-06-21",
    "ISCGM / General Commission for Survey",
    "Global Map of The Kingdom of Saudi Arabia © ISCGM/General Commission for Survey (GCS). Attribution required for non-commercial use.",
    "2,940 roads at 1:1 million across Saudi Arabia and 1,197 named settlement points.",
  ),
];
const SRI_LANKA_EDITIONS = [
  globalMapEdition(
    "sri-lanka",
    "2000-11-28",
    "ISCGM / Survey Department, Sri Lanka",
    "Global Map of Sri Lanka ©ISCGM/ Survey Department, Sri Lanka. Attribution required for non-commercial use.",
    "1,295 primary roads at 1:1 million across Sri Lanka and 14 named settlement points.",
  ),
];
const MYANMAR_EDITIONS = [
  globalMapEdition(
    "myanmar",
    "2003-07-12",
    "ISCGM / Survey Department, Myanmar",
    "Global Map of Myanmar ©ISCGM/ Survey Department, Myanmar. Attribution required for non-commercial use.",
    "2,211 roads at 1:1 million across Myanmar and 269 named settlements from two point layers.",
  ),
];
const NEPAL_EDITIONS = [
  globalMapEdition(
    "nepal",
    "2000-11-28",
    "ISCGM / Survey Department, Nepal",
    "Global Map of Nepal ©ISCGM/ Survey Department, Nepal. Attribution required for non-commercial use.",
    "381 roads at 1:1 million across Nepal and 1,198 named settlement points.",
  ),
];
const SERBIA_EDITIONS = [
  globalMapEdition(
    "serbia",
    "2013-05-07",
    "ISCGM / Republic Geodetic Authority, Serbia",
    "Global Map of Serbia ©ISCGM/ Republic Geodetic Authority, Serbia. Attribution required for non-commercial use.",
    "1,683 classified roads at 1:1 million across Serbia and 1,105 named settlement points.",
    "Global Map Serbia 2.0",
  ),
];
const URUGUAY_EDITIONS = [
  globalMapEdition(
    "uruguay",
    "2007-12-03",
    "ISCGM / Servicio Geográfico Militar, Uruguay",
    "Global Map of Uruguay © ISCGM / Servicio Geográfico Militar, Uruguay. Attribution required for non-commercial use.",
    "3,300 roads at 1:1 million across Uruguay (from 1:500,000 digital maps) and 241 named settlement points.",
  ),
];
const CUBA_EDITIONS = [
  globalMapEdition(
    "cuba",
    "2007-06-18",
    "ISCGM / ONHG Cuba",
    "Global Map of Cuba ©ISCGM / ONHG. Attribution required for non-commercial use.",
    "2,003 classified roads at 1:1 million across Cuba (from GEOCUBA 1:250,000 maps) and 345 named settlement points.",
  ),
];
const ETHIOPIA_EDITIONS = [
  globalMapEdition(
    "ethiopia",
    "2008-05-15",
    "ISCGM / Ethiopian Mapping Agency",
    "Global Map of Ethiopia © ISCGM/EMA. Attribution required for non-commercial use.",
    "2,272 roads at 1:1 million across Ethiopia and 1,659 named settlements from two point layers.",
  ),
];
const GHANA_EDITIONS = [
  globalMapEdition(
    "ghana",
    "2007-03-14",
    "ISCGM / Survey Department of Ghana",
    "Global Map of Ghana © ISCGM/Survey Department of Ghana. Attribution required for non-commercial use.",
    "2,013 classified primary and secondary roads at 1:1 million across Ghana and 938 named settlement points.",
  ),
];
const TUNISIA_EDITIONS = [
  globalMapEdition(
    "tunisia",
    "2008-11-20",
    "ISCGM / Office de la Topographie et de la Cartographie",
    "Global Map of Tunisia © ISCGM/Office de la Topographie et de la Cartographie, Tunisia. Attribution required for non-commercial use.",
    "4,767 roads at 1:1 million across Tunisia and 704 named settlements from two point layers.",
  ),
];
const SUDAN_EDITIONS = [
  globalMapEdition(
    "sudan",
    "2007-08-27",
    "ISCGM / Sudan National Survey Corporation",
    "Global Map of Sudan © ISCGM/Sudan National Survey Corporation. Attribution required for non-commercial use.",
    "6,127 roads at 1:1 million across pre-2011 Sudan and 418 named settlement points.",
  ),
];
export function editionsOf(region: AtlasRegion = "us"): readonly EditionSpec[] {
  return {
    us: EDITIONS,
    world: WORLD_EDITIONS,
    europe: EUROPE_EDITIONS,
    mexico: MEXICO_EDITIONS,
    "mexico-national": MEXICO_NATIONAL_EDITIONS,
    canada: CANADA_EDITIONS,
    france: FRANCE_EDITIONS,
    germany: GERMANY_EDITIONS,
    brazil: BRAZIL_EDITIONS,
    argentina: ARGENTINA_EDITIONS,
    chile: CHILE_EDITIONS,
    colombia: COLOMBIA_EDITIONS,
    india: INDIA_EDITIONS,
    indonesia: INDONESIA_EDITIONS,
    "south-africa": SOUTH_AFRICA_EDITIONS,
    malaysia: MALAYSIA_EDITIONS,
    philippines: PHILIPPINES_EDITIONS,
    algeria: ALGERIA_EDITIONS,
    thailand: THAILAND_EDITIONS,
    vietnam: VIETNAM_EDITIONS,
    pakistan: PAKISTAN_EDITIONS,
    bangladesh: BANGLADESH_EDITIONS,
    "saudi-arabia": SAUDI_ARABIA_EDITIONS,
    "sri-lanka": SRI_LANKA_EDITIONS,
    myanmar: MYANMAR_EDITIONS,
    nepal: NEPAL_EDITIONS,
    serbia: SERBIA_EDITIONS,
    uruguay: URUGUAY_EDITIONS,
    cuba: CUBA_EDITIONS,
    ethiopia: ETHIOPIA_EDITIONS,
    ghana: GHANA_EDITIONS,
    tunisia: TUNISIA_EDITIONS,
    sudan: SUDAN_EDITIONS,
    georgia: GEORGIA_EDITIONS,
    azerbaijan: AZERBAIJAN_EDITIONS,
    latvia: LATVIA_EDITIONS,
    japan: JAPAN_EDITIONS,
    australia: AUSTRALIA_EDITIONS,
    "new-zealand": NEW_ZEALAND_EDITIONS,
    "new-caledonia": NEW_CALEDONIA_EDITIONS,
    africa: AFRICA_EDITIONS,
    kenya: KENYA_EDITIONS,
    norway: NORWAY_EDITIONS,
    svalbard: SVALBARD_EDITIONS,
    "north-macedonia": NORTH_MACEDONIA_EDITIONS,
    kyrgyzstan: KYRGYZSTAN_EDITIONS,
    kazakhstan: KAZAKHSTAN_EDITIONS,
    bulgaria: BULGARIA_EDITIONS,
    romania: ROMANIA_EDITIONS,
    moldova: MOLDOVA_EDITIONS,
    netherlands: NETHERLANDS_EDITIONS,
    "roman-empire": ROMAN_EMPIRE_EDITIONS,
  }[region];
}

/** Every edition, defaults and alternates, ascending by year. */
export const ALL_EDITIONS: readonly EditionSpec[] = Object.freeze(
  [
    ...EDITIONS,
    ...ALTERNATE_EDITIONS,
    ...EUROPE_EDITIONS,
    ...MEXICO_EDITIONS,
    ...MEXICO_NATIONAL_EDITIONS,
    ...CANADA_EDITIONS,
    ...FRANCE_EDITIONS,
    ...GERMANY_EDITIONS,
    ...BRAZIL_EDITIONS,
    ...ARGENTINA_EDITIONS,
    ...CHILE_EDITIONS,
    ...COLOMBIA_EDITIONS,
    ...INDIA_EDITIONS,
    ...INDONESIA_EDITIONS,
    ...SOUTH_AFRICA_EDITIONS,
    ...MALAYSIA_EDITIONS,
    ...PHILIPPINES_EDITIONS,
    ...ALGERIA_EDITIONS,
    ...THAILAND_EDITIONS,
    ...VIETNAM_EDITIONS,
    ...PAKISTAN_EDITIONS,
    ...BANGLADESH_EDITIONS,
    ...SAUDI_ARABIA_EDITIONS,
    ...SRI_LANKA_EDITIONS,
    ...MYANMAR_EDITIONS,
    ...NEPAL_EDITIONS,
    ...SERBIA_EDITIONS,
    ...URUGUAY_EDITIONS,
    ...CUBA_EDITIONS,
    ...ETHIOPIA_EDITIONS,
    ...GHANA_EDITIONS,
    ...TUNISIA_EDITIONS,
    ...SUDAN_EDITIONS,
    ...GEORGIA_EDITIONS,
    ...AZERBAIJAN_EDITIONS,
    ...LATVIA_EDITIONS,
    ...JAPAN_EDITIONS,
    ...AUSTRALIA_EDITIONS,
    ...NEW_ZEALAND_EDITIONS,
    ...NEW_CALEDONIA_EDITIONS,
    ...AFRICA_EDITIONS,
    ...KENYA_EDITIONS,
    ...NORWAY_EDITIONS,
    ...SVALBARD_EDITIONS,
    ...NORTH_MACEDONIA_EDITIONS,
    ...KYRGYZSTAN_EDITIONS,
    ...KAZAKHSTAN_EDITIONS,
    ...BULGARIA_EDITIONS,
    ...ROMANIA_EDITIONS,
    ...MOLDOVA_EDITIONS,
    ...NETHERLANDS_EDITIONS,
    ...ROMAN_EMPIRE_EDITIONS,
    ...WORLD_EDITIONS,
  ].sort((a, b) => a.year - b.year),
);

/** Every map of a year, the default first; empty for a year with no edition. */
export function yearMaps(year: number, region: AtlasRegion = "us"): EditionSpec[] {
  const main = editionsOf(region).find((e) => e.year === year);
  return main
    ? [main, ...ALTERNATE_EDITIONS.filter((e) => e.year === year && (e.region ?? "us") === region)]
    : [];
}

/** The years Atlas does not have, ascending; Help carries each reason verbatim. */
export const MISSING_EDITIONS: readonly MissingEdition[] = Object.freeze(
  [
    {
      year: 2005,
      label: "2005 First Edition",
      reason:
        "Atlas carries the 2005 Second Edition; the 2005 First Edition is not built as a separate disc.",
    },
  ].map((m) => Object.freeze(m)),
);

/** The edition with this id, or null. */
export function editionById(id: string): EditionSpec | null {
  return ALL_EDITIONS.find((e) => e.id === id) ?? null;
}

/** A Layers road row: the base maps, then the editions newest first. */
export interface RoadRow {
  readonly id: string;
  readonly label: string;
  readonly sub: string;
  readonly builtin?: true;
}

/** A road row's source in a word or two: "TIGER/Line", "NHPN". */
export function rowSource(e: EditionSpec): string {
  if (e.id === "atlas-1996") return "Automap";
  if (e.kind === "streets-trips") return "Streets & Trips";
  if (e.region) return e.source;
  return e.kind === "nhpn"
    ? "NHPN"
    : e.kind === "dime"
      ? "GBF/DIME"
      : e.kind === "expedia"
        ? "Expedia"
        : "TIGER/Line";
}

/** The Layers panel's road rows (data-source.ts's LAYER_SOURCES takes them). */
export const ROAD_ROWS: readonly RoadRow[] = Object.freeze([
  ...BASE_MAPS,
  ...[...ALL_EDITIONS]
    .reverse()
    .map(
      (e): RoadRow => Object.freeze({ id: e.id, label: e.mapLabel ?? e.label, sub: rowSource(e) }),
    ),
]);

/**
 * What the Setup wizard's description box says about an edition's disc:
 * the year, the source, what it draws and what it can do, from the
 * edition's own facts.
 */
export function editionDescription(e: EditionSpec): string {
  if (e.id === "atlas-1996")
    return `${e.source}. Local disc only. ${e.released ?? "Map file date unknown"}. Survey date unknown. Streets and addresses in ${e.coverage}. No directions.`;
  if (e.region)
    return [e.label, e.source, e.publisher, e.sheetEditions, e.note, e.noDirections]
      .filter(Boolean)
      .join(". ");
  const source =
    e.kind === "streets-trips"
      ? e.source + " (GDT and NAVTEQ)"
      : e.kind === "nhpn"
        ? "National Highway Planning Network"
        : e.kind === "dime"
          ? "GBF/DIME"
          : e.kind === "expedia"
            ? e.id !== EXPEDIA_1997.id
              ? e.source
              : "Microsoft Expedia Streets 98 (data June 1997; digitised by Microsoft's supplier, not Census)"
            : e.kind === "tiger-ghp"
              ? "TIGER/Line, as a 1996 geocoder kept it"
              : e.kind === "tiger-shp"
                ? "TIGER/Line Shapefiles"
                : "TIGER/Line";
  const what =
    e.detail === "major"
      ? "highways only"
      : e.kind === "expedia" || e.kind === "streets-trips"
        ? "every street in the US, with the names the map labels"
        : e.coverage === "Every county"
          ? `every street, address and highway in the US, as the Census Bureau mapped them in ${String(e.year)}`
          : `streets of ${e.coverage.charAt(0).toLowerCase()}${e.coverage.slice(1)}`;
  const can = [e.routable ? "Directions" : null, e.addresses ? "address search" : null].filter(
    (s) => s !== null,
  );
  const tail = can.length ? ` ${can.join(" and ").replace(/^./, (c) => c.toUpperCase())}.` : "";
  return `${String(e.year)} · ${source}: ${what}.${tail}${e.routable ? "" : " No directions."}`;
}
