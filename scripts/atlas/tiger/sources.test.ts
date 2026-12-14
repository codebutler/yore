import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { shpYear } from "./shp-years.ts";
import { ALL_STATES, stateAbbr, stateFips } from "./states.ts";
import { parseListing } from "./uchicago.ts";
import {
  ARCHIVES,
  LISTED_YEARS,
  NAS_MIRROR,
  RELEASE_ROOT,
  checkMirrorRoot,
  countyOf,
  isConstructedYear,
  isSourceYear,
  isRtYear,
  releaseRoot,
  fetchUchicagoFirst,
  manifestCountyPaths,
  oracleRefusal,
  oracleSample,
  stateDirs,
  volumeOf,
  captureUrl,
  cdxUrl,
  censusUrl,
  fetchWithFallback,
  parseCdx,
  checkAgainst,
  manifestCounties,
  manifestEntry,
  manifestKey,
  mergeManifest,
  mirrorKey,
  namArchive,
  parseManifest,
  parseSource,
  sourceFromArgs,
  UCHICAGO_BREAKER_LIMIT,
  UchicagoBreaker,
  listUchicagoFirst,
  uchicagoFirstFetcher,
  type ManifestFile,
  type SourceYear,
} from "./sources.ts";

/** The message a promise is rejected with (fails if it resolves). */
function rejectionOf(p: Promise<unknown>): Promise<string> {
  return p.then(
    () => {
      throw new Error("expected a rejection");
    },
    (e: unknown) => (e instanceof Error ? e.message : String(e)),
  );
}

const sha = (c: string): string => c.repeat(64);
const file = (path: string, s = "a"): ManifestFile => ({
  path,
  bytes: 10,
  sha256: sha(s),
  source: "census",
  url: censusUrl(path),
  fetched: "2026-11-13",
});

