import { describe, expect, test } from "bun:test";
import {
  dragActionOf,
  dragBeginSteps,
  dragEndSteps,
  dragMoveSteps,
  ghostOrigin,
  pointerDragAction,
} from "./drag-session.ts";

describe("DragOver / DragDrop steps", () => {
  test("a drag that starts over a control enters it; off the form, nothing", () => {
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

  test("a drop is DragDrop on what is under it (no leave); a cancel leaves it", () => {
    expect(dragEndSteps("c_2", true)).toEqual([{ event: "DragDrop", target: "c_2" }]);
    expect(dragEndSteps("c_2", false)).toEqual([
      { event: "DragOver", target: "c_2", state: "leave" },
    ]);
    expect(dragEndSteps(null, true)).toEqual([]);
  });
});

describe("pointer reports during a Manual drag", () => {
  test("held: moves follow, the release drops, a buttonless move means it was let go elsewhere", () => {
    expect(pointerDragAction(true, "move", 1)).toBe("move");
    expect(pointerDragAction(true, "up", 0)).toBe("drop");
    expect(pointerDragAction(true, "move", 0)).toBe("cancel");
  });

  test("not held (drag() outside a press): it follows until the next click lets go", () => {
    expect(pointerDragAction(false, "move", 0)).toBe("move");
    expect(pointerDragAction(false, "down", 1)).toBe("none");
    expect(pointerDragAction(false, "up", 0)).toBe("drop");
  });
});

test("drag(action): none is begin; anything but a Drag action is a readable error", () => {
  expect(dragActionOf("List1", undefined)).toBe("begin");
  expect(dragActionOf("List1", null)).toBe("begin");
  expect(dragActionOf("List1", "end")).toBe("end");
  expect(dragActionOf("List1", "cancel")).toBe("cancel");
  expect(() => dragActionOf("List1", 1)).toThrow(
    "List1.drag takes Drag.begin, Drag.end or Drag.cancel.",
  );
});

test("the ghost keeps the grab point; a DragIcon centres on the pointer", () => {
  const size = { width: 100, height: 40 };
  expect(ghostOrigin({ x: 200, y: 150 }, { x: 10, y: 5 }, size, false)).toEqual({
    left: 190,
    top: 145,
  });
  expect(
    ghostOrigin({ x: 200, y: 150 }, { x: 10, y: 5 }, { width: 32, height: 32 }, true),
  ).toEqual({ left: 184, top: 134 });
});
