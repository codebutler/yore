// The Layers panel's Map row: `Map: [1999 TIGER/Line ▾] [◀] [▶]`. Which maps
// the drop-down lists, what its value means, and where ◀/▶ step. Pure and
// headless (the catalog and the disc statuses come in); panels/layers.ts
// shows it.

import type { SelectEntry, SelectOption } from "../../sdk/gui/toolkit.ts";
import {
  editionsOf,
  REGIONS,
  type AtlasRegion,
  rowSource as editionSource,
  yearMaps,
  type EditionSpec,
} from "./catalog.ts";
import type { DiscStatus } from "./layers.ts";
import {
  YEAR_MAX,
  clampYear,
  firstMapYear,
  lastMapYear,
  editionInEffect,
  type MapChoice,
} from "./map-choice.ts";

/** The years before the first road map the drop-down offers, for the
 *  History disc: each decade from 1790. */
export const HISTORY_YEARS: readonly number[] = Object.freeze(
  Array.from({ length: (1970 - 1790) / 10 + 1 }, (_, i) => 1790 + i * 10),
);

/** The drop-down's value for a choice: "base", "detailed", "y:<year>", or
 *  "y:<year>:<edition>" for one of a year's alternate maps. */
export function mapValue(c: MapChoice): string {
  if (c.map !== "year") return c.map === "base" ? "base" : "detailed";
  const alt =
    c.edition !== undefined &&
    yearMaps(c.year, c.region)
      .slice(1)
      .some((e) => e.id === c.edition);
  return alt ? `y:${String(c.year)}:${c.edition ?? ""}` : `y:${String(c.year)}`;
}

/** The choice a drop-down value stands for (`year` kept for Built-in and
 *  Detailed, so going back to a year returns to the same one). */
export function choiceOfValue(value: string, year: number, region?: AtlasRegion): MapChoice {
  if (value === "base" || value === "detailed") return { map: value, year };
  const [ys, edition] = value.slice(2).split(":");
  const y = Number(ys);
  const c: MapChoice = {
    map: "year",
    year: Number.isFinite(y) ? clampYear(y, region) : year,
    ...(region ? { region } : {}),
  };
  return edition &&
    yearMaps(c.year, c.region)
      .slice(1)
      .some((e) => e.id === edition)
    ? { ...c, edition }
    : c;
}

/** A year's row label: the edition's year and source ("1999 TIGER/Line"),
 *  or, for a year with no edition of its own, the one that stands in
 *  ("1993 · 1992 TIGER/Line"), or the bare year before the first. */
export function yearLabel(year: number, region?: AtlasRegion): string {
  const editions = editionsOf(region);
  const exact = editions.find((e) => e.year === year);
  if (exact) return `${String(year)} ${editionSource(exact)}`;
  const before = [...editions].reverse().find((e) => e.year < year);
  return before
    ? `${String(year)} · ${String(before.year)} ${editionSource(before)}`
    : String(year);
}

const ready = (st: DiscStatus | null): boolean => st?.state === "current";

/** A year row's mark: a download for a disc to install, a reload for one to
 *  update; none when it is here (or nothing can be done). */
function rowIcon(st: DiscStatus | null): string | undefined {
  if (st?.state === "missing" && st.published === true) return "download";
  if (st?.state === "stale") return "reload";
  return undefined;
}

/**
 * The drop-down's rows: Built-in highways and Detailed, every edition
 * oldest first (dim when its disc is not here), then the History years. The
 * shown choice gets a row of its own when it is none of those (a year with
 * no edition: 1993, 1865).
 */
export function mapEntries(
  shown: MapChoice,
  status: (id: string) => DiscStatus | null,
): SelectEntry[] {
  const regional = editionsOf(shown.region);
  const detailed = status("atlas-data");
  const year = (y: number, e?: EditionSpec): SelectOption => {
    const st = e ? status(e.id) : null;
    const icon = e ? rowIcon(st) : undefined;
    return {
      value: `y:${String(y)}`,
      label: e?.mapLabel ?? yearLabel(y, shown.region),
      ...(e && !ready(st) ? { muted: true } : {}),
      ...(icon ? { trailingIcon: icon } : {}),
    };
  };
  // A year with more than one map lists each by its own label, the default first.
  const editions = regional.flatMap((e) => {
    const maps = yearMaps(e.year, shown.region);
    if (maps.length < 2) return [year(e.year, e)];
    return maps.map((m, i) => ({
      ...year(m.year, m),
      value: i === 0 ? `y:${String(m.year)}` : `y:${String(m.year)}:${m.id}`,
      label: m.mapLabel ?? yearLabel(m.year, shown.region),
    }));
  });
  const japan = shown.region === "world" && ready(status("atlas-japan-history"));
  const historyYears = japan
    ? [1920, 1950, 1955, 1960, 1965, 1970, 1975, 1980, 1995, 2000]
    : shown.region
      ? []
      : HISTORY_YEARS;
  const history = historyYears.map((y) => year(y));
  if (shown.map === "year" && !regional.some((e) => e.year === shown.year)) {
    const extra = year(shown.year);
    const list = shown.year < (regional[0]?.year ?? YEAR_MAX) ? history : editions;
    if (
      !history.some((r) => r.value === extra.value) &&
      !editions.some((r) => r.value === extra.value)
    ) {
      const at = list.findIndex((r) => Number(r.value.slice(2)) > shown.year);
      list.splice(at < 0 ? list.length : at, 0, extra);
    }
  }
  if (shown.region)
    return [
      { header: `${REGIONS[shown.region].label} road maps by year` },
      ...editions,
      ...(japan ? [{ header: "Japan history" }] : []),
      ...history,
    ];
  const detailedIcon = rowIcon(detailed);
  return [
    { value: "base", label: "Built-in highways" },
    {
      value: "detailed",
      label: "Detailed",
      ...(ready(detailed) ? {} : { muted: true }),
      ...(detailedIcon ? { trailingIcon: detailedIcon } : {}),
    },
    { header: "Road maps by year" },
    ...editions,
    { header: "History (no road map)" },
    ...history,
  ];
}

/** Where ◀ (-1) or ▶ (+1) goes: one year back or on, on a year's map (from
 *  Built-in or Detailed, the year they keep); null at either end. */
export function stepYear(c: MapChoice, dir: -1 | 1): MapChoice | null {
  const year = c.year + dir;
  if (year < firstMapYear(c.region) || year > lastMapYear(c.region)) return null;
  return { map: "year", year, ...(c.region ? { region: c.region } : {}) };
}

/**
 * What picking a choice in the drop-down installs first: "Install" when the
 * edition it means is not here and can be installed, "Update" when it is out
 * of date, else null (the map shows the choice at once). Stepping with ◀/▶
 * never installs.
 */
export function pickAction(
  c: MapChoice,
  status: (id: string) => DiscStatus | null,
  published: (id: string) => boolean,
): { action: "Install" | "Update"; id: string } | null {
  const id = editionInEffect(c, published);
  if (id === null || id === "base") return null;
  const st = status(id);
  if (!st) return null;
  if (st.state === "missing" && st.published === true && st.bytes > 0)
    return { action: "Install", id };
  if (st.state === "stale") return { action: "Update", id };
  return null;
}
