import { describe, expect, test } from "bun:test";
import {
  dragEndSteps,
  dragMoveSteps,
  pastThreshold,
  takes,
  targetAt,
  type DropCandidate,
} from "./drag-rules.ts";

const box = (left: number, top: number, width: number, height: number) => ({
  left,
  top,
  width,
  height,
});

describe("drag rules", () => {
  test("a press drags once it moves past the threshold", () => {
    expect(pastThreshold({ x: 0, y: 0 }, { x: 3, y: 0 })).toBe(false);
    expect(pastThreshold({ x: 0, y: 0 }, { x: 3, y: 3 })).toBe(true);
  });

  test("a filter takes its kind; any takes both", () => {
    expect(takes("any", "files")).toBe(true);
    expect(takes("widgets", "widgets")).toBe(true);
    expect(takes("widgets", "files")).toBe(false);
    expect(takes("files", "widgets")).toBe(false);
  });

  test("the innermost candidate under the point: deepest, then topmost sibling", () => {
    const candidates: DropCandidate<string>[] = [
      { target: "form", rect: box(0, 0, 400, 300), path: [] },
      { target: "group", rect: box(10, 10, 200, 200), path: [0] },
      { target: "list", rect: box(20, 20, 100, 100), path: [0, 1] },
      { target: "note", rect: box(100, 100, 100, 100), path: [2] },
    ];
    expect(targetAt(candidates, 50, 50)).toBe("list");
    expect(targetAt(candidates, 150, 50)).toBe("group");
    // Over both the group's list and the later sibling note: the note paints on top.
    expect(targetAt(candidates, 110, 110)).toBe("note");
    expect(targetAt(candidates, 350, 250)).toBe("form");
    expect(targetAt(candidates, 500, 50)).toBeNull();
  });

  test("moves raise leave/enter on a change and over within one target", () => {
    expect(dragMoveSteps<string>(null, "a")).toEqual([
      { event: "DragOver", target: "a", state: "enter" },
    ]);
    expect(dragMoveSteps("a", "a")).toEqual([{ event: "DragOver", target: "a", state: "over" }]);
    expect(dragMoveSteps("a", "b")).toEqual([
      { event: "DragOver", target: "a", state: "leave" },
      { event: "DragOver", target: "b", state: "enter" },
    ]);
    expect(dragMoveSteps<string>("a", null)).toEqual([
      { event: "DragOver", target: "a", state: "leave" },
    ]);
    expect(dragMoveSteps<string>(null, null)).toEqual([]);
  });

  test("the end drops on the target, or leaves it when cancelled", () => {
    expect(dragEndSteps("a", true)).toEqual([{ event: "Drop", target: "a" }]);
    expect(dragEndSteps("a", false)).toEqual([{ event: "DragOver", target: "a", state: "leave" }]);
    expect(dragEndSteps<string>(null, true)).toEqual([]);
  });
});
