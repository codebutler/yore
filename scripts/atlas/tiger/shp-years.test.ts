import { describe, expect, test } from "bun:test";
import { isShpYear, shpYear, SHP_YEARS, TIGER_PRJ } from "./shp-years.ts";

describe("shp-years", () => {
  test("a year with no row throws", () => {
    expect(() => shpYear(2027)).toThrow("TIGER/Line 2027 shapefiles have no year row");
    expect(() => shpYear(1999)).toThrow(/no year row/);
    expect(isShpYear(2011)).toBe(true);
    expect(isShpYear(2027)).toBe(false);
  });

  test("every year 2007–2026 has a row, keyed by its own year", () => {
    const years = Array.from({ length: 20 }, (_, i) => 2007 + i);
    expect(Object.keys(SHP_YEARS).map(Number)).toEqual(years);
    for (const y of years) {
      const s = shpYear(y);
      expect(s.year).toBe(y);
      expect(s.released).toBeNull();
    }
  });

  test("2007 has no TNIDs; 2008 on do", () => {
    expect(shpYear(2007).tnid).toBe(false);
    for (let y = 2008; y <= 2026; y++) expect(shpYear(y).tnid).toBe(true);
  });

  test("the nested years and their prefixes", () => {
    expect(
      [2007, 2008, 2009].map((y) => [shpYear(y).tree, shpYear(y).prefix, shpYear(y).root]),
    ).toEqual([
      ["nested", "fe_2007", "TIGER2007FE/"],
      ["nested", "tl_2008", "TIGER2008/"],
      ["nested", "tl_2009", "TIGER2009/"],
    ]);
    for (let y = 2010; y <= 2026; y++) {
      expect(shpYear(y).tree).toBe("flat");
      expect(shpYear(y).prefix).toBe(`tl_${String(y)}`);
      expect(shpYear(y).root).toBe(`TIGER${String(y)}/`);
    }
    for (let y = 2011; y <= 2026; y++)
      expect(shpYear(y).stateDirs).toEqual({
        place: "PLACE/",
        cousub: "COUSUB/",
        county: "COUNTY/",
      });
  });

  test("2025 and 2026 come from Census alone; every other year from UChicago first", () => {
    // 2024's re-packaged zips are checked by their data members (uchicago.ts).
    expect(shpYear(2025).uchicago).toBe(false);
    expect(shpYear(2026).uchicago).toBe(false);
    for (let y = 2007; y <= 2024; y++) expect(shpYear(y).uchicago).toBe(true);
  });

  test("from 2022 the fixture's county is the planning region holding Haddam", () => {
    for (let y = 2007; y <= 2021; y++) expect(shpYear(y).haddam).toBe("09007");
    for (let y = 2022; y <= 2026; y++) expect(shpYear(y).haddam).toBe("09130");
  });

  test("only 2010 suffixes its geography fields", () => {
    for (let y = 2007; y <= 2026; y++)
      if (y !== 2010) expect(shpYear(y).fields.faces.state).toBe("STATEFP");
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
    // Ruling 11's lever, as measured nationally: 2010–2021, 2023 and 2024 are
    // over the CD at 4 m (with the five territories). The other years start at
    // 4 m, and the workflow's ladder (vintage-ladder.ts) climbs to 8 m if needed.
    const at8 = [
      2010, 2011, 2012, 2013, 2014, 2015, 2016, 2017, 2018, 2019, 2020, 2021, 2023, 2024,
    ];
    for (const y of at8) expect(shpYear(y).dpMeters).toBe(8);
    for (let y = 2007; y <= 2026; y++) if (!at8.includes(y)) expect(shpYear(y).dpMeters).toBe(4);
    expect(shpYear(2010).nationalCountyOmits).toEqual(["60", "66", "69", "78"]);
    for (let y = 2007; y <= 2026; y++)
      if (y !== 2010) expect(shpYear(y).nationalCountyOmits).toBeUndefined();
  });

  test("TIGER_PRJ is the measured NAD83 GEOGCS, byte for byte", () => {
    expect(TIGER_PRJ).toBe(
      'GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["Degree",0.017453292519943295]]',
    );
  });
});
