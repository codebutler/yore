import { describe, test, expect } from "bun:test";
import { diffLines, collapseContext } from "./diff.ts";

describe("diffLines", () => {
  test("identical text is all same", () => {
    expect(diffLines("a\nb", "a\nb")).toEqual([
      { kind: "same", text: "a" },
      { kind: "same", text: "b" },
    ]);
  });

  test("pure insertion", () => {
    expect(diffLines("a\nc", "a\nb\nc")).toEqual([
      { kind: "same", text: "a" },
      { kind: "add", text: "b" },
      { kind: "same", text: "c" },
    ]);
  });

  test("pure deletion", () => {
    expect(diffLines("a\nb\nc", "a\nc")).toEqual([
      { kind: "same", text: "a" },
      { kind: "del", text: "b" },
      { kind: "same", text: "c" },
    ]);
  });

  test("replacement is del + add", () => {
    const d = diffLines("a\nold\nz", "a\nnew\nz");
    expect(d).toEqual([
      { kind: "same", text: "a" },
      { kind: "del", text: "old" },
      { kind: "add", text: "new" },
      { kind: "same", text: "z" },
    ]);
  });

  test("empty vs content", () => {
    // "" splits to [""] — the empty line is replaced by the new lines.
    const d = diffLines("", "x\ny");
    expect(d.filter((l) => l.kind === "add").map((l) => l.text)).toEqual(["x", "y"]);
    expect(d.filter((l) => l.kind === "same")).toEqual([]);
  });

  test("multi-hunk edits keep surrounding context as same", () => {
    const prev = "1\n2\n3\n4\n5\n6\n7";
    const next = "1\nTWO\n3\n4\n5\nSIX\n7";
    const d = diffLines(prev, next);
    expect(d.filter((l) => l.kind === "same").map((l) => l.text)).toEqual([
      "1",
      "3",
      "4",
      "5",
      "7",
    ]);
    expect(d.filter((l) => l.kind === "del").map((l) => l.text)).toEqual(["2", "6"]);
    expect(d.filter((l) => l.kind === "add").map((l) => l.text)).toEqual(["TWO", "SIX"]);
  });

  test("changed region over maxLines returns null", () => {
    const prev = Array.from({ length: 50 }, (_, i) => "p" + String(i)).join("\n");
    const next = Array.from({ length: 50 }, (_, i) => "n" + String(i)).join("\n");
    expect(diffLines(prev, next, { maxLines: 10 })).toBeNull();
    expect(diffLines(prev, next, { maxLines: 100 })).not.toBeNull();
  });

  test("long common prefix/suffix doesn't count against maxLines", () => {
    const pad = Array.from({ length: 500 }, (_, i) => "line " + String(i)).join("\n");
    const prev = pad + "\nold\n" + pad;
    const next = pad + "\nnew\n" + pad;
    const d = diffLines(prev, next, { maxLines: 5 });
    expect(d).not.toBeNull();
    expect(d.filter((l) => l.kind !== "same")).toEqual([
      { kind: "del", text: "old" },
      { kind: "add", text: "new" },
    ]);
  });
});

describe("collapseContext", () => {
  test("keeps context lines around changes and skips the rest", () => {
    const diff = [
      { kind: "same", text: "1" },
      { kind: "same", text: "2" },
      { kind: "same", text: "3" },
      { kind: "del", text: "4" },
      { kind: "same", text: "5" },
      { kind: "same", text: "6" },
      { kind: "same", text: "7" },
      { kind: "same", text: "8" },
    ];
    expect(collapseContext(diff, { context: 1 })).toEqual([
      { kind: "skip", count: 2 },
      { kind: "same", text: "3" },
      { kind: "del", text: "4" },
      { kind: "same", text: "5" },
      { kind: "skip", count: 3 },
    ]);
  });

  test("all-same diff collapses to one skip", () => {
    const diff = [
      { kind: "same", text: "a" },
      { kind: "same", text: "b" },
    ];
    expect(collapseContext(diff)).toEqual([{ kind: "skip", count: 2 }]);
  });

  test("null passes through", () => {
    expect(collapseContext(null)).toBeNull();
  });
});
