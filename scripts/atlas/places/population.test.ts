import { describe, expect, test } from "bun:test";
import type { PlaceRow } from "../../../apps/atlas/places/format.ts";
import { gazName, joinPopulation, readGazetteer } from "./population.ts";

const town = (id: number, name: string, lon: number, lat: number): PlaceRow => ({
  id,
  name,
  cls: "Populated Place",
  state: "CT",
  county: "",
  lon,
  lat,
  elev: null,
  pop: 0,
  year: 0,
  nhl: false,
});

describe("population", () => {
  test("LSAD words come off", () => {
    expect(gazName("Middletown city")).toBe("middletown");
    expect(gazName("Abanda CDP")).toBe("abanda");
    expect(gazName("Anchorage municipality")).toBe("anchorage");
    expect(gazName("Indianapolis city (balance)")).toBe("indianapolis");
  });

  test("reads the 2010 file", () => {
    const head =
      "USPS\tGEOID\tANSICODE\tNAME\tLSAD\tFUNCSTAT\tPOP10\tHU10\tALAND\tAWATER\tALAND_SQMI\tAWATER_SQMI\tINTPTLAT\tINTPTLONG       ";
    const g = readGazetteer(
      `${head}\r\nCT\t0947290\t02378285\tMiddletown city\t25\tA\t47648\t21223\t1\t1\t1\t1\t41.546\t-72.650\r\n`,
    );
    expect(g).toEqual([
      { state: "CT", name: "Middletown city", pop: 47648, lon: -72.65, lat: 41.546 },
    ]);
    expect(() => readGazetteer("USPS\tNAME\n")).toThrow(/header/);
  });

  test("joins the nearest town of the name within 15 km, refuses ties and strays", () => {
    const rows = [
      town(1, "Middletown", -72.65, 41.56),
      town(2, "Middletown", -72.0, 41.0),
      town(3, "Twin", -72.5, 41.5),
      town(4, "Twin", -72.5, 41.5),
      town(5, "Faraway", -70, 40),
    ];
    const s = joinPopulation(rows, [
      { state: "CT", name: "Middletown city", pop: 47648, lon: -72.65, lat: 41.546 },
      { state: "CT", name: "Twin CDP", pop: 10, lon: -72.5, lat: 41.51 },
      { state: "CT", name: "Faraway town", pop: 9, lon: -72, lat: 41.5 },
      { state: "RI", name: "Middletown town", pop: 1, lon: -72.65, lat: 41.56 },
    ]);
    expect(rows.map((r) => r.pop)).toEqual([47648, 0, 0, 0, 0]);
    expect(s).toEqual({ gazetteer: 4, joined: 1, unmatched: 2, ambiguous: 1 });
  });
});
