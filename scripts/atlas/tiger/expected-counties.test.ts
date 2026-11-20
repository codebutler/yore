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
import { ALL_STATES } from "./states.ts";

const CT = ["09001", "09003", "09005", "09007", "09009", "09011", "09013", "09015"];
const ALL_YEARS = Object.keys(RELEASE_ROOT).map(Number).filter(isSourceYear);
const YEARS = ALL_YEARS.filter(isRtYear);

describe("expectedCounties", () => {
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

  test("a year with no row has no counties", () => {
    expect(COUNTY_CHANGES[2011]).toBeUndefined();
    expect(() => countyChanges(2011)).toThrow(/2011 has no county table row/);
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
