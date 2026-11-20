import { describe, expect, test } from "bun:test";
import { isShpYear, shpYear, SHP_YEARS, TIGER_PRJ } from "./shp-years.ts";

describe("shp-years", () => {
  test("a year with no row throws", () => {
    expect(() => shpYear(2011)).toThrow("TIGER/Line 2011 shapefiles have no year row");
    expect(() => shpYear(1999)).toThrow(/no year row/);
    expect(isShpYear(2011)).toBe(true);
    expect(isShpYear(2026)).toBe(false);
  });

  test("field names differ by year as a table row", () => {
    expect(shpYear(2010).fields.faces.place).toBe("PLACEFP10");
    expect(shpYear(2020).fields.faces.place).toBe("PLACEFP");
    expect(shpYear(2010).fields.faces).toEqual({
      tfid: "TFID",
      state: "STATEFP10",
      county: "COUNTYFP10",
      place: "PLACEFP10",
      cousub: "COUSUBFP10",
    });
    expect(shpYear(2010).fields.place).toEqual({
      state: "STATEFP10",
      code: "PLACEFP10",
      name: "NAME10",
    });
    expect(shpYear(2020).fields.cousub.name).toBe("NAME");
  });

  test("the rows' trees and levers", () => {
    expect(shpYear(2010).stateDirs).toEqual({
      place: "PLACE/2010/",
      cousub: "COUSUB/2010/",
      county: "COUNTY/2010/",
    });
    expect(shpYear(2020).stateDirs).toEqual({
      place: "PLACE/",
      cousub: "COUSUB/",
      county: "COUNTY/",
    });
    for (const y of [2010, 2020] as const) {
      const s = shpYear(y);
      expect(s.year).toBe(y);
      expect(s.tree).toBe("flat");
      expect(s.root).toBe(`TIGER${String(y)}/`);
      expect(s.prefix).toBe(`tl_${String(y)}`);
      expect([s.tnid, s.uchicago]).toEqual([true, true]);
    }
    // Ruling 11's lever, as measured nationally: 2010 is over the CD at 4 m.
    expect([shpYear(2010).dpMeters, shpYear(2020).dpMeters]).toEqual([8, 4]);
    expect(Object.keys(SHP_YEARS)).toEqual(["2010", "2020"]);
  });

  test("TIGER_PRJ is the measured NAD83 GEOGCS, byte for byte", () => {
    expect(TIGER_PRJ).toBe(
      'GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["Degree",0.017453292519943295]]',
    );
  });
});
