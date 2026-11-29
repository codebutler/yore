import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  censusUrl,
  mergeManifest,
  parseManifest,
  type ManifestFile,
  type SourceManifest,
} from "./sources.ts";
import {
  LISTING_CAP,
  UCHICAGO_FILES,
  UCHICAGO_LIST,
  censusOracle,
  fetchZip,
  isDataMember,
  isThrottleBody,
  isZipHead,
  listPrefix,
  parseHtmlListing,
  parseListing,
  mirrorExit,
  publishRefusal,
  SHP_DATA_MEMBERS,
  sameDataMembers,
  stopLine,
  type CensusSample,
  type FetchedBody,
} from "./uchicago.ts";

const LISTING = new URL("./testdata/uchicago-listing.json", import.meta.url);
const ROOT = new URL("./testdata/uchicago-root.json", import.meta.url);

const ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
const HTML = new TextEncoder().encode("<!DOCTYPE html>");

/** A listing-API answer of `n` file entries under `prefix`. */
function listingOf(n: number, prefix = "tiger/x/"): string {
  return JSON.stringify({
    files: Array.from({ length: n }, (_, i) => ({ type: "file", path: `${prefix}f${String(i)}` })),
  });
}

/** A `sleep` that records its waits and returns at once. */
function recorder(waits: number[]): (ms: number) => Promise<void> {
  return (ms) => {
    waits.push(ms);
    return Promise.resolve();
  };
}

/** The message a promise is rejected with (fails if it resolves). */
function rejectionOf(p: Promise<unknown>): Promise<string> {
  return p.then(
    () => {
      throw new Error("expected a rejection");
    },
    (e: unknown) => (e instanceof Error ? e.message : String(e)),
  );
}

describe("the UChicago listing", () => {
  test("a state directory lists its county zips, relative to the prefix", () => {
    const entries = parseListing(readFileSync(LISTING, "utf8"), "tiger/TIGER2002/09_ct/");
    expect(entries.map((e) => e.name)).toContain("tgr09007.zip");
    expect(entries.map((e) => e.name)).toContain("counts09.txt");
    expect(entries.every((e) => e.bytes === null)).toBe(true);
  });

  test("a release root lists one level: state directories keep their slash", () => {
    const names = parseListing(readFileSync(ROOT, "utf8"), "tiger/TIGER2002/").map((e) => e.name);
    expect(names).toContain("09_ct/");
    expect(names).toContain("02_AK/");
    expect(names).toContain("readme.txt");
    expect(names.some((n) => n.includes(".zip"))).toBe(false);
  });

  test("a listing at the API's cap may be truncated, and is refused", () => {
    expect(() => parseListing(listingOf(LISTING_CAP), "tiger/x/")).toThrow(/may be truncated/);
    expect(parseListing(listingOf(LISTING_CAP - 1), "tiger/x/")).toHaveLength(LISTING_CAP - 1);
  });

  test("a shapefile layer listed past the cap (a per-state prefix) is refused, never cut short", async () => {
    // A whole flat layer directory holds ~3,234 files; even a state's prefix
    // that came back at exactly the cap would be missing counties.
    const prefix = "TIGER2010/EDGES/tl_2010_48";
    const json = JSON.stringify({
      files: Array.from({ length: LISTING_CAP }, (_, i) => ({
        type: "file",
        path: `tiger/${prefix}${String(i).padStart(3, "0")}_edges.zip`,
      })),
    });
    expect(() => parseListing(json, `tiger/${prefix}`)).toThrow(/may be truncated/);
    const msg = await rejectionOf(listPrefix(prefix, () => Promise.resolve(json), { tries: 3 }));
    expect(msg).toMatch(/^listing of tiger\/TIGER2010\/EDGES\/tl_2010_48 may be truncated/);
    // A prefix is not a directory: names are the rest of each path.
    const one = JSON.stringify({
      files: [{ type: "file", path: `tiger/${prefix}001_edges.zip` }],
    });
    expect(parseListing(one, `tiger/${prefix}`)[0]?.name).toBe("001_edges.zip");
  });

  test("anything but a listing of that prefix is refused", () => {
    expect(() => parseListing("<!DOCTYPE html><title>Just a moment…</title>", "tiger/x/")).toThrow(
      /not JSON/,
    );
    expect(() => parseListing(JSON.stringify({ error: "x" }), "tiger/x/")).toThrow(/no files/);
    expect(() =>
      parseListing(
        JSON.stringify({ files: [{ type: "file", path: "tiger/y/a.zip" }] }),
        "tiger/x/",
      ),
    ).toThrow(/not under/);
  });

  test("a throttled listing is retried; a truncated one is not", async () => {
    const waits: number[] = [];
    let calls = 0;
    const entries = await listPrefix(
      "TIGER2002/09_ct/",
      async (url) => {
        await Promise.resolve();
        expect(url).toBe(`${UCHICAGO_LIST}TIGER2002/09_ct/`);
        calls++;
        if (calls === 1) throw new Error("curl: (22) The requested URL returned error: 429");
        if (calls === 2) return "Too Many Requests";
        return readFileSync(LISTING, "utf8");
      },
      { sleep: recorder(waits) },
    );
    expect(entries.map((e) => e.name)).toContain("tgr09007.zip");
    expect(waits).toEqual([15000, 30000]);

    let truncatedCalls = 0;
    const msg = await rejectionOf(
      listPrefix(
        "x/",
        async () => {
          await Promise.resolve();
          truncatedCalls++;
          return listingOf(LISTING_CAP);
        },
        { sleep: () => Promise.resolve() },
      ),
    );
    expect(msg).toMatch(/may be truncated/);
    expect(truncatedCalls).toBe(1);
  });

  test("the Census directory page's links, without its sort links and parent", () => {
    const html = `<a href="?C=N;O=D">Name</a> <a href="/geo/tiger/">Parent Directory</a>
      <a href="09_ct/">09_ct/</a> <a href="02_AK/">02_AK/</a> <a href="tgr09007.zip">tgr09007.zip</a>`;
    expect(parseHtmlListing(html)).toEqual(["09_ct/", "02_AK/", "tgr09007.zip"]);
  });
});

