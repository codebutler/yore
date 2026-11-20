import { describe, expect, test } from "bun:test";
import { encodingFromCpg, readDbf } from "../shp/dbf.ts";
import { readShapefile } from "../shp/shapefile.ts";
import { ctShpFiles, ctShpNames } from "./shp-fixture.ts";

const COUNTS = {
  2010: { edges: 1805, faces: 610, featnames: 1640, addr: 1388 },
  2020: { edges: 1606, faces: 512, featnames: 1577, addr: 1088 },
} as const;

describe("the Haddam shapefile clip", () => {
  for (const year of [2010, 2020] as const) {
    test(`${String(year)} layers read back with the expected counts`, () => {
      const f = ctShpFiles(year);
      const sf = readShapefile(
        { shp: f.edges.shp, dbf: f.edges.dbf, prj: f.edges.prj, cpg: f.edges.cpg },
        { accept: [3], what: "edges" },
      );
      expect(sf.shapes.length).toBe(COUNTS[year].edges);
      const count = (d: { dbf: Uint8Array; cpg: string | null } | null) =>
        d === null
          ? -1
          : readDbf(d.dbf, { encoding: encodingFromCpg(d.cpg, "t"), what: "t" }).count;
      expect(count(f.faces)).toBe(COUNTS[year].faces);
      expect(count(f.featnames)).toBe(COUNTS[year].featnames);
      expect(count(f.addr)).toBe(COUNTS[year].addr);
      expect(f.edges.cpg).toBe(year === 2020 ? "UTF-8" : null);
    });
    test(`${String(year)} names tables hold Connecticut's counties`, () => {
      const n = ctShpNames(year);
      const county = readDbf(n.county.dbf, {
        encoding: encodingFromCpg(n.county.cpg, "county"),
        what: "county",
      });
      expect(county.count).toBe(8);
    });
  }
});