describe("TIGER sources", () => {
  test("archive paths keep the Census layout per year", () => {
    expect(ARCHIVES[1992].county("09", "09007")).toBe("TIGER1992/09/09007.zip");
    expect(namArchive("09")).toBe("TIGER1992/09/OtherFiles.zip");
    expect(ARCHIVES[2000].county("09", "09007")).toBe("tiger2k/ct/tgr09007.zip");
    expect(ARCHIVES[2006].county("09", "09007")).toBe("tiger2006se/CT/TGR09007.ZIP");
    expect(censusUrl(ARCHIVES[2006].county("36", "36029"))).toBe(
      "https://www2.census.gov/geo/tiger/tiger2006se/NY/TGR36029.ZIP",
    );
    expect(mirrorKey(2006, "tiger2006se/NY/TGR36029.ZIP")).toBe("2006/tiger2006se/NY/TGR36029.ZIP");
    expect(manifestKey(1992)).toBe("1992/manifest.json");
  });

  test("manifests merge by path, sorted, the newer entry winning", () => {
    const old = mergeManifest(2006, null, [
      file("tiger2006se/RI/TGR44001.ZIP"),
      file("tiger2006se/CT/TGR09007.ZIP"),
    ]);
    expect(old.files.map((f) => f.path)).toEqual([
      "tiger2006se/CT/TGR09007.ZIP",
      "tiger2006se/RI/TGR44001.ZIP",
    ]);
    const merged = mergeManifest(2006, old, [
      file("tiger2006se/CT/TGR09007.ZIP", "b"),
      file("tiger2006se/CT/TGR09001.ZIP"),
    ]);
    expect(merged.files.map((f) => [f.path, f.sha256[0]])).toEqual([
      ["tiger2006se/CT/TGR09001.ZIP", "a"],
      ["tiger2006se/CT/TGR09007.ZIP", "b"],
      ["tiger2006se/RI/TGR44001.ZIP", "a"],
    ]);
    expect(() => mergeManifest(2000, old, [])).toThrow(/2006/);
    expect(parseManifest(JSON.stringify(merged), 2006)).toEqual(merged);
    expect(() => parseManifest(JSON.stringify(merged), 1992)).toThrow();
    expect(() =>
      parseManifest(JSON.stringify({ year: 2006, files: [{ ...file("x"), sha256: "zz" }] }), 2006),
    ).toThrow(/malformed/);
  });

  test("a data-member match is kept in the manifest; a malformed one is refused", () => {
    const sha = (c: string) => c.repeat(64);
    const entry = { ...file("TIGER2024/EDGES/tl_2024_09130_edges.zip"), source: "uchicago" };
    const ok = {
      ...entry,
      censusChecked: "2026-11-20",
      censusMatch: "members",
      censusSha256: sha("c"),
    };
    const read = (f: object) => parseManifest(JSON.stringify({ year: 2024, files: [f] }), 2024);
    expect(read(ok).files[0]).toEqual(ok);
    // An old manifest (no censusMatch) still reads.
    expect(read({ ...entry, censusChecked: "2026-11-20" }).files[0]?.censusMatch).toBeUndefined();
    expect(() => read({ ...ok, censusMatch: "zip" })).toThrow(/malformed/);
    expect(() => read({ ...ok, censusSha256: "zz" })).toThrow(/malformed/);
    expect(() => read({ ...ok, censusChecked: undefined })).toThrow(/malformed/);
    expect(() => read({ ...entry, censusSha256: sha("c") })).toThrow(/malformed/);
  });

  test("counties come from the manifest; files are checked against it", () => {
    const m = mergeManifest(1992, null, [
      file("TIGER1992/09/09007.zip"),
      file("TIGER1992/09/09001.zip"),
      file("TIGER1992/09/OtherFiles.zip"),
      file("TIGER1992/44/44001.zip"),
    ]);
    expect(manifestCounties(m, "09")).toEqual(["09001", "09007"]);
    expect(() => manifestCounties(m, "25")).toThrow(/no counties/);
    const e = manifestEntry(m, "TIGER1992/09/09007.zip");
    expect(() => {
      checkAgainst(e, 10, sha("a"));
    }).not.toThrow();
    expect(() => {
      checkAgainst(e, 10, sha("b"));
    }).toThrow(/09007.*manifest/);
    expect(() => {
      checkAgainst(e, 11, sha("a"));
    }).toThrow();
    expect(() => manifestEntry(m, "TIGER1992/09/09009.zip")).toThrow(/not in/);
  });

  test("--source", () => {
    expect(parseSource("census")).toEqual({ kind: "census" });
    expect(parseSource("dir:/tmp/m")).toEqual({ kind: "dir", path: "/tmp/m" });
    expect(parseSource("dir:~/Library/Caches/pc/tiger-sources", "/Users/x")).toEqual({
      kind: "dir",
      path: "/Users/x/Library/Caches/pc/tiger-sources",
    });
    expect(() => parseSource("dir:")).toThrow();
    expect(() => parseSource("mirror")).toThrow(/census or dir/);
  });

  test("Wayback fallback: Census fails → newest valid capture, older when corrupt", async () => {
    const url = censusUrl("TIGER1992/09/09007.zip");
    expect(cdxUrl(url)).toBe(
      "https://web.archive.org/cdx/search/cdx?url=https%3A%2F%2Fwww2.census.gov%2Fgeo%2Ftiger%2FTIGER1992%2F09%2F09007.zip&filter=statuscode:200&fl=timestamp,length",
    );
    expect(captureUrl("20210101000000", url)).toBe(
      `https://web.archive.org/web/20210101000000id_/${url}`,
    );
    expect(parseCdx("20200101000000 10\n20250101000000 10\n20210101000000 9\n\n")).toEqual([
      "20250101000000",
      "20210101000000",
      "20200101000000",
    ]);

    const make = (opts: { census: "ok" | "fail" | "bad"; good: string[] }) => {
      let held = "";
      const calls: string[] = [];
      return {
        calls,
        f: {
          census: () => {
            calls.push("census");
            if (opts.census === "fail") return Promise.reject(new Error("Request Rejected"));
            held = opts.census === "ok" ? "zip" : "html";
            return Promise.resolve();
          },
          text: () => Promise.resolve("20200101000000 10\n20250101000000 10\n20210101000000 10\n"),
          file: (u: string) => {
            calls.push(u.replace(/^.*web\/(\d+)id_.*$/, "$1"));
            held = opts.good.some((g) => u.includes(g)) ? "zip" : "html";
            return Promise.resolve();
          },
          valid: () => Promise.resolve(held === "zip"),
          drop: () => {
            held = "";
          },
        },
      };
    };
    const ok = make({ census: "ok", good: [] });
    expect(await fetchWithFallback(url, ok.f)).toEqual({ source: "census", url });
    expect(ok.calls).toEqual(["census"]);

    const fell = make({ census: "fail", good: ["20250101000000"] });
    expect(await fetchWithFallback(url, fell.f)).toEqual({
      source: "wayback",
      url: captureUrl("20250101000000", url),
      capture: "20250101000000",
    });
    expect(fell.calls).toEqual(["census", "20250101000000"]);

    // The newest capture is corrupt (a replay page): the next older one is used.
    const older = make({ census: "bad", good: ["20210101000000"] });
    expect((await fetchWithFallback(url, older.f)) as { capture: string }).toMatchObject({
      source: "wayback",
      capture: "20210101000000",
    });
    expect(older.calls).toEqual(["census", "20250101000000", "20210101000000"]);

    const none = make({ census: "fail", good: [] });
    expect(await rejectionOf(fetchWithFallback(url, none.f))).toMatch(/no Wayback capture of 3/);
  });
});