describe("a UChicago file fetch", () => {
  test("bodies are sniffed", () => {
    expect(isZipHead(new TextEncoder().encode("<!DOCTYPE html>"))).toBe(false);
    expect(isZipHead(ZIP)).toBe(true);
    expect(isZipHead(new Uint8Array(0))).toBe(false);
    expect(isThrottleBody(17)).toBe(true);
    expect(isThrottleBody(18)).toBe(false);
  });

  /** A fetch that answers `bodies` in turn, counting drops and waits. */
  function fake(bodies: FetchedBody[]) {
    const seen = { calls: 0, drops: 0, waits: [] as number[], kept: false };
    return {
      seen,
      run: (tries?: number) =>
        fetchZip(
          "TIGER2002/09_ct/tgr09007.zip",
          async () => {
            await Promise.resolve();
            const b = bodies[Math.min(seen.calls, bodies.length - 1)];
            seen.calls++;
            if (!b) throw new Error("no body");
            return b;
          },
          () => {
            seen.drops++;
          },
          { sleep: recorder(seen.waits), tries },
        ).then(() => {
          seen.kept = true;
        }),
    };
  }

  test("a 17-byte throttle body is dropped and retried with backoff", async () => {
    const f = fake([
      { status: 200, size: 17, head: new TextEncoder().encode("Too ") },
      { status: 429, size: 17, head: new TextEncoder().encode("Too ") },
      { status: 0, size: 0, head: new Uint8Array(0) },
      { status: 200, size: 1694557, head: ZIP },
    ]);
    await f.run();
    expect(f.seen).toEqual({ calls: 4, drops: 3, waits: [15000, 30000, 60000], kept: true });
  });

  test("throttled on every try: fails after 6, keeping nothing", async () => {
    const f = fake([{ status: 200, size: 17, head: new TextEncoder().encode("Too ") }]);
    expect(await rejectionOf(f.run())).toMatch(/still throttled after 6 tries/);
    expect(f.seen.calls).toBe(6);
    expect(f.seen.drops).toBe(6);
    expect(f.seen.kept).toBe(false);
    expect(f.seen.waits).toEqual([15000, 30000, 60000, 120000, 240000]);
  });

  test("an HTML challenge with HTTP 200 fails at once and is not kept", async () => {
    const f = fake([
      { status: 200, size: 5120, head: HTML },
      { status: 200, size: 1694557, head: ZIP },
    ]);
    expect(await rejectionOf(f.run())).toBe(
      "TIGER2002/09_ct/tgr09007.zip: not a ZIP (HTML challenge?)",
    );
    expect(f.seen).toEqual({ calls: 1, drops: 1, waits: [], kept: false });
  });

  test("a missing file fails at once", async () => {
    const f = fake([{ status: 404, size: 9, head: new TextEncoder().encode("Not ") }]);
    expect(await rejectionOf(f.run())).toMatch(/HTTP 404/);
    expect(f.seen.drops).toBe(1);
  });
});

