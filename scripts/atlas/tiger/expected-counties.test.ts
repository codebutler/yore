import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArchive, semaphore } from "./archive.mjs";
import {
  ARCHIVE_GAPS,
  COUNTY_CHANGES,
  archiveGap,
  checkStateCounties,
  countyChanges,
  expectedCounties,
} from "./expected-counties.ts";
import {
  RELEASE_ROOT,
  isRtYear,
  isSourceYear,
  mergeManifest,
  type ManifestFile,
  type SourceYear,
} from "./sources.ts";
import { ALL_STATES, buildStates } from "./states.ts";

const CT = ["09001", "09003", "09005", "09007", "09009", "09011", "09013", "09015"];
const ALL_YEARS = Object.keys(RELEASE_ROOT).map(Number).filter(isSourceYear);
const YEARS = ALL_YEARS.filter(isRtYear);

describe("expectedCounties", () => {
  test("all plus inhabited territories includes each geography once, with 91 extra counties", () => {
    const national = buildStates("all,60,66,69,72,78,72");
    expect(national).toHaveLength(56);
    for (const year of ALL_YEARS) {
      const territories = national.filter((st) => !ALL_STATES.includes(st));
      expect(territories.map((st) => expectedCounties(year, st).length)).toEqual([5, 1, 4, 78, 3]);
    }
    expect(() => buildStates("all,74")).toThrow(/state FIPS/);
  });

  test("every state of every release has counties, 3,141 in all for 1992 and 2000–2006", () => {
    for (const y of YEARS) {
      let n = 0;
      for (const st of ALL_STATES) {
        const c = expectedCounties(y, st);
        expect(c.length).toBeGreaterThan(0);
        for (const f of c) expect(f.startsWith(st)).toBe(true);
        n += c.length;
      }
      // 1999 and 2000 keep Clifton Forge and lack Broomfield; 1992 trades
      // five codes for five others.
      expect(n).toBe(3141);
    }
  });

  test("the county changes apply to their release only", () => {
    expect(expectedCounties(2002, "08")).toContain("08014");
    expect(expectedCounties(2000, "08")).not.toContain("08014");
    expect(expectedCounties(1999, "51")).toContain("51560");
    expect(expectedCounties(2002, "51")).not.toContain("51560");
    expect(expectedCounties(1992, "12")).toContain("12025");
    expect(expectedCounties(1992, "12")).not.toContain("12086");
    expect(expectedCounties(2006, "09")).toEqual(CT);
    for (const y of ALL_YEARS)
      for (const ch of countyChanges(y)) {
        expect(ch.why.length).toBeGreaterThan(0);
        const has = expectedCounties(y, ch.county.slice(0, 2)).includes(ch.county);
        expect(has).toBe(ch.change === "add");
      }
  });

  test("2010 and 2020: Alaska's new census areas, and 3,143 counties", () => {
    const ak2010 = expectedCounties(2010, "02");
    for (const c of ["02105", "02195", "02198", "02230", "02275"]) expect(ak2010).toContain(c);
    for (const c of ["02201", "02232", "02280"]) expect(ak2010).not.toContain(c);
    const has2020 = (c: string) => expectedCounties(2020, c.slice(0, 2)).includes(c);
    for (const c of ["46113", "51515", "02270", "02261"]) expect(has2020(c)).toBe(false);
    for (const c of ["46102", "02158", "02063", "02066"]) expect(has2020(c)).toBe(true);
    for (const y of [2010, 2020] as const) {
      let n = 0;
      for (const st of ALL_STATES) n += expectedCounties(y, st).length;
      expect(n).toBe(3143);
    }
    expect(expectedCounties(2010, "09")).toEqual(CT);
  });

  test("every source year has a row, and a year with none throws", () => {
    for (const y of Object.keys(RELEASE_ROOT).map(Number) as SourceYear[])
      expect(COUNTY_CHANGES[y]).toBeDefined();
    expect(() => countyChanges(1995 as SourceYear)).toThrow(/1995 has no county table row/);
  });

  // Each shapefile year's county count is its own listing's: the counties
  // with an EDGES file in every state's UChicago listing (2025's at Census),
  // read 2026-11-21, and the listed set matched the expected set county for
  // county. (2007–2009 were first counted by directory, which holds Clifton
  // Forge and the split Alaska areas with only their Census 2000 layers.)
  const LISTED: Record<number, number> = {
    2007: 3141,
    2008: 3142,
    2009: 3143,
    2010: 3143,
    2011: 3143,
    2012: 3143,
    2013: 3143,
    2014: 3142,
    2015: 3142,
    2016: 3142,
    2017: 3142,
    2018: 3142,
    2019: 3142,
    2020: 3143,
    2021: 3143,
    2022: 3144,
    2023: 3144,
    2024: 3144,
    2025: 3144,
    2026: 3144,
  };
  test("each shapefile year's county total is its listing's", () => {
    for (const [y, want] of Object.entries(LISTED)) {
      let n = 0;
      for (const st of ALL_STATES) n += expectedCounties(Number(y) as SourceYear, st).length;
      expect([Number(y), n]).toEqual([Number(y), want]);
    }
  });

  test("Connecticut: eight counties to 2021, nine planning regions from 2022", () => {
    for (let y = 2007; y <= 2021; y++) expect(expectedCounties(y as SourceYear, "09")).toEqual(CT);
    for (let y = 2022; y <= 2026; y++)
      expect(expectedCounties(y as SourceYear, "09")).toEqual(
        "110 120 130 140 150 160 170 180 190".split(" ").map((c) => `09${c}`),
      );
  });

  test("2008 and 2009 file Alaska's new census areas in place of the old; 2019 still has Valdez-Cordova", () => {
    const ak = (y: number) => expectedCounties(y as SourceYear, "02");
    expect(ak(2007)).not.toContain("02105");
    expect(ak(2007)).toContain("02232");
    for (const c of ["02105", "02230"]) expect(ak(2008)).toContain(c);
    expect(ak(2008)).not.toContain("02232");
    expect(ak(2008)).not.toContain("02195");
    for (const c of ["02201", "02280"]) expect(ak(2008)).toContain(c);
    for (const c of ["02195", "02198", "02275", "02105", "02230"]) expect(ak(2009)).toContain(c);
    for (const c of ["02201", "02232", "02280"]) expect(ak(2009)).not.toContain(c);
    expect(ak(2009)).toEqual(ak(2010));
    // Clifton Forge's 2007–2009 directory holds only Census 2000 layers.
    for (const y of [2007, 2008, 2009])
      expect(expectedCounties(y as SourceYear, "51")).not.toContain("51560");
    expect(expectedCounties(2013, "51")).toContain("51515");
    expect(expectedCounties(2014, "51")).not.toContain("51515");
    expect(ak(2019)).toContain("02261");
    expect(ak(2019)).toContain("02158");
    expect(ak(2021)).toContain("02063");
  });

  test("1999 Nebraska expects every county (its archive gap is not a change)", () => {
    expect(expectedCounties(1999, "31")).toHaveLength(93);
  });

  test("the 1999 Nebraska archive gap is 31137–31185, with its reason", () => {
    const gap = archiveGap(1999, "31");
    expect(gap).toHaveLength(25);
    expect(gap[0]).toBe("31137");
    expect(gap.at(-1)).toBe("31185");
    expect(archiveGap(2002, "31")).toEqual([]);
    expect(archiveGap(1999, "09")).toEqual([]);
    for (const g of ARCHIVE_GAPS) expect(g.why.length).toBeGreaterThan(0);
  });
});

