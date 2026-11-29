import { describe, expect, test } from "bun:test";
import { writeDbf, writeShp } from "../shp/testing.ts";
import { readShapefile } from "../shp/shapefile.ts";
import { countyVersions, firstJan1 } from "./newberry.ts";
import { openFixture } from "./fixtures.ts";

const PRJ =
  'GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
const DATE = (name: string) => ({ name, type: "D" as const, length: 8, decimals: 0 });

describe("firstJan1", () => {
  test("rounds a start up to the next 1 January", () => {
    expect(firstJan1(17850512)).toBe(1786);
    expect(firstJan1(17990101)).toBe(1799);
  });
});

describe("Newberry county versions (CT clip)", () => {
  const s = openFixture("newberry");
  const r = countyVersions(s);
  const version = (id: string, v: number) => {
    for (let i = 0; i < s.table.count; i++) {
      const row = s.table.row(i);
      if (row["ID"] === id && row["VERSION"] === v) return i;
    }
    throw new Error(`no ${id} v${String(v)}`);
  };
  test("Middlesex 09007 v1 17850512-17990508 draws 1786 until 1800", () => {
    const i = version("cts_middlesex", 1);
    expect(s.table.row(i)["START_DATE"]).toBe(17850512);
    expect(s.table.row(i)["END_DATE"]).toBe(17990508);
    const f = r.features.filter((x) => x.from === 1786);
    expect(f.length).toBeGreaterThan(0);
    expect(f.every((x) => x.until === 1800)).toBe(true);
  });
  test("Middlesex v2 17990509-20001231 draws 1800 onwards", () => {
    const i = version("cts_middlesex", 2);
    expect(s.table.row(i)["START_DATE"]).toBe(17990509);
    const f = r.features.filter((x) => x.from === 1800 && x.until === null);
    expect(f.length).toBeGreaterThan(0);
  });
  test("counts the fixture's 21 versions; features are closed county lines", () => {
    expect(r.versions).toBe(21);
    expect(r.features.length).toBeGreaterThanOrEqual(21 - r.noJan1);
    for (const x of r.features) {
      expect(x.layer).toBe("county");
      expect(x.line[0]).toEqual(x.line[x.line.length - 1]);
    }
  });
  test("a version spanning no 1 January counts in noJan1 and gives no feature", () => {
    const shp = writeShp(5, [{ parts: [new Float64Array([0, 0, 0, 1, 1, 1, 0, 0])] }]);
    const dbf = writeDbf([DATE("START_DATE"), DATE("END_DATE")], [[17900301, 17901201]], "latin1");
    const t = readShapefile({ shp, dbf, prj: PRJ, cpg: null }, { accept: [5], what: "syn" });
    const out = countyVersions(t);
    expect(out).toMatchObject({ noJan1: 1, versions: 1 });
    expect(out.features).toEqual([]);
  });
});