describe("listed years (UChicago-first)", () => {
  const sha = (c: string): string => c.repeat(64);
  const ucFile = (path: string): ManifestFile => ({
    path,
    bytes: 10,
    sha256: sha("a"),
    source: "uchicago",
    url: `https://example.invalid/${path}`,
    fetched: "2026-11-18",
  });

  test("the releases and which of them are listed", () => {
    expect(RELEASE_ROOT[1999]).toBe("TIGER1999/");
    expect(RELEASE_ROOT[2005]).toBe("tiger2005se/");
    expect(LISTED_YEARS).toEqual([1990, 1999, 2001, 2002, 2003, 2004, 2005]);
    expect([1990, 1992, 1999, 2000, 2001, 2002, 2003, 2004, 2005, 2006].every(isSourceYear)).toBe(
      true,
    );
    expect(isSourceYear(1995)).toBe(false);
    // Every shapefile year (each has a row) is a source year; RT years are the rest.
    const shp = Array.from({ length: 20 }, (_, i) => 2007 + i);
    expect(shp.every(isSourceYear)).toBe(true);
    expect(isSourceYear(2027)).toBe(false);
    expect(shp.some(isRtYear)).toBe(false);
    expect([1992, 1999, 2006].every(isRtYear)).toBe(true);
    for (const y of shp) expect(releaseRoot(y as SourceYear)).toBe(shpYear(y).root);
    expect(releaseRoot(2007)).toBe("TIGER2007FE/");
    expect(() => releaseRoot(1995 as SourceYear)).toThrow(/1995 has no release root/);
    expect([1992, 2000, 2006].every(isConstructedYear)).toBe(true);
    expect(LISTED_YEARS.some(isConstructedYear)).toBe(false);
  });

  test("state directories come from the release root's listing", () => {
    const all = ALL_STATES.map((st) => `${st}_${stateAbbr(st).toLowerCase()}/`);
    const names = ["readme.txt", "02_AK/", "60_AS/", "metadata/", ...all.slice(2), "01_al/"];
    const dirs = stateDirs(names, 2002);
    expect(dirs.get("02")).toBe("02_AK/");
    expect(dirs.get("01")).toBe("01_al/");
    expect(dirs.get("60")).toBe("60_AS/");
    expect(dirs.size).toBe(ALL_STATES.length + 1);
    expect(() => stateDirs(["01_al/"], 2002)).toThrow(/no directory for 02/);
    const real = (file: string, prefix: string) =>
      parseListing(
        readFileSync(new URL(`./testdata/${file}`, import.meta.url), "utf8"),
        prefix,
      ).map((e) => e.name);
    expect(stateDirs(real("uchicago-root.json", "tiger/TIGER2002/"), 2002).get("09")).toBe(
      "09_ct/",
    );
    const y1999 = stateDirs(real("uchicago-root-1999.json", "tiger/TIGER1999/"), 1999);
    expect(y1999.get("09")).toBe("CT/");
    expect(y1999.get("72")).toBe("PR/");
    expect(y1999.has("74")).toBe(false);
    expect(stateFips("ct")).toBe("09");
    expect(stateFips("PR")).toBe("72");
  });

  test("county archives, the oracle's sample and the mirror's volume", () => {
    expect(countyOf("TGR09007.ZIP")).toBe("09007");
    expect(countyOf("tgr09007.zip")).toBe("09007");
    expect(countyOf("counts09.txt")).toBeNull();
    expect(countyOf("09007.zip")).toBeNull();

    const paths = Array.from(
      { length: 40 },
      (_, i) =>
        `TIGER2002/${String(i).padStart(2, "0")}_xx/tgr${String(i).padStart(2, "0")}001.zip`,
    ).concat(["TIGER2002/09_ct/tgr09007.zip"]);
    const s = oracleSample(paths);
    expect(s[0]).toMatch(/09007/);
    expect(s).toHaveLength(10);
    expect(new Set(s).size).toBe(10);
    expect(s.slice(1)).toEqual(s.slice(1).sort());
    expect(oracleSample(paths)).toEqual(s); // deterministic
    expect(oracleSample(paths.slice(0, 3))).toHaveLength(3);
    expect(oracleSample([])).toEqual([]);

    // A shapefile year: the Haddam county's EDGES file first, not its other layers.
    const shp = ["EDGES", "FEATNAMES", "ADDR"]
      .flatMap((l) =>
        ["09001", "09003", "09007", "09009"].map(
          (c) => `TIGER2010/${l}/tl_2010_${c}_${l.toLowerCase()}.zip`,
        ),
      )
      .concat(["TIGER2010/PLACE/2010/tl_2010_09_place10.zip"]);
    const s2010 = oracleSample(shp, 10, 2010);
    expect(s2010[0]).toBe("TIGER2010/EDGES/tl_2010_09007_edges.zip");
    expect(s2010).toHaveLength(10);
    expect(oracleSample(shp, 10)[0]).not.toBe("TIGER2010/EDGES/tl_2010_09007_edges.zip");

    expect(volumeOf(NAS_MIRROR)).toBe("mediaz");
    expect(volumeOf("/Volumes/mediaz")).toBe("mediaz");
    expect(volumeOf("/Users/x")).toBeNull();
  });

  test("a mirror root on an unmounted volume is refused", () => {
    const devs: Record<string, number> = { "/": 1, "/Volumes/mediaz": 7 };
    const dev = (p: string): number | null => devs[p] ?? null;
    expect(() => {
      checkMirrorRoot(NAS_MIRROR, dev);
    }).not.toThrow();
    expect(() => {
      checkMirrorRoot("/Users/x/m", dev);
    }).not.toThrow();
    expect(() => {
      checkMirrorRoot("/Volumes/nope/x", dev);
    }).toThrow(/\/Volumes\/nope is not a mounted volume/);
    // An unmounted share leaves an empty directory on the boot volume.
    expect(() => {
      checkMirrorRoot(NAS_MIRROR, (p) => (p === "/" || p === "/Volumes/mediaz" ? 1 : null));
    }).toThrow(/not a mounted volume/);
  });

  test("manifests take UChicago files and the oracle's date; counties come from listed paths", () => {
    const m = mergeManifest(2002, null, [
      ucFile("TIGER2002/09_ct/tgr09007.zip"),
      { ...ucFile("TIGER2002/09_ct/tgr09001.zip"), censusChecked: "2026-11-18" },
      ucFile("TIGER2002/09_ct/counts09.txt"),
      ucFile("TIGER2002/44_ri/tgr44001.zip"),
    ]);
    expect(() => parseManifest(JSON.stringify(m), 2002)).not.toThrow();
    expect(() =>
      parseManifest(
        JSON.stringify({ ...m, files: [{ ...ucFile("a"), censusChecked: "yesterday" }] }),
        2002,
      ),
    ).toThrow(/malformed/);
    expect(() =>
      parseManifest(JSON.stringify({ ...m, files: [{ ...ucFile("a"), source: "r2" }] }), 2002),
    ).toThrow(/malformed/);
    expect(manifestCounties(m, "09")).toEqual(["09001", "09007"]);
    expect(manifestCountyPaths(m, "09").get("09007")).toBe("TIGER2002/09_ct/tgr09007.zip");
    expect(() => manifestCounties(m, "25")).toThrow(/no counties/);
    expect(parseSource("uchicago")).toEqual({ kind: "uchicago" });
  });

  test("the oracle's record survives merges, is validated, and gates builds", () => {
    const files = [ucFile("TIGER2002/09_ct/tgr09007.zip")];
    const bare = mergeManifest(2002, null, files);
    expect(oracleRefusal(bare)).toMatch(/no file has been checked against Census/);
    const mismatch = {
      path: "TIGER2002/09_ct/tgr09007.zip",
      uchicago: sha("a"),
      census: sha("c"),
    };
    const bad = {
      ...bare,
      oracle: { checked: 0, mismatched: [mismatch], unchecked: false, at: "2026-11-18" },
    };
    expect(oracleRefusal(bad)).toMatch(/tgr09007\.zip differ from Census/);
    expect(mergeManifest(2002, bad, []).oracle).toEqual(bad.oracle);
    expect(parseManifest(JSON.stringify(bad), 2002)).toEqual(bad);
    expect(() =>
      parseManifest(JSON.stringify({ ...bad, oracle: { ...bad.oracle, at: "now" } }), 2002),
    ).toThrow(/oracle record/);
    const good = mergeManifest(2002, null, [
      { ...ucFile("TIGER2002/09_ct/tgr09007.zip"), censusChecked: "2026-11-18" },
    ]);
    expect(oracleRefusal(good)).toBeNull();
    // Census-only years (no UChicago files) need no oracle.
    expect(oracleRefusal(mergeManifest(2006, null, []))).toBeNull();
    // A manifest that never met the oracle stays as it was written.
    expect(Object.keys(bare)).toEqual(["year", "files"]);
  });

  test("UChicago first; a file it fails comes from Census, then Wayback", async () => {
    const run = async (opts: { uc: boolean; census: boolean; wayback: boolean }) => {
      const seen: string[] = [];
      const got = await fetchUchicagoFirst("https://uc/x.zip", "https://census/x.zip", {
        uchicago: async () => {
          await Promise.resolve();
          seen.push("uchicago");
          if (!opts.uc) throw new Error("x.zip: not a ZIP (HTML challenge?)");
        },
        census: async () => {
          await Promise.resolve();
          seen.push("census");
          if (!opts.census) throw new Error("curl 22");
        },
        text: () => Promise.resolve("20250101000000 10\n"),
        file: async () => {
          await Promise.resolve();
          seen.push("wayback");
        },
        valid: () => Promise.resolve(opts.wayback || opts.census),
        drop: () => {
          seen.push("drop");
        },
      });
      return { got, seen };
    };
    expect(await run({ uc: true, census: true, wayback: true })).toEqual({
      got: { source: "uchicago", url: "https://uc/x.zip" },
      seen: ["uchicago"],
    });
    expect(await run({ uc: false, census: true, wayback: false })).toEqual({
      got: { source: "census", url: "https://census/x.zip" },
      seen: ["uchicago", "drop", "census"],
    });
    const w = await run({ uc: false, census: false, wayback: true });
    expect(w.got.source).toBe("wayback");
    expect(w.seen).toEqual(["uchicago", "drop", "census", "drop", "wayback"]);
  });
});

