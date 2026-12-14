import { expect, test } from "bun:test";
import type { SelectEntry, SelectOption } from "../../sdk/gui/toolkit.ts";
import { EDITIONS } from "./catalog.ts";
import type { DiscStatus } from "./layers.ts";
import {
  HISTORY_YEARS,
  choiceOfValue,
  mapEntries,
  mapValue,
  pickAction,
  stepYear,
  yearLabel,
} from "./map-picker.ts";

const options = (e: readonly SelectEntry[]): SelectOption[] =>
  e.filter((x): x is SelectOption => "value" in x);

const status =
  (map: Record<string, DiscStatus>) =>
  (id: string): DiscStatus | null =>
    map[id] ?? { state: "missing", bytes: 1, published: true };

test("values round-trip, Built-in and Detailed keep the year", () => {
  expect(mapValue({ map: "base", year: 1999 })).toBe("base");
  expect(mapValue({ map: "detailed", year: 1999 })).toBe("detailed");
  expect(mapValue({ map: "year", year: 1999 })).toBe("y:1999");
  expect(choiceOfValue("y:1865", 2000)).toEqual({ map: "year", year: 1865 });
  expect(choiceOfValue("base", 2000)).toEqual({ map: "base", year: 2000 });
  expect(choiceOfValue("detailed", 1992)).toEqual({ map: "detailed", year: 1992 });
});

test("row labels: an edition's year and source, else what stands in", () => {
  expect(yearLabel(1999)).toBe("1999 TIGER/Line");
  expect(yearLabel(1995)).toBe("1995 NHPN");
  expect(yearLabel(1980)).toBe("1980 GBF/DIME");
  expect(yearLabel(1993)).toBe("1993 · 1992 TIGER/Line");
  expect(yearLabel(1865)).toBe("1865");
});

test("the drop-down lists every map: Built-in, Detailed, each edition, the History years", () => {
  const rows = options(mapEntries({ map: "year", year: 1999 }, status({})));
  expect(rows.slice(0, 2).map((r) => r.value)).toEqual(["base", "detailed"]);
  for (const e of EDITIONS) expect(rows.some((r) => r.value === `y:${String(e.year)}`)).toBe(true);
  for (const y of HISTORY_YEARS) expect(rows.some((r) => r.value === `y:${String(y)}`)).toBe(true);
  const headers = mapEntries({ map: "year", year: 1999 }, status({})).filter((e) => "header" in e);
  expect(headers).toHaveLength(2);
});

test("a disc not here is dim, with what picking it does", () => {
  const rows = options(
    mapEntries(
      { map: "year", year: 1999 },
      status({
        "atlas-1992": { state: "current", bytes: 1, published: true },
        "atlas-2000": { state: "stale", bytes: 1, published: true },
        "atlas-2002": { state: "missing", bytes: 0, published: false },
      }),
    ),
  );
  const row = (y: number) => rows.find((r) => r.value === `y:${String(y)}`);
  expect(row(1992)).toEqual({ value: "y:1992", label: "1992 TIGER/Line" });
  expect(row(1999)).toMatchObject({ muted: true, trailingIcon: "download" });
  expect(row(2000)).toMatchObject({ muted: true, trailingIcon: "reload" });
  expect(row(2002)).toMatchObject({ muted: true });
  expect(row(2002)).not.toHaveProperty("trailingIcon");
});

test("a year with no row of its own gets one, in order", () => {
  const rows = options(mapEntries({ map: "year", year: 1993 }, status({})));
  const at = rows.findIndex((r) => r.value === "y:1993");
  expect(rows[at - 1]?.value).toBe("y:1992");
  expect(rows[at + 1]?.value).toBe("y:1994");
  const hist = options(mapEntries({ map: "year", year: 1865 }, status({})));
  const h = hist.findIndex((r) => r.value === "y:1865");
  expect(hist[h - 1]?.value).toBe("y:1860");
  expect(hist[h + 1]?.value).toBe("y:1870");
  // Exactly one row per value.
  const values = options(mapEntries({ map: "year", year: 1870 }, status({}))).map((r) => r.value);
  expect(new Set(values).size).toBe(values.length);
});

test("◀ and ▶ step one year, onto a year's map, and stop at the ends", () => {
  expect(stepYear({ map: "year", year: 1999 }, -1)).toEqual({ map: "year", year: 1998 });
  expect(stepYear({ map: "year", year: 1999 }, 1)).toEqual({ map: "year", year: 2000 });
  expect(stepYear({ map: "base", year: 2000 }, -1)).toEqual({ map: "year", year: 1999 });
  expect(stepYear({ map: "year", year: 1790 }, -1)).toBeNull();
  expect(stepYear({ map: "year", year: 2025 }, 1)).toEqual({ map: "year", year: 2026 });
  expect(stepYear({ map: "year", year: 2026 }, 1)).toBeNull();
});

test("picking installs a missing edition, updates a stale one, else just shows it", () => {
  const published = () => true;
  const s = status({
    "atlas-1992": { state: "current", bytes: 1, published: true },
    "atlas-2000": { state: "stale", bytes: 1, published: true },
    "atlas-data": { state: "missing", bytes: 5, published: true },
  });
  expect(pickAction({ map: "year", year: 1992 }, s, published)).toBeNull();
  expect(pickAction({ map: "year", year: 1993 }, s, published)).toBeNull();
  expect(pickAction({ map: "year", year: 1999 }, s, published)).toEqual({
    action: "Install",
    id: "atlas-1999",
  });
  expect(pickAction({ map: "year", year: 2000 }, s, published)).toEqual({
    action: "Update",
    id: "atlas-2000",
  });
  expect(pickAction({ map: "detailed", year: 1999 }, s, published)).toEqual({
    action: "Install",
    id: "atlas-data",
  });
  expect(pickAction({ map: "base", year: 1999 }, s, published)).toBeNull();
  // Before the first edition there is nothing to install.
  expect(pickAction({ map: "year", year: 1865 }, s, published)).toBeNull();
});
