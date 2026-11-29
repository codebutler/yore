import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import {
  dirRows,
  fileRows,
  joinPath,
  matchesPattern,
  normalizePath,
  parentPath,
} from "./file-rows.ts";

describe("files-model", () => {
  test("paths", () => {
    expect(normalizePath("/Home//Documents/./x/..")).toBe("/Home/Documents");
    expect(joinPath("/Home", "Documents")).toBe("/Home/Documents");
    expect(parentPath("/Home/Documents")).toBe("/Home");
    expect(parentPath("/Home")).toBe("/");
    expect(parentPath("/")).toBe("/");
  });

  test("VB6 patterns", () => {
    expect(matchesPattern("a.TXT", "*.txt")).toBe(true);
    expect(matchesPattern("a.md", "*.txt;*.md")).toBe(true);
    expect(matchesPattern("a.png", "*.txt;*.md")).toBe(false);
    expect(matchesPattern("anything", "*.*")).toBe(true);
    expect(matchesPattern("ab.c", "a?.c")).toBe(true);
    expect(matchesPattern("a(1).c", "a(1).c")).toBe(true);
  });

  test("rows", () => {
    const entries = [
      { name: "b.txt" },
      { name: "Pics", type: "folder" },
      { name: "a.txt" },
      { name: "c.md" },
      { name: "Apps", type: "folder" },
    ];
    expect(fileRows(entries, "*.txt")).toEqual(["a.txt", "b.txt"]);
    expect(dirRows("/Home/Documents", entries).map((r) => [r.label, r.depth, r.current])).toEqual([
      ["/", 0, false],
      ["Home", 1, false],
      ["Documents", 2, true],
      ["Apps", 3, false],
      ["Pics", 3, false],
    ]);
    expect(
      requiredFixtureValue(
        dirRows("/Home/Documents", entries).at(-1),
        'rows requires dirRows("/Home/Documents", entries).at(-1)',
      ).path,
    ).toBe("/Home/Documents/Pics");
  });
});