describe("build sources (Task 16)", () => {
  test("--mirror <root> is --source dir:<root>; --source uchicago reads R2", () => {
    expect(parseSource("uchicago")).toEqual({ kind: "uchicago" });
    expect(sourceFromArgs({ mirror: NAS_MIRROR })).toEqual({ kind: "dir", path: NAS_MIRROR });
    expect(sourceFromArgs({ mirror: "~/m" }, "/Users/x")).toEqual({
      kind: "dir",
      path: "/Users/x/m",
    });
    expect(sourceFromArgs({ source: "uchicago" })).toEqual({ kind: "uchicago" });
    expect(sourceFromArgs({})).toEqual({ kind: "census" });
    expect(() => sourceFromArgs({ source: "census", mirror: NAS_MIRROR })).toThrow(
      /--mirror and --source/,
    );
  });

  test("the UChicago breaker opens after N consecutive whole-file failures", () => {
    const b = new UchicagoBreaker(3);
    expect(b.open).toBe(false);
    expect(b.failure()).toBe(false);
    expect(b.failure()).toBe(false);
    b.success(); // a success resets the run
    expect(b.failure()).toBe(false);
    expect(b.failure()).toBe(false);
    expect(b.failure()).toBe(true); // the third in a row trips it, once
    expect(b.open).toBe(true);
    expect(b.failure()).toBe(false);
    b.success(); // a late success does not close it
    expect(b.open).toBe(true);
    expect(UCHICAGO_BREAKER_LIMIT).toBeGreaterThan(1);
  });

  test("after the breaker trips, files go straight to Census, and the trip is logged once", async () => {
    const breaker = new UchicagoBreaker(2);
    const calls: string[] = [];
    const logs: string[] = [];
    const fetchOne = (name: string) =>
      fetchUchicagoFirst(
        `https://uc/${name}`,
        `https://census/${name}`,
        {
          uchicago: async () => {
            await Promise.resolve();
            calls.push(`uchicago ${name}`);
            throw new Error(`${name}: still throttled after 6 tries`);
          },
          census: async () => {
            await Promise.resolve();
            calls.push(`census ${name}`);
          },
          text: () => Promise.resolve(""),
          file: () => Promise.resolve(),
          valid: () => Promise.resolve(true),
          drop: () => {},
          log: (m) => logs.push(m),
        },
        breaker,
      );
    for (const n of ["a", "b", "c", "d"]) expect((await fetchOne(n)).source).toBe("census");
    expect(calls).toEqual([
      "uchicago a",
      "census a",
      "uchicago b",
      "census b",
      "census c",
      "census d",
    ]);
    expect(logs.filter((l) => /in a row/.test(l))).toEqual([
      "UChicago failed 2 files in a row; the rest of this run comes from Census",
    ]);
  });
});

