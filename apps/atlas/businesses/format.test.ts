import { describe, expect, test } from "bun:test";
import {
  OTHER_CATEGORY,
  BUSINESS_CATEGORIES,
  categoryOfSic,
  decodeTile,
  encodeTile,
  encodeTiles,
  headingOf,
  parseBusinessesMeta,
  readTileDirectory,
  shownYear,
  yearsLabel,
  type BusinessRow,
} from "./format.ts";

const row = (over: Partial<BusinessRow>): BusinessRow => ({
  name: "Elm Diner",
  street: "12 Main St",
  city: "Middletown",
  st: "CT",
  zip: "06457",
  phone: "8605550100",
  sic: "581208",
  years: 0b101111,
  lon: -7265000,
  lat: 4155000,
  prec: 0,
  src: 0,
  spc: -1,
  since: "",
  ...over,
});

test("an optional 1997 fax survives tile encoding alongside rows without one", () => {
  const rows = [row({}), row({ fax: "8605550199" })];
  expect(decodeTile(encodeTile(rows, ["CT"]), ["CT"])).toEqual(rows);
});

describe("shownYear", () => {
  const coverage = {
    CT: [1995, 1996, 1997, 1998, 2000] as const,
    CA: [1995, 1996, 1997, 2000] as const,
  };
  test("the newest covering year at or before the map's, within three years", () => {
    expect(shownYear(1995, "CT", coverage)).toBe(1995);
    expect(shownYear(1999, "CT", coverage)).toBe(1998);
    expect(shownYear(1999, "CA", coverage)).toBe(1997);
    expect(shownYear(2003, "CT", coverage)).toBe(2000);
    expect(shownYear(2004, "CT", coverage)).toBeNull();
    expect(shownYear(1992, "CT", coverage)).toBeNull();
    expect(shownYear(null, "CT", coverage)).toBeNull();
    expect(shownYear(1997, "RI", coverage)).toBeNull();
  });
});

describe("yearsLabel", () => {
  test("consecutive editions joined", () => {
    expect(yearsLabel(0b111111)).toBe("1995–2000");
    expect(yearsLabel(0b101111)).toBe("1995–1998, 2000");
    expect(yearsLabel(0b111101)).toBe("1995, 1997–2000");
    expect(yearsLabel(0b00001)).toBe("1995");
    // There is no 2001 directory: 2000 and 2002 are not a run.
    expect(yearsLabel(0b1110000)).toBe("1999–2000, 2002");
    expect(yearsLabel(0b1000000)).toBe("2002");
  });
});

describe("categories", () => {
  test("a SIC's category by its first four digits", () => {
    const id = (s: string) => BUSINESS_CATEGORIES[categoryOfSic(s)]?.id;
    expect(id("581208")).toBe("food");
    expect(id("554101")).toBe("auto");
    expect(id("591205")).toBe("health");
    expect(id("525104")).toBe("shops");
    expect(id("866107")).toBe("church");
    expect(categoryOfSic("")).toBe(OTHER_CATEGORY);
  });
  test("a heading: six digits first, then the SIC title", () => {
    const meta = {
      headings6: { "581208": "Restaurants" },
      headings4: { "5812": "Eating Places", "5541": "Gasoline Service Stations" },
    };
    expect(headingOf("581208", meta)).toBe("Restaurants");
    expect(headingOf("554101", meta)).toBe("Gasoline Service Stations");
    expect(headingOf("", meta)).toBe("");
  });
});

describe("tiles", () => {
  test("a tile's rows survive their columns", () => {
    const rows = [
      row({}),
      row({ name: "Quarry Hardware", lon: -7264000, city: "Portland", years: 0b00011, sic: "" }),
    ];
    expect(decodeTile(encodeTile(rows, ["CT"]), ["CT"])).toEqual(rows);
  });
  test("the directory reads back with each block's place", async () => {
    const block = new Uint8Array([1, 2, 3]);
    const bytes = encodeTiles([
      { level: 0, tx: -364, ty: 207, count: 2, block },
      { level: 2, tx: -1455, ty: 830, count: 5, block: new Uint8Array([9]) },
    ]);
    const dir = await readTileDirectory(new Blob([bytes]));
    expect(dir).toHaveLength(2);
    expect(dir[1]).toMatchObject({ level: 2, tx: -1455, ty: 830, count: 5, length: 1 });
    expect(bytes.slice(dir[0]?.offset ?? 0, (dir[0]?.offset ?? 0) + 3)).toEqual(block);
  });
  test("meta is checked", () => {
    expect(() => parseBusinessesMeta({ states: [] })).toThrow();
    expect(
      parseBusinessesMeta({
        tiles: "t",
        states: ["CT"],
        coverage: { CT: [1995, 2001] },
        headings6: {},
        headings4: {},
      }).coverage.CT,
    ).toEqual([1995]);
  });
});
