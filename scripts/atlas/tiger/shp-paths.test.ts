import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  shpCountyListPath,
  shpDbfMember,
  shpFileOf,
  shpListPrefixes,
  shpStateFiles,
  shpStateCountyPath,
  shpStatePaths,
} from "./shp-paths.ts";
import { shpYear, type ShpYearSpec } from "./shp-years.ts";

/** A recorded listing file's paths (relative to `tiger/`), every prefix's answer together. */
function listed(name: string): string[] {
  const data = JSON.parse(
    readFileSync(new URL(`./testdata/${name}`, import.meta.url), "utf8"),
  ) as Record<string, { files: { path: string }[] }>;
  return Object.values(data).flatMap((a) => a.files.map((f) => f.path.slice("tiger/".length)));
}

const Y2010 = shpYear(2010);
const CT = ["09001", "09003", "09005", "09007", "09009", "09011", "09013", "09015"];
/** A 2007 row for the nested tree (Task 9 adds the real one). */
const Y2007: ShpYearSpec = {
  year: 2007,
  root: "TIGER2007FE/",
  tree: "nested",
  prefix: "fe_2007",
  uchicago: true,
  tnid: false,
  fields: Y2010.fields,
  haddam: "09007",
  dpMeters: 4,
  released: null,
};

describe("shapefile listings (flat, 2010)", () => {
  const paths = listed("shp-listing-2010-ct.json");

  test("the CT listing gives 8 counties and each county's layer paths", () => {
    const { counties } = shpStateFiles(Y2010, "09", paths);
    expect([...counties.keys()]).toEqual(CT);
    expect(counties.get("09007")).toEqual({
      edges: "TIGER2010/EDGES/tl_2010_09007_edges.zip",
      featnames: "TIGER2010/FEATNAMES/tl_2010_09007_featnames.zip",
      addr: "TIGER2010/ADDR/tl_2010_09007_addr.zip",
      faces: "TIGER2010/FACES/tl_2010_09007_faces.zip",
      cousub: null,
    });
  });

  test("the state's place and cousub files are the per-state ones", () => {
    const { state } = shpStateFiles(Y2010, "09", paths);
    expect(state).toEqual({
      place: "TIGER2010/PLACE/2010/tl_2010_09_place10.zip",
      cousub: "TIGER2010/COUSUB/2010/tl_2010_09_cousub10.zip",
      // Listed, but the national file wins (shpStateCountyPath).
      county: "TIGER2010/COUNTY/2010/tl_2010_09_county10.zip",
    });
  });

  test("the national county file, or null when the listing has none", () => {
    const national = "TIGER2010/COUNTY/2010/tl_2010_us_county10.zip";
    expect(shpCountyListPath(Y2010, paths)).toBe(national);
    const without = paths.filter((p) => !p.includes("_us_"));
    expect(shpCountyListPath(Y2010, without)).toBeNull();
    const { state } = shpStateFiles(Y2010, "09", paths);
    expect(shpStateCountyPath(Y2010, "09", national, state)).toBe(national);
    expect(shpStateCountyPath(Y2010, "09", null, state)).toBe(state.county);
    expect(() => shpStateCountyPath(Y2010, "09", null, { ...state, county: null })).toThrow(
      /no national county file and none for the state/,
    );
    const state60 = { ...state, county: "TIGER2010/COUNTY/2010/tl_2010_60_county10.zip" };
    expect(shpStateCountyPath(Y2010, "60", national, state60)).toBe(state60.county);
    expect(() => shpStateCountyPath(Y2010, "60", national, { ...state, county: null })).toThrow(
      /no national county file and none for the state/,
    );
  });

  test("a county with names but no EDGES throws, naming it", () => {
    const drop = paths.filter((p) => !p.endsWith("tl_2010_09007_edges.zip"));
    expect(() => shpStateFiles(Y2010, "09", drop)).toThrow(
      /09007: listed FACES, FEATNAMES or ADDR but no EDGES/,
    );
  });

  test("a county with EDGES but no FACES throws, naming it", () => {
    const drop = paths.filter((p) => !p.endsWith("tl_2010_09007_faces.zip"));
    expect(() => shpStateFiles(Y2010, "09", drop)).toThrow(/09007: listed EDGES but no FACES/);
  });

  test("a county with no ADDR (or FEATNAMES) has none", () => {
    const drop = paths.filter(
      (p) => !p.endsWith("tl_2010_09007_addr.zip") && !p.endsWith("tl_2010_09003_featnames.zip"),
    );
    const { counties } = shpStateFiles(Y2010, "09", drop);
    expect(counties.get("09007")?.addr).toBeNull();
    expect(counties.get("09003")?.featnames).toBeNull();
    expect(counties.get("09003")?.addr).toBe("TIGER2010/ADDR/tl_2010_09003_addr.zip");
  });

  test("a state with no place file, or two, throws", () => {
    expect(() =>
      shpStateFiles(
        Y2010,
        "09",
        paths.filter((p) => !p.includes("_place")),
      ),
    ).toThrow(/09: no place file/);
    expect(() =>
      shpStateFiles(Y2010, "09", [...paths, "TIGER2010/PLACE/2010/tl_2010_09_place.zip"]),
    ).toThrow(/several files/);
  });

  test("a flat state with no state cousub file needs one per county, and a flat CT has none", () => {
    const noState = paths.filter((p) => !p.endsWith("tl_2010_09_cousub10.zip"));
    // The 2010 COUSUB directory also lists per-county files, which then stand in.
    const { counties, state } = shpStateFiles(Y2010, "09", noState);
    expect(state.cousub).toBeNull();
    expect(counties.get("09007")?.cousub).toBe("TIGER2010/COUSUB/2010/tl_2010_09007_cousub10.zip");
    expect(() =>
      shpStateFiles(
        Y2010,
        "09",
        noState.filter((p) => !p.endsWith("tl_2010_09013_cousub10.zip")),
      ),
    ).toThrow(/no cousub file for the state or for county 09013/);
  });

  test("another state's or year's files are ignored", () => {
    const more = [
      ...paths,
      "TIGER2010/EDGES/tl_2010_44001_edges.zip",
      "TIGER2020/EDGES/tl_2020_09001_edges.zip",
    ];
    expect([...shpStateFiles(Y2010, "09", more).counties.keys()]).toEqual(CT);
  });

  test("the state's paths: the two state files and 8 × 4 layers", () => {
    const all = shpStatePaths(shpStateFiles(Y2010, "09", paths));
    expect(all).toHaveLength(34);
    expect(new Set(all).size).toBe(34);
  });

  test("one listing prefix per layer, each filtered to the state", () => {
    const p = shpListPrefixes(Y2010, "48");
    expect(p).toEqual([
      "TIGER2010/EDGES/tl_2010_48",
      "TIGER2010/FEATNAMES/tl_2010_48",
      "TIGER2010/ADDR/tl_2010_48",
      "TIGER2010/FACES/tl_2010_48",
      "TIGER2010/PLACE/2010/tl_2010_48",
      "TIGER2010/COUSUB/2010/tl_2010_48",
    ]);
    for (const x of p) expect(x.endsWith("_48")).toBe(true);
    expect(shpListPrefixes(Y2010, "48", p)).toEqual([]);
    const p60 = shpListPrefixes(Y2010, "60");
    expect(p60).toHaveLength(7);
    expect(p60.at(-1)).toBe("TIGER2010/COUNTY/2010/tl_2010_60");
    expect(shpListPrefixes(Y2010, "72")).toHaveLength(6);
    expect(shpListPrefixes(shpYear(2020), "09")[4]).toBe("TIGER2020/PLACE/tl_2020_09");
  });
});

