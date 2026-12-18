// apps/atlas/map-choice.ts
// The map the user chose: the built-in highways, Detailed, or a year. A year
// is not an edition: the edition in effect is the latest catalog edition at
// or before it, and the map shows the latest one that is installed, current
// and published — older than the edition in effect when that one is not
// here, never newer, and no roads ("none") when there is none. Pure and
// headless (only the catalog comes in), so it runs under `bun test`.

import {
  EDITIONS,
  NO_ROADS,
  editionsOf,
  isRegionalMap,
  type AtlasRegion,
  editionById,
  yearMaps,
} from "./catalog.ts";

/** Which kind of map: the built-in highways, Detailed, or a year's edition. */
export type MapKind = "base" | "detailed" | "year";

/** The map choice as stored (the `yore.atlas.map` pref and a trip's
 *  `map`/`year` keys). `year` is kept for every kind, so switching back to
 *  a year returns to the one the user had. */
export interface MapChoice {
  readonly map: MapKind;
  readonly region?: AtlasRegion;
  readonly year: number;
  /** One of the year's other maps (catalog.ts `ALTERNATE_EDITIONS`), by
   *  edition id; absent for the year's default map. */
  readonly edition?: string;
}

/** The alternate a year choice names, when it is one of that year's maps and not its default. */
function alternateOf(c: MapChoice): string | null {
  if (c.map !== "year" || c.edition === undefined) return null;
  const maps = yearMaps(c.year, c.region);
  return maps.slice(1).some((e) => e.id === c.edition) ? c.edition : null;
}

/** The years the timeline reaches. */
export const YEAR_MIN = 1790;
export const YEAR_MAX = 2026;

const DETAILED = "atlas-data";

/** Whether a catalog edition may take effect: an unpublished one never does
 *  (layers.ts `discPublished`, disc-status.ts's holder). Required everywhere,
 *  so no caller can forget it. */
export type PublishedLookup = (id: string) => boolean;

/** The latest catalog edition's year (the default year). */
function latestYear(): number {
  const last = EDITIONS[EDITIONS.length - 1];
  return last ? last.year : YEAR_MAX;
}

/** A new desktop's choice: the built-in highways, the cursor on the latest
 *  edition's year. */
export function defaultChoice(): MapChoice {
  return { map: "base", year: latestYear() };
}

/**
 * The latest catalog edition with `year ≤ year` that passes `ok`, or null.
 * A year's alternates stand in for its default (in `yearMaps` order) before
 * an earlier year does: a user with only NHPN 1997 installed keeps 1997.
 */
function latestAtOrBefore(
  year: number,
  ok: (id: string) => boolean,
  region?: AtlasRegion,
): string | null {
  const editions = editionsOf(region);
  for (let i = editions.length - 1; i >= 0; i--) {
    const e = editions[i];
    if (!e || e.year > year) continue;
    for (const m of yearMaps(e.year, region)) if (ok(m.id)) return m.id;
  }
  return null;
}

/**
 * The edition a choice means, installed or not: "base", "atlas-data", or for
 * a year the latest published catalog edition at or before it — null when
 * there is none (a year before the first edition).
 */
export function editionInEffect(c: MapChoice, published: PublishedLookup): string | null {
  if (c.map === "base") return "base";
  if (c.map === "detailed") return DETAILED;
  const alt = alternateOf(c);
  if (alt !== null && published(alt)) return alt;
  return latestAtOrBefore(c.year, published, c.region);
}

/**
 * The edition the map shows for a choice. `current` says whether an
 * edition's disc is installed at the catalog's current version (a stale disc
 * would open Setup on mount, so it is skipped). A year shows the latest
 * current, published edition at or before it, else NO_ROADS — never the
 * built-in highways and never a newer edition. Detailed shows "atlas-data"
 * when current, else the built-in highways (Detailed is not a year).
 */
