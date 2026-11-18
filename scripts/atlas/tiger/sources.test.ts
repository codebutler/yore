import { describe, expect, test } from "bun:test";
import {
  ARCHIVES,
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
  type ManifestFile,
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
