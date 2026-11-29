import { required as requiredFixtureValue } from "./testing/required.ts";
// Fuzzy matching (./fuzzy.ts): what matches, and in what order.

import { describe, expect, test } from "bun:test";
import { fuzzyFilter, fuzzyMatch } from "./fuzzy.ts";

describe("fuzzyMatch", () => {
  test("a subsequence matches, case ignored; anything else does not", () => {
    expect(fuzzyMatch("nh", "newHandler")?.marks).toEqual([0, 3]);
    expect(fuzzyMatch("NEWH", "newHandler")?.marks).toEqual([0, 1, 2, 3]);
    expect(fuzzyMatch("xyz", "newHandler")).toBeNull();
    expect(fuzzyMatch("", "anything")).toEqual({ score: 0, marks: [] });
  });

  test("word starts beat characters inside words", () => {
    expect(
      requiredFixtureValue(
        fuzzyMatch("bc", "button_Click"),
        'word starts beat characters inside words requires fuzzyMatch("bc", "button_Click")',
      ).marks,
    ).toEqual([0, 7]);
    expect(
      requiredFixtureValue(
        fuzzyMatch("gtd", "getThemeData"),
        'word starts beat characters inside words requires fuzzyMatch("gtd", "getThemeData")',
      ).marks,
    ).toEqual([0, 3, 8]);
  });

  test("a query found as a run marks that run", () => {
    expect(
      requiredFixtureValue(
        fuzzyMatch("dancer", "EoS+Phat Fractical_dancer_v2d"),
        'a query found as a run marks that run requires fuzzyMatch("dancer", "EoS+Phat Fractical_dancer_v2d")',
      ).marks,
    ).toEqual([19, 20, 21, 22, 23, 24]);
    // The run at a word start, not an earlier one inside a word.
    expect(
      requiredFixtureValue(
        fuzzyMatch("cat", "concatenate cat"),
        'a query found as a run marks that run requires fuzzyMatch("cat", "concatenate cat")',
      ).marks,
    ).toEqual([12, 13, 14]);
  });
});

describe("fuzzyFilter", () => {
  const names = ["names_DblClick", "nameText", "Form_Load", "newGame", "renameNotes", "name"];
  const order = (q: string) => fuzzyFilter(q, names, (n) => n).map((r) => r.item);

  test("an exact name first, then word-start matches, then the rest", () => {
    expect(order("name")[0]).toBe("name");
    expect(order("ng")[0]).toBe("newGame");
    expect(order("fl")).toEqual(["Form_Load"]);
    expect(order("ndc")[0]).toBe("names_DblClick");
  });

  test("a query typed as a run ranks above letters scattered on word starts", () => {
    const presets = [
      "dumpling antler melon sage - cex round up ready money",
      "fiShbRaiN - witchcraft (ritual dance remix)",
      "EoS+Phat Fractical_dancer_v2d",
    ];
    expect(fuzzyFilter("dancer", presets, (n) => n)[0].item).toBe("EoS+Phat Fractical_dancer_v2d");
  });

  test("an empty query keeps every item in order", () => {
    expect(order("")).toEqual(names);
  });
});
