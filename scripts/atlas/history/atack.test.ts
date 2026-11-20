import { describe, expect, test } from "bun:test";
import { writeDbf, writeShp } from "../shp/testing.ts";
import { readShapefile } from "../shp/shapefile.ts";
import { canals, railroads, steamboatRivers } from "./atack.ts";
import { openFixture } from "./fixtures.ts";

describe("Atack canals", () => {
  const s = openFixture("canals");
  const f = canals(s);
  test("155 features, Middlesex Canal 1803-1853", () => {
    expect(f.length).toBe(155);
    const i = [...Array(s.table.count).keys()].find(
      (k) => s.table.row(k)["NAME"] === "Middlesex Canal",
    );
    expect(i).toBeDefined();
    const row = s.table.row(i as number);
    expect(row["OPENED"]).toBe(1803);
    expect(row["CLOSED"]).toBe(1853);
    expect(f[i as number]).toMatchObject({
      layer: "canal",
      from: 1803,
      until: 1853,
      building: null,
    });
  });
  test("CLOSED 2100 is open-ended: 29 rows", () => {
    expect(f.filter((x) => x.until === null).length).toBe(29);
  });
  test("points are integer microdegrees inside the USA", () => {
    for (const x of f) {
      expect(x.line.length).toBeGreaterThanOrEqual(2);
      for (const [lon, lat] of x.line) {
        expect(Number.isInteger(lon) && Number.isInteger(lat)).toBe(true);
        expect(lon).toBeGreaterThan(-125e6);
        expect(lon).toBeLessThan(-65e6);
        expect(lat).toBeGreaterThan(24e6);
        expect(lat).toBeLessThan(50e6);
      }
    }
  });
  test("a table without OPENED throws", () => {
    const prj =
      'GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
    const shp = writeShp(3, [{ parts: [new Float64Array([0, 0, 1, 1])] }]);
    const dbf = writeDbf(
      [{ name: "CLOSED", type: "N", length: 4, decimals: 0 }],
      [[1900]],
      "latin1",
    );
    const t = readShapefile({ shp, dbf, prj, cpg: null }, { accept: [3], what: "canals" });
    expect(() => canals(t)).toThrow(/canal: missing field OPENED/);
  });
  test("a year outside 1600..2100 names the layer and row", () => {
    const prj =
      'GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
    const shp = writeShp(3, [
      { parts: [new Float64Array([0, 0, 1, 1])] },
      { parts: [new Float64Array([0, 0, 1, 1])] },
    ]);
    const dbf = writeDbf(
      [
        { name: "OPENED", type: "N", length: 4, decimals: 0 },
        { name: "CLOSED", type: "N", length: 4, decimals: 0 },
      ],
      [
        [1800, 1900],
        [1800, 2200],
      ],
      "latin1",
    );
    const t = readShapefile({ shp, dbf, prj, cpg: null }, { accept: [3], what: "canals" });
    expect(() => canals(t)).toThrow(/canal: record 2 CLOSED 2200/);
  });
});

describe("Atack railroads (CT clip)", () => {
  const f = railroads(openFixture("rail"));
  test("every from is in 1830..1916, never closed or building", () => {
    expect(f.length).toBeGreaterThanOrEqual(309);
    for (const x of f) {
      expect(x.layer).toBe("rail");
      expect(x.from).toBeGreaterThanOrEqual(1830);
      expect(x.from).toBeLessThanOrEqual(1916);
      expect(x.until).toBeNull();
      expect(x.building).toBeNull();
    }
  });
});

describe("Atack steamboat rivers (CT clip)", () => {
  const s = openFixture("steamboat");
  const f = steamboatRivers(s);
  test("Connecticut River maps START/END, END 2100 to null", () => {
    const i = [...Array(s.table.count).keys()].find(
      (k) => s.table.row(k)["NAME"] === "Connecticut River",
    );
    const row = s.table.row(i as number);
    expect(row["START"]).toBe(1815);
    expect(row["END"]).toBe(2100);
    expect(f[i as number]).toMatchObject({ layer: "steamboat", from: 1815, until: null });
  });
  test("every other row maps its own START/END", () => {
    let k = 0;
    for (let i = 0; i < s.table.count; i++) {
      const row = s.table.row(i);
      const x = f[k] as (typeof f)[number];
      expect(x.from).toBe(row["START"] as number);
      expect(x.until).toBe(row["END"] === 2100 ? null : (row["END"] as number));
      k += (s.shapes[i]?.parts.length ?? 0) > 1 ? 0 : 1; // one feature per row unless multi-part
    }
  });
});

describe("steamboat quirks of the real file", () => {
  const prj =
    'GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
  const table = (rows: [string, number, number][]) =>
    readShapefile(
      {
        shp: writeShp(
          3,
          rows.map(() => ({ parts: [new Float64Array([0, 0, 1, 1])] })),
        ),
        dbf: writeDbf(
          [
            { name: "NAME", type: "C", length: 30, decimals: 0 },
            { name: "START", type: "N", length: 4, decimals: 0 },
            { name: "END", type: "N", length: 4, decimals: 0 },
          ],
          rows,
          "latin1",
        ),
        prj,
        cpg: null,
      },
      { accept: [3], what: "steamboat" },
    );
  test("Missouri River END 2101 reads as still navigated; Youghiogheny (END before START) is not drawn", () => {
    const f = steamboatRivers(
      table([
        ["Missouri River", 1819, 2101],
        ["Youghiogheny Navigation", 1866, 1848],
        ["Ohio River", 1811, 2100],
      ]),
    );
    expect(f.map((x) => [x.from, x.until])).toEqual([
      [1819, null],
      [1811, null],
    ]);
  });
  test("any other row out of range or reversed throws", () => {
    expect(() => steamboatRivers(table([["Elsewhere", 1819, 2101]]))).toThrow(
      /steamboat: record 1 END 2101/,
    );
    expect(() => steamboatRivers(table([["Elsewhere", 1866, 1848]]))).toThrow(
      /ends \(1848\) before it starts/,
    );
  });
});