describe("checkStateCounties", () => {
  test("the expected set passes", () => {
    expect(() => {
      checkStateCounties(2002, "09", CT, "the listing");
    }).not.toThrow();
  });

  test("an empty state fails, naming the year, state and every county", () => {
    expect(() => {
      checkStateCounties(2002, "09", [], "the listing");
    }).toThrow(/^2002 09: the listing has 0 of 8 county archives; missing 09001, .*09015$/);
  });

  test("a short state fails, naming what is missing", () => {
    expect(() => {
      checkStateCounties(2002, "09", CT.slice(0, 7), "the listing");
    }).toThrow("2002 09: the listing has 7 of 8 county archives; missing 09015");
  });

  test("a county the release should not have fails", () => {
    const co = expectedCounties(2002, "08");
    expect(() => {
      checkStateCounties(2000, "08", co, "the listing");
    }).toThrow("not expected in this release: 08014");
    expect(() => {
      checkStateCounties(2002, "08", co, "the listing");
    }).not.toThrow();
  });

  test("an archive gap may be missing, and nothing else", () => {
    const gap = new Set(archiveGap(1999, "31"));
    const ne = expectedCounties(1999, "31");
    const surviving = ne.filter((c) => !gap.has(c));
    expect(surviving).toHaveLength(68);
    expect(() => {
      checkStateCounties(1999, "31", surviving, "the listing");
    }).not.toThrow();
    expect(() => {
      checkStateCounties(1999, "31", ne, "the listing");
    }).not.toThrow();
    expect(() => {
      checkStateCounties(1999, "31", surviving.slice(1), "the listing");
    }).toThrow(
      "1999 31: the listing has 67 of 93 county archives (25 a known archive gap); missing 31001",
    );
    // The gap is 1999's alone.
    expect(() => {
      checkStateCounties(2002, "31", surviving, "the listing");
    }).toThrow(/missing 31137, /);
  });

  test("an exception lets a release lack a county the baseline has", () => {
    const va = expectedCounties(2002, "51");
    expect(() => {
      checkStateCounties(2000, "51", [...va, "51560"], "the listing");
    }).not.toThrow();
    expect(() => {
      checkStateCounties(2000, "51", va, "the listing");
    }).toThrow("missing 51560");
  });
});