describe("the Census oracle", () => {
  const sha = (c: string): string => c.repeat(64);
  const uc = (path: string, s = "a", extra: Partial<ManifestFile> = {}): ManifestFile => ({
    path,
    bytes: 10,
    sha256: sha(s),
    source: "uchicago",
    url: UCHICAGO_FILES + path,
    fetched: "2026-11-18",
    ...extra,
  });
  const manifest = (files: ManifestFile[]): SourceManifest => mergeManifest(2002, null, files);
  const ok = (s: string): CensusSample => ({ status: 200, size: 10, head: ZIP, sha256: sha(s) });

  test("matching samples get censusChecked; Census is asked one file at a time", async () => {
    const m = manifest([
      uc("TIGER2002/09_ct/tgr09001.zip"),
      uc("TIGER2002/09_ct/tgr09007.zip", "b"),
      { ...uc("TIGER2002/09_ct/tgr09009.zip"), source: "census", url: "x" },
    ]);
    const asked: string[] = [];
    let inFlight = 0;
    const r = await censusOracle(m, {
      census: async (path) => {
        inFlight++;
        expect(inFlight).toBe(1);
        asked.push(path);
        await Promise.resolve();
        inFlight--;
        return ok(path.endsWith("09007.zip") ? "b" : "a");
      },
      today: "2026-11-18",
      sleep: () => Promise.resolve(),
    });
    // 09007 first; the Census-sourced file is not a sample.
    expect(asked).toEqual(["TIGER2002/09_ct/tgr09007.zip", "TIGER2002/09_ct/tgr09001.zip"]);
    expect(r.differs).toBeNull();
    expect(r.checked).toBe(2);
    expect(r.manifest.files.map((f) => f.censusChecked)).toEqual([
      "2026-11-18",
      "2026-11-18",
      undefined,
    ]);
    // A second run asks nothing.
    const again = await censusOracle(r.manifest, {
      census: () => {
        throw new Error("asked again");
      },
      today: "2026-11-19",
    });
    expect(again.manifest.files).toEqual(r.manifest.files);
    expect(r.manifest.oracle).toEqual({
      checked: 2,
      mismatched: [],
      unchecked: false,
      at: "2026-11-18",
    });
    expect(again.manifest.oracle).toEqual({
      checked: 2,
      mismatched: [],
      unchecked: false,
      at: "2026-11-19",
    });
  });

  test("a sample that differs stops the year and leaves it unchecked", async () => {
    const m = manifest([uc("TIGER2002/09_ct/tgr09001.zip"), uc("TIGER2002/09_ct/tgr09007.zip")]);
    const asked: string[] = [];
    const r = await censusOracle(m, {
      census: async (path) => {
        await Promise.resolve();
        asked.push(path);
        return ok("c");
      },
      today: "2026-11-18",
    });
    expect(r.differs).toEqual({
      path: "TIGER2002/09_ct/tgr09007.zip",
      uchicago: sha("a"),
      census: sha("c"),
    });
    expect(asked).toHaveLength(1);
    expect(r.manifest.files).toEqual(m.files);
    expect(r.manifest.oracle).toEqual({
      checked: 0,
      mismatched: [r.differs ?? { path: "", uchicago: "", census: "" }],
      unchecked: false,
      at: "2026-11-18",
    });
    expect(r.manifest.files.every((f) => f.source === "uchicago" && !f.censusChecked)).toBe(true);
    expect(stopLine(2002, r.differs ?? { path: "", uchicago: "", census: "" })).toBe(
      `STOP: TIGER2002/09_ct/tgr09007.zip differs from Census (uchicago ${sha("a")}, census ${sha("c")}); 2002 is unchecked until a human looks.`,
    );
  });

  test("a Census challenge is retried with backoff, and never reads as a difference", async () => {
    const m = manifest([uc("TIGER2002/09_ct/tgr09007.zip")]);
    const waits: number[] = [];
    const challenge: CensusSample = { status: 200, size: 4096, head: HTML, sha256: sha("f") };
    let calls = 0;
    const r = await censusOracle(m, {
      census: async (path, attempt) => {
        await Promise.resolve();
        expect(censusUrl(path)).toContain("www2.census.gov");
        expect(attempt).toBe(++calls);
        return calls < 3 ? challenge : ok("a");
      },
      today: "2026-11-18",
      sleep: recorder(waits),
    });
    expect(waits).toEqual([30000, 60000]);
    expect(r.differs).toBeNull();
    expect(r.manifest.files[0]?.censusChecked).toBe("2026-11-18");

    const never = await censusOracle(m, {
      census: () => Promise.resolve(challenge),
      today: "2026-11-18",
      sleep: recorder(waits),
    });
    expect(never.differs).toBeNull();
    expect(never.unchecked).toEqual(["TIGER2002/09_ct/tgr09007.zip"]);
    expect(never.manifest.files).toEqual(m.files);
    expect(never.manifest.oracle?.unchecked).toBe(true);
    expect(never.manifest.oracle?.mismatched).toEqual([]);
    expect(waits.slice(2)).toEqual([30000, 60000, 120000, 240000]);
  });

  test("a recorded mismatch stands across runs until Census agrees", async () => {
    const m = manifest([uc("TIGER2002/09_ct/tgr09001.zip"), uc("TIGER2002/09_ct/tgr09007.zip")]);
    const first = await censusOracle(m, {
      census: (path) => Promise.resolve(ok(path.endsWith("09007.zip") ? "c" : "a")),
      today: "2026-11-18",
    });
    expect(first.manifest.oracle?.mismatched.map((x) => x.path)).toEqual([
      "TIGER2002/09_ct/tgr09007.zip",
    ]);
    // A run that cannot reach Census keeps the mismatch on record.
    const blocked = await censusOracle(first.manifest, {
      census: () => Promise.resolve({ status: 403, size: 10, head: HTML, sha256: "" }),
      today: "2026-11-19",
      sleep: () => Promise.resolve(),
    });
    expect(blocked.manifest.oracle?.mismatched).toEqual(first.manifest.oracle?.mismatched);
    // Once a human replaces the file and Census agrees, it is dropped.
    const fixed = await censusOracle(blocked.manifest, {
      census: () => Promise.resolve(ok("a")),
      today: "2026-11-20",
    });
    expect(fixed.differs).toBeNull();
    expect(fixed.manifest.oracle).toEqual({
      checked: 2,
      mismatched: [],
      unchecked: false,
      at: "2026-11-20",
    });
  });
});