describe("shapefile listings (nested, 2007)", () => {
  const paths = listed("shp-listing-2007-ct.json");

  test("a county directory's files are that county's layers", () => {
    const { counties, state } = shpStateFiles(Y2007, "09", paths);
    expect([...counties.keys()]).toEqual(["09007"]);
    expect(counties.get("09007")).toEqual({
      edges: "TIGER2007FE/09_CONNECTICUT/09007_Middlesex/fe_2007_09007_edges.zip",
      featnames: "TIGER2007FE/09_CONNECTICUT/09007_Middlesex/fe_2007_09007_featnames.zip",
      addr: "TIGER2007FE/09_CONNECTICUT/09007_Middlesex/fe_2007_09007_addr.zip",
      faces: "TIGER2007FE/09_CONNECTICUT/09007_Middlesex/fe_2007_09007_faces.zip",
      // 2007 has no state cousub file, only per-county ones.
      cousub: "TIGER2007FE/09_CONNECTICUT/09007_Middlesex/fe_2007_09007_cousub.zip",
    });
    // place, never the 2000 vintage place00 beside it.
    expect(state).toEqual({
      place: "TIGER2007FE/09_CONNECTICUT/fe_2007_09_place.zip",
      cousub: null,
      // 2007 has no national COUNTY file; the state's own stands in.
      county: "TIGER2007FE/09_CONNECTICUT/fe_2007_09_county.zip",
    });
    expect(shpCountyListPath(Y2007, paths)).toBeNull();
    expect(shpStateCountyPath(Y2007, "09", null, state)).toBe(state.county);
  });

  test("the walk: the root, then the state, then each county directory", () => {
    expect(shpListPrefixes(Y2007, "09")).toEqual(["TIGER2007FE/"]);
    const root = [
      "TIGER2007FE/01_ALABAMA/",
      "TIGER2007FE/09_CONNECTICUT/",
      "TIGER2007FE/fe_2007_us_state.zip",
    ];
    expect(shpListPrefixes(Y2007, "09", root)).toEqual(["TIGER2007FE/09_CONNECTICUT/"]);
    const state = paths.filter((p) => /^TIGER2007FE\/09_CONNECTICUT\/[^/]+\/?$/.test(p));
    const dirs = state.filter((p) => p.endsWith("/"));
    expect(dirs).toHaveLength(8);
    expect(shpListPrefixes(Y2007, "09", [...root, ...state])).toEqual(dirs);
    expect(shpListPrefixes(Y2007, "09", [...root, ...paths])).toEqual(
      dirs.filter((d) => !d.includes("09007_")),
    );
    expect(() => shpListPrefixes(Y2007, "44", root)).toThrow(/no directory for state 44/);
  });
});

describe("shapefile names", () => {
  test("a county layer file's county and layer; anything else is null", () => {
    expect(shpFileOf(Y2010, "tl_2010_09007_edges.zip")).toEqual({
      county: "09007",
      layer: "edges",
    });
    expect(shpFileOf(Y2010, "tl_2010_09007_faces.zip")).toEqual({
      county: "09007",
      layer: "faces",
    });
    expect(shpFileOf(Y2010, "tl_2010_09007_cousub10.zip")).toBeNull();
    expect(shpFileOf(Y2010, "tl_2020_09007_edges.zip")).toBeNull();
    expect(shpFileOf(Y2007, "fe_2007_09007_facesah.zip")).toBeNull();
    expect(shpFileOf(Y2007, "fe_2007_09007_addrfn.zip")).toBeNull();
    expect(shpFileOf(Y2007, "fe_2007_09007_addr.zip")).toEqual({ county: "09007", layer: "addr" });
  });

  test("the DBF member an archive must hold", () => {
    expect(shpDbfMember("TIGER2010/EDGES/tl_2010_09007_edges.zip")).toBe("tl_2010_09007_edges.dbf");
  });
});