export function shownEdition(
  c: MapChoice,
  current: (id: string) => boolean,
  published: PublishedLookup,
): string {
  if (c.map === "base") return "base";
  if (c.map === "detailed") return current(DETAILED) ? DETAILED : "base";
  const alt = alternateOf(c);
  if (alt !== null && published(alt)) return current(alt) ? alt : NO_ROADS;
  return latestAtOrBefore(c.year, (id) => published(id) && current(id), c.region) ?? NO_ROADS;
}

/**
 * The choice an edition id stands for (a trip from an older Atlas, the legacy
 * `yore.atlas.edition` pref): "base" and "atlas-data" keep `fallbackYear`; a
 * catalog edition is its year; anything else is the built-in highways.
 */
export function choiceFromEdition(id: string, fallbackYear: number): MapChoice {
  const year = clampYear(fallbackYear);
  if (id === DETAILED) return { map: "detailed", year };
  const e = editionById(id);
  if (e) {
    if (e.region) return { map: "year", year: e.year, region: e.region };
    const alt = yearMaps(e.year).indexOf(e) > 0;
    return alt ? { map: "year", year: e.year, edition: e.id } : { map: "year", year: e.year };
  }
  return { map: "base", year };
}

export function firstMapYear(region?: AtlasRegion): number {
  return Math.min(YEAR_MIN, editionsOf(region)[0]?.year ?? YEAR_MIN);
}
export function lastMapYear(region?: AtlasRegion): number {
  return Math.max(YEAR_MAX, editionsOf(region).at(-1)?.year ?? YEAR_MAX);
}
export function clampYear(y: number, region?: AtlasRegion): number {
  return Math.min(lastMapYear(region), Math.max(firstMapYear(region), Math.round(y)));
}

const isRecord = (v: unknown): v is { readonly [key: string]: unknown } =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** A stored choice from untrusted JSON: an integer year (clamped to
 *  [YEAR_MIN, YEAR_MAX]) and a known map kind, else null. */
export function parseChoice(v: unknown): MapChoice | null {
  if (!isRecord(v)) return null;
  const { map, year, edition } = v;
  if (map !== "base" && map !== "detailed" && map !== "year") return null;
  if (typeof year !== "number" || !Number.isInteger(year)) return null;
  const c: MapChoice = {
    map,
    year: clampYear(year, map === "year" && isRegionalMap(v.region) ? v.region : undefined),
    ...(map === "year" && isRegionalMap(v.region) ? { region: v.region } : {}),
  };
  // An edition that is not one of the year's alternates is dropped.
  if (typeof edition === "string" && alternateOf({ ...c, edition }) !== null)
    return { ...c, edition };
  return c;
}

/** The Undo label for a change of choice: "Year" when only the year moved
 *  (a constant label, so a run of steps reads the same), else "Map". */
export function choiceLabel(prev: MapChoice, next: MapChoice): string {
  return prev.map === next.map &&
    next.map === "year" &&
    prev.year !== next.year &&
    prev.edition === next.edition &&
    prev.region === next.region
    ? "Year"
    : "Map";
}

const editionLabel = (id: string): string => editionById(id)?.label ?? id;

/** The status bar's edition line for a choice and the edition shown. */
export function statusText(c: MapChoice, shown: string, published: PublishedLookup): string {
  if (c.map === "base") return "Edition: Built-in";
  if (c.map === "detailed")
    return shown === DETAILED ? "Edition: Detailed" : "Edition: Detailed (not installed)";
  const inEffect = editionInEffect(c, published);
  if (inEffect === null) return `Edition: no road map (${String(c.year)})`;
  if (shown === NO_ROADS) return `Edition: ${editionLabel(inEffect)} (not installed)`;
  if (shown === inEffect) return `Edition: ${editionLabel(shown)}`;
  // An older edition installed here stands in for the year's own.
  const year = editionById(shown)?.year;
  return year === undefined
    ? `Edition: ${editionLabel(shown)}`
    : `Edition: ${String(year)} (for ${String(c.year)})`;
}