describe("a shapefile zip's data members", () => {
  const h = (c: string): string => c.repeat(64);
  const DATA = {
    "tl_2024_09130_edges.dbf": h("1"),
    "tl_2024_09130_edges.shp": h("2"),
    "tl_2024_09130_edges.shx": h("3"),
    "tl_2024_09130_edges.prj": h("4"),
    "tl_2024_09130_edges.cpg": h("5"),
  };

  test("the data members are the .dbf, .shp, .shx, .prj and .cpg, in any case", () => {
    expect(SHP_DATA_MEMBERS).toEqual([".dbf", ".shp", ".shx", ".prj", ".cpg"]);
    for (const n of ["a.dbf", "A.DBF", "a.shp", "a.shx", "a.prj", "a.cpg"])
      expect(isDataMember(n)).toBe(true);
    for (const n of ["a.shp.xml", "a.shp.ea.iso.xml", "a.shp.iso.xml", "readme.txt"])
      expect(isDataMember(n)).toBe(false);
  });

  test("equal when every data member is equal; the metadata is ignored", () => {
    expect(sameDataMembers(DATA, { ...DATA })).toBe(true);
    expect(
      sameDataMembers({ ...DATA, "a.shp.xml": h("8") }, { ...DATA, "a.shp.xml": h("9") }),
    ).toBe(true);
  });

  test("one member differing, or a member on one side only, is a difference", () => {
    expect(sameDataMembers(DATA, { ...DATA, "tl_2024_09130_edges.shp": h("9") })).toBe(false);
    const { "tl_2024_09130_edges.cpg": _cpg, ...noCpg } = DATA;
    expect(sameDataMembers(DATA, noCpg)).toBe(false);
    expect(sameDataMembers(noCpg, DATA)).toBe(false);
    // No .cpg on either side (2007–2014) is equal.
    expect(sameDataMembers(noCpg, { ...noCpg })).toBe(true);
  });

  test("no data members, or no .dbf, never matches", () => {
    expect(sameDataMembers({}, {})).toBe(false);
    const prjOnly = { "a.prj": h("4") };
    expect(sameDataMembers(prjOnly, { ...prjOnly })).toBe(false);
  });
});

