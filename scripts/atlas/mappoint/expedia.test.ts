import { describe, expect, test } from "bun:test";
import { MadError } from "./mad.ts";
import { expediaRoadCode, labelFeature, rangeAt } from "./expedia.ts";

describe("Expedia 98 road categories", () => {
  // The 21 road categories Expedia Streets 98's GeoObjGrid names (spec § 5.5).
  const table: [string, string][] = [
    ["US Interstates of the World", "EXP-P"],
    ["US Interstate 3 Digit", "EXP-P"],
    ["US Turnpikes", "EXP-P"],
    ["US Other - primary road with limited access", "EXP-P"],
    ["US State Highway - primary road with limited access", "EXP-P"],
    ["US highway - primary road with limited access", "EXP-P"],
    ["US County Road - primary road with limited access", "EXP-P"],
    ["US Other - primary road without limited access", "EXP-S"],
    ["US State Highway - primary road without limited access", "EXP-S"],
    ["US Highway - primary road without limited access", "EXP-S"],
    ["US County road - primary road without limited access", "EXP-S"],
    ["US Other - major road", "EXP-A"],
    ["US State Highway - major road", "EXP-A"],
    ["US Highway - major road", "EXP-A"],
    ["US County Road - major road", "EXP-A"],
    ["US Other - minor road", "EXP"],
    ["US State Highway - minor road", "EXP"],
    ["US Highway - minor road", "EXP"],
    ["US County Road - minor road", "EXP"],
    ["US Minor Local Roads of the World", "EXP"],
    ["US Other Roads of the World", "EXP"],
  ];
  test("each category's draw code", () => {
    for (const [name, code] of table)
      expect(expediaRoadCode(`{RESERVED}Anonymous Road - ${name}`)).toBe(code);
  });
  test("a name that is no road, or a category the table does not know, throws", () => {
    expect(() => expediaRoadCode("{RESERVED}Anonymous World Rivers")).toThrow(MadError);
    expect(() => expediaRoadCode("{RESERVED}Anonymous Road - US Bike Paths")).toThrow(MadError);
  });
  test("a label's words: prefix nibble, type byte, suffix nibble", () => {
    const words = ["", "N", "NE", "E", "SE", "S", "SW", "W", "NW", "", "Aly", "Ave"];
    expect(labelFeature(words, { text: "Main", a: 11, b: 0x10 })).toEqual({
      dirp: "N",
      name: "Main",
      type: "Ave",
      dirs: "",
    });
  });
});

describe("a piece cut from an address run", () => {
  test("its numbers: interpolated, rounded, the side's parity kept", () => {
    expect(rangeAt(100, 198, 0)).toBe(100);
    expect(rangeAt(100, 198, 1)).toBe(198);
    // 149 is on the other side: one down, to 148.
    expect(rangeAt(100, 198, 0.5)).toBe(148);
    // 101 + 98 × 0.3 = 130.4: rounded to 130, then onto the odd side.
    expect(rangeAt(101, 199, 0.3) % 2).toBe(1);
    expect(rangeAt(198, 100, 0.25)).toBe(174);
    // Ends of mixed parity: plain rounding, never below the range.
    expect(rangeAt(1, 0, 1)).toBe(0);
    expect(rangeAt(0, 7, 0.5)).toBe(4);
  });
});
