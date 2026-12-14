import { describe, expect, test } from "bun:test";
import {
  YEAR_MAX,
  YEAR_MIN,
  choiceFromEdition,
  choiceLabel,
  defaultChoice,
  editionInEffect,
  parseChoice,
  shownEdition,
  statusText,
} from "./map-choice.ts";

/** Every catalog edition counts as published. */
const ALL = (): boolean => true;

describe("map choice", () => {
  test("the default is the built-in highways on the latest edition's year", () => {
    expect(defaultChoice()).toEqual({ map: "base", year: 2026 });
  });

  test("the edition in effect is the latest catalog edition at or before the year", () => {
    expect(editionInEffect({ map: "year", year: 1993 }, ALL)).toBe("atlas-1992");
    expect(editionInEffect({ map: "year", year: 1992 }, ALL)).toBe("atlas-1992");
    expect(editionInEffect({ map: "year", year: 1991 }, ALL)).toBe("atlas-1990");
    expect(editionInEffect({ map: "year", year: 1990 }, ALL)).toBe("atlas-1990");
    // The 1980 city maps stand in for every year before 1990.
    expect(editionInEffect({ map: "year", year: 1989 }, ALL)).toBe("atlas-1980");
    expect(editionInEffect({ map: "year", year: 1980 }, ALL)).toBe("atlas-1980");
    expect(editionInEffect({ map: "year", year: 1979 }, ALL)).toBeNull();
    expect(editionInEffect({ map: "year", year: YEAR_MIN }, ALL)).toBeNull();
    expect(editionInEffect({ map: "year", year: 2026 }, ALL)).toBe("atlas-2026");
    expect(editionInEffect({ map: "year", year: 2025 }, ALL)).toBe("atlas-2025");
    expect(editionInEffect({ map: "year", year: 2019 }, ALL)).toBe("atlas-2019");
    expect(editionInEffect({ map: "year", year: 2009 }, ALL)).toBe("atlas-2009");
    expect(editionInEffect({ map: "year", year: 2006 }, ALL)).toBe("atlas-2006");
    expect(editionInEffect({ map: "year", year: 2004 }, ALL)).toBe("atlas-2004");
    expect(editionInEffect({ map: "year", year: 2001 }, ALL)).toBe("atlas-2001");
    expect(editionInEffect({ map: "year", year: 1996 }, ALL)).toBe("atlas-1996");
    expect(editionInEffect({ map: "base", year: 1850 }, ALL)).toBe("base");
    expect(editionInEffect({ map: "detailed", year: 1850 }, ALL)).toBe("atlas-data");
  });

  test("an unpublished edition never takes effect", () => {
    const published = (id: string) => id !== "atlas-2000" && id !== "atlas-2001";
    expect(editionInEffect({ map: "year", year: 2001 }, published)).toBe("atlas-1999");
    // Even a disc that reads as current is not shown while its row is unpublished.
    expect(shownEdition({ map: "year", year: 2001 }, () => true, published)).toBe("atlas-1999");
  });

  test("the shown map is the latest current edition at or before the year, never newer", () => {
    // An older installed edition is shown when the year's own is not here.
    expect(shownEdition({ map: "year", year: 2001 }, (id) => id === "atlas-1992", ALL)).toBe(
      "atlas-1992",
    );
    expect(shownEdition({ map: "year", year: 2001 }, (id) => id === "atlas-2000", ALL)).toBe(
      "atlas-2000",
    );
    // A newer one never is.
    expect(shownEdition({ map: "year", year: 1995 }, (id) => id === "atlas-2006", ALL)).toBe(
      "none",
    );
    // Nothing installed at or before the year: no roads.
    expect(shownEdition({ map: "year", year: 2001 }, () => false, ALL)).toBe("none");
    // Before the first edition: no roads, whatever is installed.
    expect(shownEdition({ map: "year", year: 1979 }, () => true, ALL)).toBe("none");
    expect(shownEdition({ map: "year", year: 1989 }, () => true, ALL)).toBe("atlas-1980");
    expect(shownEdition({ map: "year", year: 1991 }, () => true, ALL)).toBe("atlas-1990");
    expect(shownEdition({ map: "year", year: YEAR_MIN }, () => true, ALL)).toBe("none");
  });

  test("a stale disc is skipped (it would open Setup)", () => {
    // `current` is false for a stale disc: 2000 installed but stale, 1992 current.
    const current = (id: string) => id === "atlas-1992";
    expect(shownEdition({ map: "year", year: 2001 }, current, ALL)).toBe("atlas-1992");
  });

  test("Detailed falls back to the built-in highways; base is always base", () => {
    expect(shownEdition({ map: "detailed", year: 2006 }, () => false, ALL)).toBe("base");
    expect(shownEdition({ map: "detailed", year: 2006 }, () => true, ALL)).toBe("atlas-data");
    expect(shownEdition({ map: "base", year: 1850 }, () => false, ALL)).toBe("base");
  });

  test("an edition id reads as its choice", () => {
    expect(choiceFromEdition("atlas-1992", 2006)).toEqual({ map: "year", year: 1992 });
    expect(choiceFromEdition("atlas-data", 2000)).toEqual({ map: "detailed", year: 2000 });
    expect(choiceFromEdition("base", 2000)).toEqual({ map: "base", year: 2000 });
    expect(choiceFromEdition("atlas-2049", 2006)).toEqual({ map: "base", year: 2006 });
    expect(choiceFromEdition("none", 2006)).toEqual({ map: "base", year: 2006 });
  });

  test("a stored choice is parsed safely", () => {
    expect(parseChoice({ map: "year", year: 1700 })).toEqual({ map: "year", year: YEAR_MIN });
    expect(parseChoice({ map: "year", year: 9999 })).toEqual({ map: "year", year: YEAR_MAX });
    expect(parseChoice({ map: "detailed", year: 2000 })).toEqual({ map: "detailed", year: 2000 });
    for (const bad of [
      null,
      "year",
      [],
      { map: "year" },
      { map: "year", year: 1992.5 },
      { map: "year", year: "1992" },
      { map: "year", year: Number.NaN },
      { map: "atlas-1992", year: 1992 },
    ])
      expect(parseChoice(bad)).toBeNull();
  });

  test("a year-only change is labelled Year, anything else Map", () => {
    expect(choiceLabel({ map: "year", year: 1992 }, { map: "year", year: 1993 })).toBe("Year");
    expect(choiceLabel({ map: "year", year: 1992 }, { map: "base", year: 1992 })).toBe("Map");
    expect(choiceLabel({ map: "base", year: 1992 }, { map: "year", year: 1992 })).toBe("Map");
    expect(choiceLabel({ map: "base", year: 1992 }, { map: "detailed", year: 1992 })).toBe("Map");
  });

  test("the status line says what the map is", () => {
    expect(statusText({ map: "base", year: 2006 }, "base", ALL)).toBe("Edition: Built-in");
    expect(statusText({ map: "detailed", year: 2006 }, "atlas-data", ALL)).toBe(
      "Edition: Detailed",
    );
    expect(statusText({ map: "year", year: 1993 }, "atlas-1992", ALL)).toBe(
      "Edition: 1992 Edition",
    );
    // An older installed edition standing in for the year's own says so.
    expect(statusText({ map: "year", year: 2001 }, "atlas-1992", ALL)).toBe(
      "Edition: 1992 (for 2001)",
    );
    expect(statusText({ map: "detailed", year: 2006 }, "base", ALL)).toBe(
      "Edition: Detailed (not installed)",
    );
    expect(statusText({ map: "year", year: 2001 }, "none", ALL)).toBe(
      "Edition: 2001 Edition (not installed)",
    );
    expect(statusText({ map: "year", year: 1985 }, "none", ALL)).toBe(
      "Edition: 1980 Edition (not installed)",
    );
    expect(statusText({ map: "year", year: 1979 }, "none", ALL)).toBe(
      "Edition: no road map (1979)",
    );
  });
});