describe("the Census oracle on a shapefile year", () => {
  const sha = (c: string): string => c.repeat(64);
  const EDGES = "TIGER2024/EDGES/tl_2024_09130_edges.zip";
  const OTHER = "TIGER2024/EDGES/tl_2024_09110_edges.zip";
  const uc = (path: string, s = "a"): ManifestFile => ({
    path,
    bytes: 10,
    sha256: sha(s),
    source: "uchicago",
    url: UCHICAGO_FILES + path,
    fetched: "2026-11-20",
  });
  const DATA = { "x.dbf": sha("1"), "x.shp": sha("2"), "x.shx": sha("3"), "x.prj": sha("4") };
  const sample = (s: string, members: Record<string, string> | null = DATA): CensusSample => ({
    status: 200,
    size: 10,
    head: ZIP,
    sha256: sha(s),
    members,
  });

  test("an equal zip agrees without reading the copy's members", async () => {
    const r = await censusOracle(mergeManifest(2024, null, [uc(EDGES)]), {
      census: () => Promise.resolve(sample("a")),
      copyMembers: () => {
        throw new Error("read the copy");
      },
      today: "2026-11-20",
    });
    expect(r.differs).toBeNull();
    expect(r.manifest.files[0]).toEqual({ ...uc(EDGES), censusChecked: "2026-11-20" });
  });

  test("a re-packaged zip with the same data members agrees, recorded as such", async () => {
    const asked: string[] = [];
    const r = await censusOracle(mergeManifest(2024, null, [uc(EDGES), uc(OTHER)]), {
      census: () => Promise.resolve(sample("c")),
      copyMembers: (f) => {
        asked.push(f.path);
        return Promise.resolve({ ...DATA });
      },
      today: "2026-11-20",
    });
    expect(r.differs).toBeNull();
    expect(r.checked).toBe(2);
    expect(asked).toEqual([EDGES, OTHER]);
    expect(r.manifest.files.find((f) => f.path === EDGES)).toEqual({
      ...uc(EDGES),
      censusChecked: "2026-11-20",
      censusMatch: "members",
      censusSha256: sha("c"),
    });
    expect(r.manifest.oracle?.mismatched).toEqual([]);
    // The record round-trips through the manifest reader.
    expect(parseManifest(JSON.stringify(r.manifest), 2024)).toEqual(r.manifest);
  });

  test("a data member that differs is a STOP", async () => {
    const r = await censusOracle(mergeManifest(2024, null, [uc(EDGES)]), {
      census: () => Promise.resolve(sample("c")),
      copyMembers: () => Promise.resolve({ ...DATA, "x.shp": sha("9") }),
      today: "2026-11-20",
    });
    expect(r.differs).toEqual({ path: EDGES, uchicago: sha("a"), census: sha("c") });
    expect(r.manifest.files[0]?.censusChecked).toBeUndefined();
  });

  test("a member on one side only is a STOP", async () => {
    const r = await censusOracle(mergeManifest(2024, null, [uc(EDGES)]), {
      census: () => Promise.resolve(sample("c", { ...DATA, "x.cpg": sha("5") })),
      copyMembers: () => Promise.resolve({ ...DATA }),
      today: "2026-11-20",
    });
    expect(r.differs?.path).toBe(EDGES);
  });

  test("no copy, or no members read, is a STOP", async () => {
    for (const [members, copy] of [
      [DATA, null],
      [null, DATA],
      [{}, {}],
    ] as const) {
      const r = await censusOracle(mergeManifest(2024, null, [uc(EDGES)]), {
        census: () => Promise.resolve(sample("c", members)),
        copyMembers: () => Promise.resolve(copy),
        today: "2026-11-20",
      });
      expect(r.differs?.path).toBe(EDGES);
    }
    const none = await censusOracle(mergeManifest(2024, null, [uc(EDGES)]), {
      census: () => Promise.resolve(sample("c")),
      today: "2026-11-20",
    });
    expect(none.differs?.path).toBe(EDGES);
  });

  test("an RT year compares whole zips only", async () => {
    const path = "TIGER2002/09_ct/tgr09007.zip";
    const r = await censusOracle(mergeManifest(2002, null, [uc(path)]), {
      census: () => Promise.resolve(sample("c")),
      copyMembers: () => {
        throw new Error("read the copy");
      },
      today: "2026-11-20",
    });
    expect(r.differs?.path).toBe(path);
  });
});

