import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { readDbf } from "../shp/dbf.ts";
import { writeDbf } from "../shp/testing.ts";
import { openFixture } from "./fixtures.ts";
import { nhpnLinks } from "./nhpn.ts";

const t01 = readDbf(new Uint8Array(readFileSync("test-fixtures/atlas-history/ct/nhpn-t01.dbf")), {
  encoding: "latin1",
  what: "nhpn-t01.dbf",
});
const shapes = openFixture("nhpn");
const links = nhpnLinks(shapes, t01);

function signed(sign: string) {
  return links.filter((l) => l.signs.includes(sign));
}

describe("nhpnLinks", () => {
  test("a table without LINKID throws", () => {
    const bad = readDbf(
      writeDbf(
        [
          { name: "ID", type: "N", length: 10, decimals: 0 },
          { name: "STFIPS", type: "N", length: 2, decimals: 0 },
        ],
        [[9859, 9]],
        "latin1",
      ),
      { encoding: "latin1", what: "bad.dbf" },
    );
    expect(() => nhpnLinks(shapes, bad)).toThrow(/missing field LINKID/);
  });

  test("joins every shape to its T01 row; every CT link is state 9", () => {
    expect(links.length).toBe(852);
    expect(links.every((l) => l.state === 9)).toBe(true);
    expect(links.every((l) => l.line.length >= 2)).toBe(true);
  });

  test("I-95 has 45 links of 111.03 miles; I-84 has 53 of 95.84", () => {
    const i95 = signed("I95");
    const i84 = signed("I84");
    expect(i95.length).toBe(45);
    expect(i95.reduce((a, l) => a + l.miles, 0)).toBeCloseTo(111.03, 2);
    expect(i84.length).toBe(53);
    expect(i84.reduce((a, l) => a + l.miles, 0)).toBeCloseTo(95.84, 2);
  });

  test("lines are degrees in Connecticut", () => {
    for (const l of links)
      for (const [lon, lat] of l.line) {
        expect(lon).toBeGreaterThan(-74);
        expect(lon).toBeLessThan(-71.5);
        expect(lat).toBeGreaterThan(40.8);
        expect(lat).toBeLessThan(42.2);
      }
  });
});
