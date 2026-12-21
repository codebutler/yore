import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getPackage, listPackages } from "../../sdk/system/packages/internal/registry.ts";
import {
  BASE_MAPS,
  CT_PLANNING_REGIONS,
  ALL_EDITIONS,
  DIME_1980,
  EXPEDIA_1997,
  EDITIONS,
  TIGER_1994,
  editionById,
  editionsOf,
  isRegionalMap,
  REGIONS,
  MISSING_EDITIONS,
  NO_ROADS,
  ROAD_ROWS,
  surveyOf,
  editionDescription,
} from "./catalog.ts";
import {
  addressEditionYear,
  editionRoutes,
  ROAD_EDITIONS,
  STREET_FILE_EDITIONS,
  TIGER_EDITIONS,
  tigerEditionYear,
} from "./editions.ts";
import { must } from "./must.ts";
import { manifest } from "./manifest.ts";
import { searchAddress } from "./address-search.ts";
import { TIGER_MPH } from "./tiger/classes.ts";

describe("the edition catalog", () => {
  test("each regional picker edition can be discovered by package id", () => {
    for (const region of Object.keys(REGIONS).filter(isRegionalMap))
      for (const edition of editionsOf(region)) expect(editionById(edition.id)).toBe(edition);
  });
  test("the catalog and the package registry agree, both ways", () => {
    for (const e of ALL_EDITIONS) {
      // A year's second map (1997 Streets) has its own title and volume.
      // (Joliet keeps 16 characters of a volume id, which names the mount.)
      if (e.region) {
        expect(getPackage(e.id)).toMatchObject({
          channel: true,
          isoName: e.id + ".iso",
          title: "Atlas " + e.label,
          volumeName:
            {
              japan: "Atlas JP",
              australia: "Atlas AU",
              "new-zealand": "Atlas NZ",
              "new-caledonia": "Atlas NC",
              africa: "Atlas AF",
              kenya: "Atlas KE",
              norway: "Atlas NO",
              svalbard: "Atlas SJ",
              "north-macedonia": "Atlas MK",
              kyrgyzstan: "Atlas KG",
              kazakhstan: "Atlas KZ",
              bulgaria: "Atlas BG",
              romania: "Atlas RO",
              moldova: "Atlas MD",
              latvia: "Atlas LV",
              azerbaijan: "Atlas AZ",
              georgia: "Atlas GE",
              mexico: "Atlas MX",
              "mexico-national": "Atlas MXN",
              canada: "Atlas CA",
              france: "Atlas FR",
              germany: "Atlas DE",
              brazil: "Atlas BR",
              argentina: "Atlas AR",
              chile: "Atlas CL",
              colombia: "Atlas CO",
              india: "Atlas IN",
              indonesia: "Atlas ID",
              "south-africa": "Atlas ZA",
              malaysia: "Atlas MY",
              philippines: "Atlas PH",
              algeria: "Atlas DZ",
              thailand: "Atlas TH",
              vietnam: "Atlas VN",
              pakistan: "Atlas PK",
              bangladesh: "Atlas BD",
              "saudi-arabia": "Atlas SA",
              "sri-lanka": "Atlas LK",
              myanmar: "Atlas MM",
              nepal: "Atlas NP",
              serbia: "Atlas RS",
              uruguay: "Atlas UY",
              cuba: "Atlas CU",
              ethiopia: "Atlas ET",
              ghana: "Atlas GH",
              tunisia: "Atlas TN",
              sudan: "Atlas SD",
              "burkina-faso": "Atlas BF",
              bahrain: "Atlas BH",
              brunei: "Atlas BN",
              bhutan: "Atlas BT",
              botswana: "Atlas BW",
              belize: "Atlas BZ",
              "dr-congo": "Atlas CD",
              congo: "Atlas CG",
              "cote-divoire": "Atlas CI",
              dominica: "Atlas DM",
              guatemala: "Atlas GT",
              "guinea-bissau": "Atlas GW",
              "hong-kong": "Atlas HK",
              honduras: "Atlas HN",
              jordan: "Atlas JO",
              laos: "Atlas LA",
              lebanon: "Atlas LB",
              "saint-lucia": "Atlas LC",
              mali: "Atlas ML",
              mongolia: "Atlas MN",
              mauritius: "Atlas MU",
              mozambique: "Atlas MZ",
              niger: "Atlas NE",
              nicaragua: "Atlas NI",
              oman: "Atlas OM",
              panama: "Atlas PA",
              "papua-new-guinea": "Atlas PG",
              palestine: "Atlas PS",
              singapore: "Atlas SG",
              senegal: "Atlas SN",
              "el-salvador": "Atlas SV",
              syria: "Atlas SY",
              eswatini: "Atlas SZ",
              togo: "Atlas TG",
              "saint-vincent": "Atlas VC",
              samoa: "Atlas WS",
              kosovo: "Atlas XK",
              zambia: "Atlas ZM",
              "saint-helena": "Atlas SH",
              zanzibar: "Atlas ZN",
              liberia: "Atlas LR",
              netherlands: "Atlas NL",
              world: "Atlas World",
              europe: "Atlas EUR",
              "roman-empire": "Atlas Rome",
              us: "Atlas Data",
            }[e.region] +
            " " +
            String(e.year),
        });
        continue;
      }
      const trip = e.id === "atlas-1997-trip";
      const second = e.id.endsWith("-streets");
      expect(getPackage(e.id)).toMatchObject({
        channel: true,
        isoName: `${e.id}.iso`,
        title: `Atlas USA ${String(e.year)}${trip ? " Trip Planner" : second ? " Streets" : ""}`,
        volumeName: trip
          ? "Atlas Trip 1997"
          : second || e.id === "atlas-1996"
            ? `Atlas Sts ${String(e.year)}`
            : `Atlas Data ${String(e.year)}`,
      });
    }
    const ids = listPackages()
      .map((p) => p.pkgId)
      .filter((id) => /^atlas-\d{4}(-streets|-trip)?$/.test(id));
    expect(ids.sort()).toEqual(
      ALL_EDITIONS.filter((e) => !e.region)
        .map((e) => e.id)
        .sort(),
    );
  });

  test("Setup offers CShapes as an optional extra and mounts its published volume", () => {
    expect(manifest.packages.find((p) => p.id === "atlas-cshapes")).toMatchObject({
      optional: true,
      group: "Extras",
      label: "Historical borders and capitals",
    });
    expect(getPackage("atlas-cshapes")).toMatchObject({
      channel: true,
      volumeName: "Atlas CShapes",
      isoName: "atlas-cshapes.iso",
    });
    expect(editionById("atlas-cshapes")).toBeNull();
  });

  test("the manifest offers every edition, optional, by year under Street maps", () => {
    const years = manifest.packages.filter((p) => p.group === "Street maps");
    expect(years.map((p) => p.id)).toEqual(ALL_EDITIONS.map((e) => e.id));
    for (const [i, e] of ALL_EDITIONS.entries())
      expect(years[i]).toMatchObject({
        id: e.id,
        optional: true,
        label: e.mapLabel ?? String(e.year),
      });
    // Every other disc is an extra.
    expect(
      manifest.packages.filter((p) => p.group !== "Street maps").every((p) => p.group === "Extras"),
    ).toBe(true);
  });

  test("an edition's description names its year, source and what it does", () => {
    const of = (year: number) =>
      editionDescription(EDITIONS.find((e) => e.year === year) as (typeof EDITIONS)[number]);
    expect(of(1999)).toBe(
      "1999 · TIGER/Line: every street, address and highway in the US, as the Census Bureau mapped them in 1999. Directions and address search.",
    );
    expect(of(1995)).toBe("1995 · National Highway Planning Network: highways only. Directions.");
    expect(of(1980)).toBe(
      "1980 · GBF/DIME: streets of 323 metropolitan areas, city cores only. Address search. No directions.",
    );
  });

  test("every edition's note but 1992's is in Help verbatim", () => {
    // 1992's Hawaii note is Help's datum paragraph, reworded.
    const help = readFileSync(join(import.meta.dir, "help.md"), "utf8");
    for (const e of ALL_EDITIONS) if (e.note && e.year !== 1992) expect(help).toContain(e.note);
    expect(editionById("atlas-1999")?.note).toContain("Western Nebraska");
  });

  test("every missing year's reason is in Help verbatim", () => {
    const help = readFileSync(join(import.meta.dir, "help.md"), "utf8");
    for (const m of MISSING_EDITIONS) {
      expect(help).toContain(m.reason);
      expect(help).toContain(`**${m.label}.** ${m.reason}`);
    }
  });

  test("ids are atlas-<year>, years ascend, one default edition per year", () => {
    let last = -Infinity;
    for (const e of EDITIONS) {
      if (e === EXPEDIA_1997 || e.kind === "streets-trips") {
        expect(e.id).toBe(`atlas-${String(e.year)}-streets`);
        expect(e.year).toBeGreaterThan(last);
        last = e.year;
        continue;
      }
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
    for (const e of EDITIONS.filter((x) => x.kind === "tiger-rt" || x.kind === "tiger-shp"))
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
        survey: surveyOf(year),
        coverage: "Every county",
        note: notes[year] ?? null,
        noDirections: null,
        mapLabel: null,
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

  test("34 editions, ascending: every shapefile year 2007–2026", () => {
    expect(editionById("atlas-2010")?.kind).toBe("tiger-shp");
    const years = EDITIONS.filter((e) => e.kind !== "dime" && e.kind !== "tiger-ghp").map(
      (e) => e.year,
    );
    expect(years).toHaveLength(34);
    expect(years).toEqual([...years].sort((a, b) => a - b));
    expect(new Set(years).size).toBe(34);
    const shp = Array.from({ length: 20 }, (_, i) => 2007 + i);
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
        survey: surveyOf(year),
        coverage: "Every county",
        note: year >= 2022 ? CT_PLANNING_REGIONS : null,
        noDirections: null,
        mapLabel: null,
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
      url: "https://pc-previews.eric-c6b.workers.dev/packages/atlas-1980/2.iso",
      bytes: 0,
      sha256: "0".repeat(64),
      version: 2,
      volumeName: "Atlas Data 1980",
    });
    expect(ROAD_ROWS.filter((row) => !editionById(row.id)?.region).at(-1)).toEqual({
      id: "atlas-1980",
      label: "1980 Edition",
      sub: "GBF/DIME",
    });
    expect(STREET_FILE_EDITIONS.filter((id) => !editionById(id)?.region)[0]).toBe("atlas-1980");
    expect(addressEditionYear("atlas-1980")).toBe(1980);
    expect(editionRoutes("atlas-1980")).toBe(false);
    expect(editionRoutes("atlas-1992")).toBe(true);
    expect(editionRoutes("base")).toBe(true);
    expect(tigerEditionYear("atlas-1980")).toBeNull();
  });

  test("the 1994 edition: TIGER/Line 1994 from a geocoder's files, addresses, never routed", () => {
    expect(TIGER_1994).toMatchObject({
      id: "atlas-1994",
      year: 1994,
      kind: "tiger-ghp",
      source: "TIGER/Line 1994",
      datum: "NAD27",
      routable: false,
      addresses: true,
      detail: "streets",
    });
    expect(EDITIONS.map((e) => e.id)).toContain("atlas-1994");
    expect(MISSING_EDITIONS.map((m) => m.year)).not.toContain(1994);
    expect(getPackage("atlas-1994")).toEqual({
      pkgId: "atlas-1994",
      title: "Atlas USA 1994",
      isoName: "atlas-1994.iso",
      channel: true,
      url: "https://pc-previews.eric-c6b.workers.dev/packages/atlas-1994/3.iso",
      bytes: 0,
      sha256: "0".repeat(64),
      version: 3,
      volumeName: "Atlas Data 1994",
    });
    expect(addressEditionYear("atlas-1994")).toBe(1994);
    expect(editionRoutes("atlas-1994")).toBe(false);
    expect(tigerEditionYear("atlas-1994")).toBeNull();
    expect(editionDescription(TIGER_1994)).toContain("No directions.");
  });

  test("the derived lists name the TIGER and NHPN editions and the 1980 city maps", () => {
    const tiger = [
      1990,
      1992,
      1999,
      2000,
      2001,
      2002,
      2003,
      2004,
      2005,
      2006,
      ...Array.from({ length: 20 }, (_, i) => 2007 + i),
    ];
    const nhpn = [1995, 1997, 1998];
    const years = [...tiger, ...nhpn].sort((a, b) => a - b);
    // 1997 has three maps; 2004 has TIGER/Line (its default) before Streets & Trips.
    const ids = (ys: number[]) =>
      ys.flatMap((y) =>
        y === 1997
          ? ["atlas-1997-streets", "atlas-1997", "atlas-1997-trip"]
          : y === 2004
            ? ["atlas-2004", "atlas-2004-streets"]
            : [`atlas-${String(y)}`],
      );
    expect(TIGER_EDITIONS).toEqual(ids(tiger).filter((id) => id !== "atlas-2004-streets"));
    // 1994 has street files and addresses but no routing, so it is no TIGER edition.
    const streets = ids([...years, 1994, 1996].sort((a, b) => a - b));
    expect(STREET_FILE_EDITIONS.filter((id) => !editionById(id)?.region)).toEqual([
      "atlas-1980",
      ...streets,
    ]);
    expect(ROAD_EDITIONS.filter((id) => !editionById(id)?.region)).toEqual([
      "base",
      "atlas-data",
      "atlas-1980",
      ...streets,
    ]);
    expect(ROAD_ROWS.filter((row) => !editionById(row.id)?.region).map((s) => s.id)).toEqual([
      "base",
      "atlas-data",
      ...[...streets].reverse(),
      "atlas-1980",
    ]);
    expect(
      ROAD_ROWS.filter((row) => !editionById(row.id)?.region)
        .slice(2, -1)
        .map((s) => [s.label, s.sub]),
    ).toEqual(
      [...years, 1994, 1996]
        .sort((a, b) => b - a)
        .flatMap((y) =>
          y === 1997
            ? [
                ["1997 Highways (Trip Planner)", "Expedia"],
                ["1997 Highways (NHPN)", "NHPN"],
                ["1997 Streets (Expedia)", "Expedia"],
              ]
            : y === 2004
              ? [
                  ["2004 Streets (Streets & Trips)", "Streets & Trips"],
                  ["2004 Edition", "TIGER/Line"],
                ]
              : [
                  [
                    `${String(y)} Edition`,
                    nhpn.includes(y) ? "NHPN" : y === 1996 ? "Automap" : "TIGER/Line",
                  ],
                ],
        ),
    );
    expect(tigerEditionYear("atlas-2000")).toBe(2000);
    expect(tigerEditionYear("atlas-1997")).toBeNull();
    expect(addressEditionYear("atlas-1997")).toBeNull();
    expect(editionRoutes("atlas-1997")).toBe(true);
  });
});

describe("the NHPN editions", () => {
  const measured = JSON.parse(
    readFileSync(join(import.meta.dir, "../../scripts/atlas/nhpn/measurements.json"), "utf8"),
  ) as Record<string, { routable: boolean; reasons: string[] }>;

  test("the gap years, major roads, routable exactly where the measurement says", () => {
    const nhpn = ALL_EDITIONS.filter((e) => e.kind === "nhpn");
    expect(nhpn.map((e) => e.year)).toEqual([1995, 1997, 1998]);
    for (const e of nhpn) {
      expect(e).toMatchObject({
        publisher: "FHWA",
        datum: "NAD83",
        addresses: false,
        detail: "major",
        coverage: "Every state",
      });
      expect(e.source).toStartWith("National Highway Planning Network ");
      expect(e.routable).toBe(must(measured[String(e.year)], "measurement").routable);
      // The missing-TIGER reason is the card's note, never also a hatch.
      expect(e.note).toContain("TIGER/Line");
      expect(MISSING_EDITIONS.some((m) => m.year === e.year)).toBe(false);
    }
    expect(Object.keys(measured).sort()).toEqual(["1995", "1997", "1998", "2004"]);
  });

  test("Help carries the NHPN speeds", () => {
    const help = readFileSync(join(import.meta.dir, "help.md"), "utf8");
    for (const row of [
      `| Full access control (or, where that is not filed, an Interstate) | ${String(TIGER_MPH.A1)} mph |`,
      `| Other principal arterial, or an Interstate or US route | ${String(TIGER_MPH.A2)} mph |`,
      `| Minor arterial or collector, or a state route | ${String(TIGER_MPH.A3)} mph |`,
      `| Other road | ${String(TIGER_MPH.A4)} mph |`,
      `| Ferry (1995–1998) | ${String(TIGER_MPH.ferry)} mph |`,
    ])
      expect(help).toContain(row);
  });
});

test("every atlas-<year> package the manifest lists is a catalog edition", () => {
  const years = manifest.packages.map((p) => p.id).filter((id) => /^atlas-\d{4}$/.test(id));
  expect(years.sort()).toEqual(
    ALL_EDITIONS.map((e) => e.id)
      .filter((id) => /^atlas-\d{4}$/.test(id))
      .sort(),
  );
});

test("address search accepts every catalog edition with street files and nothing else", async () => {
  const noShard = (): Promise<never> => Promise.reject(new Error("no shard"));
  const query = "100 Main St, Hartford, CT";
  for (const id of STREET_FILE_EDITIONS.filter((x) => editionById(x)?.addresses))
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
