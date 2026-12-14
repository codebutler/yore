// A year with more than one map (1997: Expedia streets, NHPN highways).
import { describe, expect, test } from "bun:test";
import {
  ALTERNATE_EDITIONS,
  EXPEDIA_1997,
  editionById,
  editionDescription,
  yearMaps,
} from "./catalog.ts";
import {
  choiceFromEdition,
  editionInEffect,
  parseChoice,
  shownEdition,
  type MapChoice,
} from "./map-choice.ts";
import { choiceOfValue, mapEntries, mapValue } from "./map-picker.ts";
import { drawClass, isExpediaCode } from "./tiger/classes.ts";

const all = () => true;
const y1997: MapChoice = { map: "year", year: 1997 };
const nhpn: MapChoice = { map: "year", year: 1997, edition: "atlas-1997" };

describe("a year's alternate maps", () => {
  test("1997's maps: the Expedia streets by default, the NHPN highways second", () => {
    expect(yearMaps(1997).map((e) => e.id)).toEqual([
      "atlas-1997-streets",
      "atlas-1997",
      "atlas-1997-trip",
    ]);
    expect(yearMaps(1999).map((e) => e.id)).toEqual(["atlas-1999"]);
    expect(yearMaps(1993)).toEqual([]);
    expect(ALTERNATE_EDITIONS.map((e) => e.mapLabel)).toEqual([
      "1997 Highways (NHPN)",
      "1997 Highways (Trip Planner)",
      "2004 Streets (Streets & Trips)",
    ]);
    expect(EXPEDIA_1997).toMatchObject({
      routable: false,
      addresses: true,
      publisher: "Microsoft",
    });
    expect(EXPEDIA_1997.noDirections).not.toBeNull();
    expect(editionById("atlas-1997")?.routable).toBe(true);
    expect(editionDescription(EXPEDIA_1997)).toContain("not Census");
  });

  test("2004 defaults to TIGER/Line and falls back to Streets & Trips when TIGER is unpublished", () => {
    expect(yearMaps(2004).map((e) => e.id)).toEqual(["atlas-2004", "atlas-2004-streets"]);
    const choice = { map: "year", year: 2004 } as const;
    expect(editionInEffect(choice, () => true)).toBe("atlas-2004");
    expect(editionInEffect(choice, (id) => id === "atlas-2004-streets")).toBe("atlas-2004-streets");
  });

  test("the default map is in effect unless the choice names the alternate", () => {
    expect(editionInEffect(y1997, all)).toBe("atlas-1997-streets");
    expect(editionInEffect(nhpn, all)).toBe("atlas-1997");
    // 1998's own map is NHPN 1998; a year with no map falls back to the default before it.
    expect(editionInEffect({ map: "year", year: 1997.0 + 0, edition: "atlas-1999" }, all)).toBe(
      "atlas-1997-streets",
    );
    expect(shownEdition(nhpn, (id) => id === "atlas-1997", all)).toBe("atlas-1997");
    expect(shownEdition(nhpn, () => false, all)).toBe("none");
    // An unpublished alternate falls back to the year's default.
    expect(editionInEffect(nhpn, (id) => id !== "atlas-1997")).toBe("atlas-1997-streets");
  });

  test("the alternate stands in for an unpublished or missing default before an earlier year", () => {
    const notStreets = (id: string) => id !== "atlas-1997-streets";
    // Default unpublished: 1997 is NHPN, not 1995.
    expect(editionInEffect(y1997, notStreets)).toBe("atlas-1997");
    // Default published but not installed, NHPN installed: the map shows NHPN.
    expect(shownEdition(y1997, (id) => id === "atlas-1997", all)).toBe("atlas-1997");
    // Neither installed: an older installed edition stands in, as for any year.
    expect(shownEdition(y1997, (id) => id === "atlas-1995", all)).toBe("atlas-1995");
    // A later year with no map of its own (1993) reaches back to 1992, not 1990.
    expect(editionInEffect({ map: "year", year: 1993 }, all)).toBe("atlas-1992");
  });

  test("stored choices keep a valid alternate and drop anything else", () => {
    expect(parseChoice({ map: "year", year: 1997, edition: "atlas-1997" })).toEqual(nhpn);
    expect(parseChoice({ map: "year", year: 1997, edition: "atlas-1997-streets" })).toEqual(y1997);
    expect(parseChoice({ map: "year", year: 1999, edition: "atlas-1997" })).toEqual({
      map: "year",
      year: 1999,
    });
    expect(choiceFromEdition("atlas-1997", 2000)).toEqual(nhpn);
    expect(choiceFromEdition("atlas-1997-streets", 2000)).toEqual(y1997);
  });

  test("the Map drop-down lists both 1997 maps by label, and its values round-trip", () => {
    const rows = mapEntries(y1997, () => null).filter(
      (r): r is { value: string; label: string } => "value" in r,
    );
    const i = rows.findIndex((r) => r.value === "y:1997");
    expect(rows.slice(i, i + 3).map((r) => [r.value, r.label])).toEqual([
      ["y:1997", "1997 Streets (Expedia)"],
      ["y:1997:atlas-1997", "1997 Highways (NHPN)"],
      ["y:1997:atlas-1997-trip", "1997 Highways (Trip Planner)"],
    ]);
    expect(mapValue(nhpn)).toBe("y:1997:atlas-1997");
    expect(choiceOfValue("y:1997:atlas-1997", 2000)).toEqual(nhpn);
    expect(choiceOfValue("y:1997", 2000)).toEqual(y1997);
    expect(choiceOfValue("y:1999:atlas-1997", 2000)).toEqual({ map: "year", year: 1999 });
  });

  test("Expedia's class codes draw, never route", () => {
    expect(isExpediaCode("EXP-P")).toBe(true);
    expect(drawClass(null, "EXP-P")).toBe("P");
    expect(drawClass(null, "EXP-S")).toBe("S");
    expect(drawClass(null, "EXP-A")).toBe("A");
    expect(drawClass(null, "EXP")).toBe("L");
  });
});
