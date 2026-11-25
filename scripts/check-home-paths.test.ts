import { expect, test } from "bun:test";
import { findHomePaths } from "./check-home-paths.mjs";

test("every quoted /Home literal is reported with its line, comments included", () => {
  const source = [
    'const a = "/Home/Documents";',
    'const b = folder("documents");',
    "// see `/Home/Trash`",
  ].join("\n");
  expect(findHomePaths(source).map((hit) => hit.line)).toEqual([1, 3]);
});

test("a path built from a named folder passes", () => {
  expect(findHomePaths('const p = `${folder("home")}/x`;')).toEqual([]);
});

test("two hits on one line are one report", () => {
  expect(findHomePaths("copy('/Home/a', '/Home/b');")).toHaveLength(1);
});