describe("UChicago-first builds count where each file came from", () => {
  test("per-file tallies across UChicago, Census and Wayback, with the breaker", async () => {
    const breaker = new UchicagoBreaker(2);
    const fetchOne = uchicagoFirstFetcher(breaker);
    const ucCalls: string[] = [];
    // a, b: UChicago serves. c, d: UChicago fails (trips at d). e: Census fails, Wayback serves.
    const plan: Record<string, { uc: boolean; census: boolean }> = {
      a: { uc: true, census: true },
      b: { uc: true, census: true },
      c: { uc: false, census: true },
      d: { uc: false, census: true },
      e: { uc: false, census: false },
    };
    for (const [n, p] of Object.entries(plan)) {
      let fromCensus = false;
      await fetchOne(`https://uc/${n}`, `https://census/${n}`, {
        uchicago: async () => {
          await Promise.resolve();
          ucCalls.push(n);
          if (!p.uc) throw new Error("still throttled");
        },
        census: async () => {
          await Promise.resolve();
          if (!p.census) throw new Error("curl 22");
          fromCensus = true;
        },
        text: () => Promise.resolve("20250101000000 10\n"),
        file: () => Promise.resolve(),
        valid: () => Promise.resolve(fromCensus || !p.census),
        drop: () => {},
      });
    }
    expect(ucCalls).toEqual(["a", "b", "c", "d"]); // e skipped UChicago: the breaker is open
    expect(fetchOne.tally).toEqual({ uchicago: 2, census: 2, wayback: 1 });
  });
});