describe("openArchive counties (a mirror's manifest)", () => {
  function mirror(year: SourceYear, paths: string[]): string {
    const root = mkdtempSync(join(tmpdir(), "expected-counties-"));
    const files: ManifestFile[] = paths.map((path) => ({
      path,
      bytes: 1,
      sha256: "0".repeat(64),
      source: "census",
      url: `https://example.invalid/${path}`,
      fetched: "2026-11-18",
    }));
    mkdirSync(join(root, String(year)), { recursive: true });
    writeFileSync(
      join(root, String(year), "manifest.json"),
      JSON.stringify(mergeManifest(year, null, files)),
    );
    return root;
  }
  const open = (year: SourceYear, path: string) =>
    openArchive({ source: { kind: "dir", path }, year, net: semaphore(1), log: () => {} });

  test("upper-case archive names are counties, and keep their listed paths", async () => {
    // UChicago lists TIGER2002's 05_AR, 22_LA, 40_OK and 48_TX files as TGR<ssccc>.ZIP.
    const paths = CT.map((c) => `TIGER2002/09_CT/TGR${c}.ZIP`);
    const root = mirror(2002, paths);
    try {
      const a = open(2002, root);
      expect(await a.counties("09")).toEqual(CT);
      expect(a.path("09", "09007")).toBe("TIGER2002/09_CT/TGR09007.ZIP");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a short state in the mirror fails its listing", async () => {
    const root = mirror(
      2002,
      CT.slice(1).map((c) => `TIGER2002/09_ct/tgr${c}.zip`),
    );
    try {
      const err = await open(2002, root)
        .counties("09")
        .then(
          () => null,
          (e: unknown) => (e instanceof Error ? e.message : String(e)),
        );
      expect(err).toMatch(
        /^2002 09: the source mirror's manifest .* has 7 of 8 county archives; missing 09001$/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
