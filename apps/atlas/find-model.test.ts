import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { countLine, findRows, firstHit, goToTarget, moveSelection } from "./find-model.ts";
import type { Hit, SearchResult } from "./search-index.ts";

const hit = (id: string): Hit => ({ id, label: id, detail: "", marks: [], lon: 1, lat: 2 });
const result: SearchResult = {
  total: 3,
  groups: [
    { kind: "cities", items: [hit("a"), hit("b")] },
    { kind: "highways", items: [hit("c")] },
  ],
};

test("rows carry a header per group", () => {
  const rows = findRows(result);
  expect(rows.map((r) => r.id)).toEqual(["hdr:cities", "a", "b", "hdr:highways", "c"]);
  expect(requiredFixtureValue(rows[0], "expected rows[0]").label).toBe("Cities");
  expect(firstHit(rows)).toBe("a");
});

test("selection skips headers and clamps", () => {
  const rows = findRows(result);
  expect(moveSelection(rows, "a", 1)).toBe("b");
  expect(moveSelection(rows, "b", 1)).toBe("c");
  expect(moveSelection(rows, "c", 1)).toBe("c");
  expect(moveSelection(rows, "a", -1)).toBe("a");
  expect(moveSelection(rows, null, 1)).toBe("a");
  expect(moveSelection([], null, 1)).toBeNull();
});

test("go to uses the selection, else the first hit", () => {
  const rows = findRows(result);
  expect(goToTarget(rows, "c")?.id).toBe("c");
  expect(goToTarget(rows, null)?.id).toBe("a");
  expect(goToTarget(rows, "hdr:cities")?.id).toBe("a");
  expect(goToTarget([], null)).toBeNull();
});

test("count line", () => {
  expect(countLine(0)).toBe("No matches");
  expect(countLine(1)).toBe("1 match · Enter goes to the first");
  expect(countLine(7)).toBe("7 matches · Enter goes to the first");
});