describe("UChicago-first listings fall back to Census", () => {
  test("a failed UChicago listing lists from Census, under the run's breaker", async () => {
    const breaker = new UchicagoBreaker(2);
    const logs: string[] = [];
    const calls: string[] = [];
    const listing = (ucOk: boolean) => ({
      uchicago: async () => {
        await Promise.resolve();
        calls.push("uc");
        if (!ucOk) throw new Error("429 after retries");
        return ["09001", "09003"];
      },
      census: async () => {
        await Promise.resolve();
        calls.push("census");
        return ["09001", "09003", "09005"];
      },
      log: (l: string) => logs.push(l),
    });
    expect(await listUchicagoFirst("09", listing(true), breaker)).toEqual({
      counties: ["09001", "09003"],
      from: "uchicago",
    });
    expect(await listUchicagoFirst("25", listing(false), breaker)).toEqual({
      counties: ["09001", "09003", "09005"],
      from: "census",
    });
    expect(breaker.open).toBe(false);
    // The second failure in a row opens the breaker; after that, Census only.
    await listUchicagoFirst("44", listing(false), breaker);
    expect(breaker.open).toBe(true);
    calls.length = 0;
    expect((await listUchicagoFirst("50", listing(true), breaker)).from).toBe("census");
    expect(calls).toEqual(["census"]);
    expect(logs.filter((l) => /listing failed/.test(l))).toHaveLength(2);
    expect(logs.filter((l) => /in a row/.test(l))).toHaveLength(1);
  });

  test("a Census listing that fails too fails the build", async () => {
    const breaker = new UchicagoBreaker();
    let error: unknown = null;
    try {
      await listUchicagoFirst(
        "09",
        {
          uchicago: () => Promise.reject(new Error("uc down")),
          census: () => Promise.reject(new Error("census down")),
        },
        breaker,
      );
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("census down");
  });

  test("a file failure and a listing failure count toward one breaker", async () => {
    const breaker = new UchicagoBreaker(2);
    const fetchOne = uchicagoFirstFetcher(breaker);
    await listUchicagoFirst(
      "09",
      { uchicago: () => Promise.reject(new Error("x")), census: () => Promise.resolve(["09001"]) },
      breaker,
    );
    let censusAsked = false;
    await fetchOne("https://uc/a", "https://census/a", {
      uchicago: () => Promise.reject(new Error("y")),
      census: () => {
        censusAsked = true;
        return Promise.resolve();
      },
      text: () => Promise.resolve(""),
      file: () => Promise.resolve(),
      valid: () => Promise.resolve(true),
      drop: () => {},
    });
    expect(censusAsked).toBe(true);
    expect(breaker.open).toBe(true);
  });
});
