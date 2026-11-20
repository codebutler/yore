import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { readShapefile } from "./shapefile.ts";
import { writeDbf, writeShp } from "./testing.ts";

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
    const d = "test-fixtures/atlas-history/canals/canals";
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
