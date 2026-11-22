import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getPackage, listPackages } from "../../sdk/system/packages/internal/registry.ts";
import {
  BASE_MAPS,
  CT_PLANNING_REGIONS,
  DIME_1980,
  EDITIONS,
  editionById,
  MISSING_EDITIONS,
  NO_ROADS,
  ROAD_ROWS,
} from "./catalog.ts";
import {
  addressEditionYear,
  editionRoutes,
  ROAD_EDITIONS,
  STREET_FILE_EDITIONS,
  TIGER_EDITIONS,
  tigerEditionYear,
} from "./editions.ts";
import { manifest } from "./manifest.ts";
import { searchAddress } from "./address-search.ts";
import { TIGER_MPH } from "./tiger/classes.ts";

describe("the edition catalog", () => {
  test("the catalog and the package registry agree, both ways", () => {
    for (const e of EDITIONS) {
      expect(getPackage(e.id)).toMatchObject({
        channel: true,
        isoName: `${e.id}.iso`,
        title: `Atlas USA ${String(e.year)}`,
        volumeName: `Atlas Data ${String(e.year)}`,
      });
    }
    const ids = listPackages()
      .map((p) => p.pkgId)
      .filter((id) => /^atlas-\d{4}$/.test(id));
    expect(ids.sort()).toEqual(EDITIONS.map((e) => e.id).sort());
  });

  test("the manifest offers every edition, optional", () => {
    for (const e of EDITIONS)
      expect(manifest.packages).toContainEqual({ id: e.id, optional: true });
  });

  test("every edition's note but 1992's is in Help verbatim", () => {
    // 1992's Hawaii note is Help's datum paragraph, reworded.
    const help = readFileSync(join(import.meta.dir, "help.md"), "utf8");
    for (const e of EDITIONS) if (e.note && e.year !== 1992) expect(help).toContain(e.note);
    expect(editionById("atlas-1999")?.note).toContain("Western Nebraska");
  });

  test("every missing year's reason is in Help verbatim", () => {
    const help = readFileSync(join(import.meta.dir, "help.md"), "utf8");
    for (const m of MISSING_EDITIONS) {
      expect(help).toContain(m.reason);
      expect(help).toContain(`**${m.label}.** ${m.reason}`);
    }
  });

  test("ids are atlas-<year>, years ascend, one edition per year", () => {
    let last = -Infinity;
    for (const e of EDITIONS) {
      expect(e.id).toBe(`atlas-${String(e.year)}`);
      expect(e.label).toBe(`${String(e.year)} Edition`);
      expect(e.year).toBeGreaterThan(last);
      last = e.year;
    }
  });

  test("missing years ascend; one that has an edition names the other edition", () => {
    let last = -Infinity;
    const years = new Set(EDITIONS.map((e) => e.year));
    for (const m of MISSING_EDITIONS) {
      expect(m.year).toBeGreaterThan(last);
      // 2005: the Second Edition is in the catalog, the First Edition is not.
      if (years.has(m.year)) expect(m.label).toBe(`${String(m.year)} First Edition`);
      last = m.year;
    }
    expect(MISSING_EDITIONS.filter((m) => years.has(m.year)).map((m) => m.year)).toEqual([2005]);
  });

  test("the catalog is frozen", () => {
    expect(Object.isFrozen(EDITIONS)).toBe(true);
    expect(Object.isFrozen(EDITIONS[0])).toBe(true);
    expect(Object.isFrozen(MISSING_EDITIONS)).toBe(true);
    expect(Object.isFrozen(MISSING_EDITIONS[0])).toBe(true);
    expect(Object.isFrozen(ROAD_ROWS)).toBe(true);
  });

  test("the TIGER/Line rows", () => {
    for (const e of EDITIONS.filter((x) => x.kind !== "dime"))
      expect(e).toMatchObject({
        kind: e.year >= 2007 ? "tiger-shp" : "tiger-rt",
        publisher: "Census",
        routable: true,
        addresses: true,
        detail: "streets",
        coverage: "Every county",
        noDirections: null,
      });
    expect(editionById("atlas-1992")).toMatchObject({
      source: "TIGER/Line 1992",
      datum: "NAD27",
      note: "Hawaii is drawn as filed and may sit a little off.",
    });
    expect(editionById("atlas-2000")).toMatchObject({
      source: "TIGER/Line 2000",
      datum: "NAD83",
      note: null,
    });
    expect(editionById("atlas-2006")).toMatchObject({
      source: "TIGER/Line 2006 Second Edition",
      datum: "NAD83",
      note: null,
    });
    for (const id of ["atlas-1992", "atlas-2000", "atlas-2006"])
      expect(editionById(id)?.released).toBeNull();
    expect(editionById("atlas-1993")).toBeNull();
    expect(editionById("base")).toBeNull();
  });

  test("the phase 1 rows: released from each release's own documentation", () => {
    const rows: [number, string, string][] = [
      [1999, "TIGER/Line 1999", "Issued June 2000"],
      [2002, "TIGER/Line 2002", "Issued January 2003"],
      [2003, "TIGER/Line 2003", "Issued March 2004"],
      [2005, "TIGER/Line 2005 Second Edition", "Issued May 2006"],
    ];
    const notes: Partial<Record<number, string>> = {
      1999: "Western Nebraska (25 counties) is missing from every surviving copy of this release.",
    };
    for (const [year, source, released] of rows) {
      expect(editionById(`atlas-${String(year)}`)).toEqual({
        id: `atlas-${String(year)}`,
        year,
        label: `${String(year)} Edition`,
        kind: "tiger-rt",
        source,
        publisher: "Census",
        released,
        datum: "NAD83",
        routable: true,
        addresses: true,
        detail: "streets",
        coverage: "Every county",
        note: notes[year] ?? null,
        noDirections: null,
      });
      const dictionary = JSON.parse(
        readFileSync(
          join(import.meta.dir, `../../scripts/atlas/tiger/dictionaries/${String(year)}.json`),
          "utf8",
        ),
      ) as { source: { released: string } };
      expect(released).toBe(dictionary.source.released);
    }
  });

  test("the phase 1 registry rows wait for publishing (no seed disc)", () => {
    for (const year of [1999, 2002, 2003, 2005])
      expect(getPackage(`atlas-${String(year)}`)).toEqual({
        pkgId: `atlas-${String(year)}`,
        title: `Atlas USA ${String(year)}`,
        isoName: `atlas-${String(year)}.iso`,
        channel: true,
        url: `https://pc-previews.eric-c6b.workers.dev/packages/atlas-${String(year)}/1.iso`,
        bytes: 0,
        sha256: "0".repeat(64),
        version: 1,
        volumeName: `Atlas Data ${String(year)}`,
      });
  });

  test("26 TIGER editions, ascending: every shapefile year 2007–2025", () => {
    expect(editionById("atlas-2010")?.kind).toBe("tiger-shp");
    const years = EDITIONS.filter((e) => e.kind !== "dime").map((e) => e.year);
    expect(years).toHaveLength(26);
    expect(years).toEqual([...years].sort((a, b) => a - b));
    expect(new Set(years).size).toBe(26);
    const shp = Array.from({ length: 19 }, (_, i) => 2007 + i);
    expect(EDITIONS.filter((e) => e.kind === "tiger-shp").map((e) => e.year)).toEqual(shp);
    for (const year of shp) {
      expect(editionById(`atlas-${String(year)}`)).toEqual({
        id: `atlas-${String(year)}`,
        year,
        label: `${String(year)} Edition`,
        kind: "tiger-shp",
        source: `TIGER/Line Shapefiles ${String(year)}`,
        publisher: "Census",
        released: null,
        datum: "NAD83",
        routable: true,
        addresses: true,
        detail: "streets",
        coverage: "Every county",
        note: year >= 2022 ? CT_PLANNING_REGIONS : null,
        noDirections: null,
      });
      expect(getPackage(`atlas-${String(year)}`)).toEqual({
        pkgId: `atlas-${String(year)}`,
        title: `Atlas USA ${String(year)}`,
        isoName: `atlas-${String(year)}.iso`,
        channel: true,
        url: `https://pc-previews.eric-c6b.workers.dev/packages/atlas-${String(year)}/1.iso`,
        bytes: 0,
        sha256: "0".repeat(64),
        version: 1,
        volumeName: `Atlas Data ${String(year)}`,
      });
    }
  });

  test("Help carries the shapefile note and the MTFCC speeds", () => {
    const help = readFileSync(join(import.meta.dir, "help.md"), "utf8");
    expect(help).toContain(
      "From 2007 the Census Bureau published TIGER/Line as shapefiles; these editions class roads by MTFCC and carry no ferry routes.",
    );
    for (const row of [
      `| S1100 primary road (limited-access highways) | ${String(TIGER_MPH.A1)} mph |`,
      `| S1200 secondary road | ${String(TIGER_MPH.A2)} mph on an interstate or US route, else ${String(TIGER_MPH.A3)} mph |`,
      `| S1400 local street | ${String(TIGER_MPH.A4)} mph |`,
      `| S1630 ramp | ${String(TIGER_MPH.ramp)} mph |`,
      `| S1640 service drive | ${String(TIGER_MPH.A6)} mph |`,
    ])
      expect(help).toContain(row);
  });

  test("the base maps and the road-less map", () => {
    expect(NO_ROADS).toBe("none");
    expect(BASE_MAPS).toEqual([
      { id: "base", label: "Built-in highways", sub: "Natural Earth", builtin: true },
      { id: "atlas-data", label: "Detailed", sub: "Natural Earth" },
    ]);
  });

  test("the 1980 city maps: DIME, streets and addresses, never routed", () => {
    expect(EDITIONS[0]).toBe(DIME_1980);
    expect(DIME_1980).toMatchObject({
      id: "atlas-1980",
      year: 1980,
      label: "1980 Edition",
      kind: "dime",
      source: "GBF/DIME 1980",
      datum: "NAD27",
      routable: false,
      addresses: true,
      detail: "streets",
    });
    // Every edition that never routes says why; every one that routes says nothing.
    for (const e of EDITIONS) expect(e.noDirections === null).toBe(e.routable);
    expect(getPackage("atlas-1980")).toEqual({
      pkgId: "atlas-1980",
      title: "Atlas USA 1980",
      isoName: "atlas-1980.iso",
      channel: true,
      url: "https://pc-previews.eric-c6b.workers.dev/packages/atlas-1980/1.iso",
      bytes: 0,
      sha256: "0".repeat(64),
      version: 1,
      volumeName: "Atlas Data 1980",
    });
    expect(ROAD_ROWS.at(-1)).toEqual({ id: "atlas-1980", label: "1980 Edition", sub: "GBF/DIME" });
    expect(STREET_FILE_EDITIONS).toEqual(["atlas-1980", ...TIGER_EDITIONS]);
    expect(addressEditionYear("atlas-1980")).toBe(1980);
    expect(editionRoutes("atlas-1980")).toBe(false);
    expect(editionRoutes("atlas-1992")).toBe(true);
    expect(editionRoutes("base")).toBe(true);
    expect(tigerEditionYear("atlas-1980")).toBeNull();
  });

  test("the derived lists name the 26 TIGER editions and the 1980 city maps", () => {
    const years = [
      1992,
      1999,
      2000,
      2002,
      2003,
      2005,
      2006,
      ...Array.from({ length: 19 }, (_, i) => 2007 + i),
    ];
    const all = years.map((y) => `atlas-${String(y)}`);
    expect(TIGER_EDITIONS).toEqual(all);
    expect(ROAD_EDITIONS).toEqual(["base", "atlas-data", "atlas-1980", ...all]);
    expect(ROAD_ROWS.map((s) => s.id)).toEqual([
      "base",
      "atlas-data",
      ...[...all].reverse(),
      "atlas-1980",
    ]);
    expect(ROAD_ROWS.slice(2, -1).map((s) => [s.label, s.sub])).toEqual(
      [...years].reverse().map((y) => [`${String(y)} Edition`, "TIGER/Line"]),
    );
    expect(tigerEditionYear("atlas-2000")).toBe(2000);
  });
});

