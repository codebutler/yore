import { expect, test } from "bun:test";
import { blueprintLines } from "./blueprint.ts";

test("the blueprint has a line on every cell edge inside the desktop", () => {
  const { xs, ys } = blueprintLines(35, 20);
  expect(xs).toEqual([0, 10, 20, 30]);
  expect(ys).toEqual([0, 10]);
});
