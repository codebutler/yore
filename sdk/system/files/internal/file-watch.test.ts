import { expect, test } from "bun:test";
import { hears } from "./file-watch.ts";

test("a watch hears of all that is in its folder", () => {
  const watch = { prefix: "/Home/Docs", itemsOnly: false };
  expect(hears(watch, "/Home/Docs/Trip/plan.txt")).toBe(true);
  expect(hears(watch, "/Home/Music")).toBe(false);
});

test("a watch of a folder's items hears of them, of the folder and of what it is in", () => {
  const watch = { prefix: "/Home/Docs", itemsOnly: true };
  for (const path of ["/Home/Docs", "/Home/Docs/plan.txt", "/Home", "/"])
    expect([path, hears(watch, path)]).toEqual([path, true]);
  for (const path of ["/Home/Docs/Trip/plan.txt", "/Home/Docs 2", "/Home/Music", "/Hom"])
    expect([path, hears(watch, path)]).toEqual([path, false]);
});

test("the top has items too", () => {
  const watch = { prefix: "/", itemsOnly: true };
  expect(hears(watch, "/Home")).toBe(true);
  expect(hears(watch, "/Home/Docs")).toBe(false);
});