test("every atlas-<year> package the manifest lists is a catalog edition", () => {
  const years = manifest.packages.map((p) => p.id).filter((id) => /^atlas-\d{4}$/.test(id));
  expect(years.sort()).toEqual(EDITIONS.map((e) => e.id).sort());
});

test("address search accepts every catalog edition with street files and nothing else", async () => {
  const noShard = (): Promise<never> => Promise.reject(new Error("no shard"));
  const query = "100 Main St, Hartford, CT";
  for (const id of STREET_FILE_EDITIONS)
    expect(await searchAddress(null, noShard, id, query)).toEqual({
      kind: "noAddressData",
      year: editionById(id)?.year ?? -1,
    });
  for (const id of ["base", "atlas-data", "atlas-1993"])
    expect(await searchAddress(null, noShard, id, query)).toEqual({ kind: "needTiger" });
});

test("Help's History layers section names each layer's source and years", () => {
  const help = readFileSync(join(import.meta.dir, "help.md"), "utf8");
  const at = help.indexOf("## History layers");
  expect(at).toBeGreaterThan(-1);
  const next = help.indexOf("\n## ", at + 1);
  const section = help.slice(at, next === -1 ? undefined : next);
  for (const line of [
    "Railroads 1830–1916 (Atack)",
    "Canals, with the years each opened and closed",
    "Steamboat rivers, with the years each was navigated",
    "County lines in force on 1 January of the year (Newberry Atlas of Historical County Boundaries)",
    "Places that no longer exist (no dates)",
    "Interstates as they opened, from FHWA PR-511 (1936–1993)",
    "Some Interstate segments could not be placed on the map and are left out.",
    "**Railroads stop at 1916.**",
  ])
    expect(section).toContain(line);
  // The rule is stated once.
  expect(section).not.toContain("shown as of 1916");
});
