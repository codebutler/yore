import { describe, expect, test } from "bun:test";
import {
  ARCHIVES,
  censusUrl,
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

const sha = (c: string): string => c.repeat(64);
const file = (path: string, s = "a"): ManifestFile => ({
  path,
  bytes: 10,
  sha256: sha(s),
  source: censusUrl(path),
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
    expect(mirrorKey(2006, "tiger2006se/NY/TGR36029.ZIP")).toBe(
      "tiger/2006/tiger2006se/NY/TGR36029.ZIP",
    );
    expect(manifestKey(1992)).toBe("tiger/1992/manifest.json");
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
    expect(() => checkAgainst(e, 10, sha("a"))).not.toThrow();
    expect(() => checkAgainst(e, 10, sha("b"))).toThrow(/09007.*manifest/);
    expect(() => checkAgainst(e, 11, sha("a"))).toThrow();
    expect(() => manifestEntry(m, "TIGER1992/09/09009.zip")).toThrow(/not in/);
  });

  test("--source", () => {
    expect(parseSource("census")).toEqual({ kind: "census" });
    expect(parseSource("mirror")).toEqual({ kind: "mirror", remote: "r2:pc-sources" });
    expect(parseSource("mirror", "local:/tmp/m")).toEqual({
      kind: "mirror",
      remote: "local:/tmp/m",
    });
    expect(parseSource("dir:/tmp/m")).toEqual({ kind: "dir", path: "/tmp/m" });
    expect(() => parseSource("dir:")).toThrow();
    expect(() => parseSource("ftp")).toThrow(/census, mirror/);
  });
});
