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
    expect(fuzzyMatch("bc", "button_Click")!.marks).toEqual([0, 7]);
    expect(fuzzyMatch("gtd", "getThemeData")!.marks).toEqual([0, 3, 8]);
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

  test("an empty query keeps every item in order", () => {
    expect(order("")).toEqual(names);
  });
});
