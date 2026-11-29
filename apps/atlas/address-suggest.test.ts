import { describe, expect, test } from "bun:test";
import { parseSuggestQuery, streetMatchers } from "./address-suggest.ts";

describe("parseSuggestQuery", () => {
  test("a number, a street begun, and a town or state after the comma", () => {
    expect(parseSuggestQuery("199 cow")).toEqual({ number: 199, street: "COW" });
    expect(parseSuggestQuery("cow hill, clin")).toEqual({
      number: null,
      street: "COW HILL",
      town: "CLIN",
    });
    expect(parseSuggestQuery("199 Cow Hill Rd, Clinton, CT 06413")).toEqual({
      number: 199,
      street: "COW HILL RD",
      town: "CLINTON",
      state: "CT",
      zip: "06413",
    });
    expect(parseSuggestQuery("12 main, clinton ct")).toEqual({
      number: 12,
      street: "MAIN",
      town: "CLINTON",
      state: "CT",
    });
    expect(parseSuggestQuery("12 main, ct")).toMatchObject({ state: "CT" });
    // A spelled-out state alone is a town ("Washington").
    expect(parseSuggestQuery("12 main, washington")).toMatchObject({ town: "WASHINGTON" });
    expect(parseSuggestQuery("12 1/2 main")).toEqual({ number: 12, street: "MAIN" });
  });

  test("too little street, or a number alone, is nothing yet", () => {
    for (const q of ["", "1", "199", "199 co", "co", "199 1/2", "12 34", "41.28, -72.53"])
      expect(parseSuggestQuery(q)).toBeNull();
  });
});

describe("streetMatchers", () => {
  test("the words as a core's start, and a trailing type or directional, whole or begun", () => {
    const begun = streetMatchers("COW HILL R");
    expect(begun).toContainEqual({ core: "COW HILL R", prefix: true });
    expect(begun).toContainEqual({ core: "COW HILL", prefix: false, type: "R", typePrefix: true });
    expect(streetMatchers("COW HILL ROAD")).toContainEqual({
      core: "COW HILL",
      prefix: false,
      type: "RD",
    });
    expect(streetMatchers("N MAIN")).toContainEqual({ dirp: "N", core: "MAIN", prefix: true });
    expect(streetMatchers("MAIN ST N")).toContainEqual({
      core: "MAIN ST",
      prefix: false,
      dirs: "N",
    });
    expect(streetMatchers("FIRST AVE")).toContainEqual({ core: "1ST", prefix: false, type: "AVE" });
    expect(streetMatchers("FIRST")).toContainEqual({ core: "1ST", prefix: true });
  });

  test("a numbered route as each way it is filed", () => {
    const cores = streetMatchers("ROUTE 81").map((m) => m.core);
    for (const c of ["ROUTE 81", "STATE HWY 81", "US HWY 81"]) expect(cores).toContain(c);
  });
});
