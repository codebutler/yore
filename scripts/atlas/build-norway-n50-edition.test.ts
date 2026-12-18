import { describe, expect, test } from "bun:test";
import { drawClass, routeNames } from "./build-norway-n50-edition.ts";

describe("build-norway-n50-edition", () => {
  test("maps Kartverket N50 VEGTYPE and VEGKLASSE to Atlas draw classes", () => {
    expect(drawClass("E", "V")).toBe("P");
    expect(drawClass("R", "MA")).toBe("P");
    expect(drawClass("R", "MB")).toBe("P");
    expect(drawClass("R", "V")).toBe("S");
    expect(drawClass("F", "V")).toBe("A");
    expect(drawClass("K", "V")).toBe("L");
    expect(drawClass("P", "Udefinert")).toBe("O");
  });

  test("formats European, national and county route numbers", () => {
    expect(routeNames("E", "6")).toEqual(["E6"]);
    expect(routeNames("R", "13")).toEqual(["Rv 13"]);
    expect(routeNames("F", "365")).toEqual(["Fv 365"]);
    expect(routeNames("K", "10")).toEqual([]);
    expect(routeNames("E", "")).toEqual([]);
    expect(routeNames("E", undefined)).toEqual([]);
  });
});
