import { describe, expect, test } from "bun:test";
import { parentDirs } from "./paths.ts";

describe("parentDirs", () => {
  test("nested", () => {
    expect(parentDirs("A/B/C.TXT")).toEqual(["A", "A/B"]);
  });
  test("top-level file", () => {
    expect(parentDirs("C.TXT")).toEqual([]);
  });
  test("empty", () => {
    expect(parentDirs("")).toEqual([]);
  });
});
