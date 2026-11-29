import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { readShapefile } from "./shapefile.ts";
import { readShp } from "./shp.ts";
import { clipShp, writeDbf, writeShp } from "./testing.ts";

const PRJ =
  'GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
const line = (...n: number[]) => ({ parts: [new Float64Array(n)] });

describe("readShapefile", () => {
  test("a DBF and SHP that disagree in count throw", () => {
    const shp = writeShp(3, [line(0, 0, 1, 1), line(1, 1, 2, 2), line(2, 2, 3, 3)]);
    const dbf = writeDbf(
      [{ name: "ID", type: "N", length: 4, decimals: 0 }],
      [[1], [2], [3], [4]],
      "latin1",
    );
    expect(() =>
      readShapefile({ shp, dbf, prj: PRJ, cpg: null }, { accept: [3], what: "src" }),
    ).toThrow(/3 shapes, 4 rows/);
  });
  test("a bad .prj or .cpg names its file", () => {
    const shp = writeShp(3, [line(0, 0, 1, 1)]);
    const dbf = writeDbf([{ name: "ID", type: "N", length: 4, decimals: 0 }], [[1]], "latin1");
    expect(() =>
      readShapefile({ shp, dbf, prj: "PROJCS[", cpg: null }, { accept: [3], what: "src" }),
    ).toThrow(/src\.prj/);
    expect(() =>
      readShapefile({ shp, dbf, prj: PRJ, cpg: "EBCDIC" }, { accept: [3], what: "src" }),
    ).toThrow(/src\.cpg/);
  });
  test("the canals fixture reads 155 PolyLines in Albers", () => {
    const d = "test-fixtures/atlas-history/ct/canals";
    const sf = readShapefile(
      {
        shp: new Uint8Array(readFileSync(`${d}.shp`)),
        dbf: new Uint8Array(readFileSync(`${d}.dbf`)),
        prj: readFileSync(`${d}.prj`, "utf8"),
        cpg: readFileSync(`${d}.cpg`, "utf8"),
      },
      { accept: [3], what: "canals" },
    );
    expect(sf.shapes.length).toBe(155);
    expect(sf.table.count).toBe(155);
    expect(sf.type).toBe(3);
    expect(sf.crs.kind).toBe("albers");
  });
});

describe("clipShp", () => {
  test("rows [2, 0] read back as records 1 and 2, with their own bbox", () => {
    const shp = writeShp(3, [line(0, 0, 1, 1), line(10, 10, 20, 30), line(5, 6, 7, 8, 9, 2)]);
    const clip = readShp(clipShp(shp, [2, 0]), { accept: [3], what: "clip" });
    expect(clip.records.length).toBe(2);
    expect([...(clip.records[0]?.parts[0] ?? [])]).toEqual([5, 6, 7, 8, 9, 2]);
    expect([...(clip.records[1]?.parts[0] ?? [])]).toEqual([0, 0, 1, 1]);
    expect(clip.bbox).toEqual([0, 0, 9, 8]);
  });
  test("a row out of range throws", () => {
    const shp = writeShp(3, [line(0, 0, 1, 1)]);
    expect(() => clipShp(shp, [1])).toThrow(/row 1 of 1/);
  });
});
