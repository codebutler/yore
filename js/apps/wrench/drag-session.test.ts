import { describe, expect, test } from "bun:test";
import {
  dragBeginSteps,
  dragEndSteps,
  dragMoveSteps,
  dragSourceOf,
  dropTargetOf,
  ghostOrigin,
  pastThreshold,
  pointerDragAction,
} from "./drag-session.ts";

describe("DragOver / Drop steps", () => {
  test("a drag that starts over a target enters it; over nothing, no event", () => {
    expect(dragBeginSteps("c_1")).toEqual([{ event: "DragOver", target: "c_1", state: "enter" }]);
    expect(dragBeginSteps("")).toEqual([{ event: "DragOver", target: "", state: "enter" }]);
    expect(dragBeginSteps(null)).toEqual([]);
  });

  test("moving within one target is over; crossing leaves the old, then enters the new", () => {
    expect(dragMoveSteps("c_1", "c_1")).toEqual([
      { event: "DragOver", target: "c_1", state: "over" },
    ]);
    expect(dragMoveSteps("c_1", "")).toEqual([
      { event: "DragOver", target: "c_1", state: "leave" },
      { event: "DragOver", target: "", state: "enter" },
    ]);
    expect(dragMoveSteps("", null)).toEqual([{ event: "DragOver", target: "", state: "leave" }]);
    expect(dragMoveSteps(null, "c_2")).toEqual([
      { event: "DragOver", target: "c_2", state: "enter" },
    ]);
    expect(dragMoveSteps(null, null)).toEqual([]);
  });

  test("a drop is Drop on the target (no leave); a cancel leaves it", () => {
    expect(dragEndSteps("c_2", true)).toEqual([{ event: "Drop", target: "c_2" }]);
    expect(dragEndSteps("c_2", false)).toEqual([
      { event: "DragOver", target: "c_2", state: "leave" },
    ]);
    expect(dragEndSteps(null, true)).toEqual([]);
  });
});

describe("sources and targets", () => {
  // c_in sits in the GroupBox c_box, on the form.
  const parents: Record<string, string | null> = { c_in: "c_box", c_box: null, c_x: null };
  const parentOf = (id: string) => parents[id] ?? null;

  test("the press drags the pressed control, or the nearest draggable container", () => {
    expect(dragSourceOf("c_in", parentOf, (id) => id === "c_in")).toBe("c_in");
    expect(dragSourceOf("c_in", parentOf, (id) => id === "c_box")).toBe("c_box");
    expect(dragSourceOf("c_in", parentOf, () => false)).toBe(null);
  });

  test("the target is the innermost control that allows drops, else the form if it does", () => {
    const chain = ["c_in", "c_box", ""];
    expect(dropTargetOf(chain, (id) => id === "c_in" || id === "")).toBe("c_in");
    expect(dropTargetOf(chain, (id) => id === "c_box")).toBe("c_box");
    expect(dropTargetOf(chain, (id) => id === "")).toBe("");
    expect(dropTargetOf(chain, () => false)).toBe(null);
    expect(dropTargetOf([], () => true)).toBe(null);
  });
});

test("a press drags only once it moves 4px", () => {
  expect(pastThreshold({ x: 10, y: 10 }, { x: 12, y: 12 })).toBe(false);
  expect(pastThreshold({ x: 10, y: 10 }, { x: 14, y: 10 })).toBe(true);
});

test("pointer reports during a drag: moves follow, the release drops, a buttonless move cancels", () => {
  expect(pointerDragAction("move", 1)).toBe("move");
  expect(pointerDragAction("up", 0)).toBe("drop");
  expect(pointerDragAction("move", 0)).toBe("cancel");
  expect(pointerDragAction("down", 1)).toBe("none");
});

test("the outline keeps the spot the control was held by", () => {
  expect(ghostOrigin({ x: 200, y: 150 }, { x: 10, y: 5 })).toEqual({ left: 190, top: 145 });
});
