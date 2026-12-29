import { expect, test } from "bun:test";
import { freeId, readItems } from "./items.ts";

test("what was written down is read as far as it is a game", () => {
  const game = { id: "keen", name: "Keen", place: "/k", menu: true, values: { speed: "max" } };
  const text = JSON.stringify([
    game,
    { ...game, id: "" },
    null,
    { ...game, id: "b", values: { a: {} } },
  ]);
  expect(readItems(text)).toEqual([game, { ...game, id: "b", values: {} }]);
  expect(readItems("{")).toEqual([]);
  expect(readItems(null)).toEqual([]);
});

test("each game has an id of its own, whatever it is called", () => {
  expect(freeId("Major Stryker 1.4", [])).toBe("major-stryker-1-4");
  expect(freeId("Keen", ["keen", "keen-2"])).toBe("keen-3");
  expect(freeId("大航海", [])).toBe("game");
});