describe("mirror.mjs exit codes", () => {
  const mismatch = {
    path: "TIGER2002/09_ct/tgr09007.zip",
    uchicago: "a".repeat(64),
    census: "c".repeat(64),
  };
  test("0 ok, 1 mismatch (STOP), 3 unchecked, 1 unmounted root", () => {
    expect(mirrorExit({ kind: "ran", year: 2002, mismatched: [], unchecked: [] })).toEqual({
      code: 0,
      lines: [],
    });
    const stop = mirrorExit({ kind: "ran", year: 2002, mismatched: [mismatch], unchecked: [] });
    expect(stop.code).toBe(1);
    expect(stop.lines).toEqual([stopLine(2002, mismatch)]);
    const un = mirrorExit({
      kind: "ran",
      year: 2002,
      mismatched: [],
      unchecked: ["x.zip", "y.zip"],
    });
    expect(un.code).toBe(3);
    expect(un.lines).toEqual([
      "UNCHECKED: Census served no ZIP for x.zip, y.zip; run again with --oracle later.",
    ]);
    // A standing mismatch wins over this run's unchecked samples.
    expect(
      mirrorExit({ kind: "ran", year: 2002, mismatched: [mismatch], unchecked: ["x.zip"] }).code,
    ).toBe(1);
    expect(mirrorExit({ kind: "unmounted", message: "/Volumes/mediaz/x: not mounted" })).toEqual({
      code: 1,
      lines: ["/Volumes/mediaz/x: not mounted"],
    });
  });
});

describe("the Census oracle over a build, before a publish", () => {
  const sha = (c: string): string => c.repeat(64);
  const file = (path: string, s: string, source: ManifestFile["source"]): ManifestFile => ({
    path,
    bytes: 10,
    sha256: sha(s),
    source,
    url: "u",
    fetched: "2026-11-18",
  });
  // A build's sources list: UChicago files across several states, one from Census.
  const build: SourceManifest = {
    year: 2002,
    files: [
      file("TIGER2002/01_al/tgr01001.zip", "a", "uchicago"),
      file("TIGER2002/09_ct/tgr09007.zip", "b", "uchicago"),
      file("TIGER2002/25_ma/tgr25001.zip", "c", "census"),
      file("TIGER2002/56_wy/tgr56001.zip", "d", "uchicago"),
    ],
  };
  const served =
    (answers: Record<string, string | null>) =>
    (path: string): Promise<CensusSample> => {
      const a = answers[path];
      return Promise.resolve(
        a === null || a === undefined
          ? { status: 503, size: 0, head: new Uint8Array(0), sha256: "" }
          : { status: 200, size: 10, head: ZIP, sha256: sha(a) },
      );
    };
  const run = (answers: Record<string, string | null>) =>
    censusOracle(build, {
      census: served(answers),
      today: "2026-11-18",
      tries: 1,
      sleep: () => Promise.resolve(),
    });

  test("every sample Census served agrees: publish", async () => {
    const r = await run({
      "TIGER2002/01_al/tgr01001.zip": "a",
      "TIGER2002/09_ct/tgr09007.zip": "b",
      // Wyoming not served: unchecked, not different.
      "TIGER2002/56_wy/tgr56001.zip": null,
    });
    expect(r.checked).toBe(2);
    expect(publishRefusal(2002, r)).toBeNull();
  });

  test("a sample Census disagrees with: no publish", async () => {
    const r = await run({
      "TIGER2002/01_al/tgr01001.zip": "a",
      "TIGER2002/09_ct/tgr09007.zip": "e",
    });
    expect(publishRefusal(2002, r)).toBe(
      stopLine(2002, r.differs ?? { path: "", uchicago: "", census: "" }),
    );
    expect(publishRefusal(2002, r)).toMatch(/^STOP: TIGER2002\/09_ct\/tgr09007\.zip differs/);
  });

  test("nothing checked: no publish", async () => {
    // Census served none of the samples.
    expect(publishRefusal(2002, await run({}))).toMatch(/no UChicago file was checked/);
    // A build with no UChicago files has nothing to check: refused too.
    const census = await censusOracle(
      { year: 2002, files: [file("TIGER2002/25_ma/tgr25001.zip", "c", "census")] },
      { census: served({}), today: "2026-11-18" },
    );
    expect(publishRefusal(2002, census)).toMatch(/no UChicago file was checked/);
  });
});
