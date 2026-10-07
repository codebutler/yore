import { expect, test } from "bun:test";
import { richContextMenuTarget } from "./rich-context-target.ts";

test("a context menu outside the selection reports the moved caret, not the old range", () => {
  const selected = { from: 0, to: 5, direction: "forward" } as const;
  expect(richContextMenuTarget(selected, 9)).toEqual({
    move: { from: 9, to: 9 },
    selection: { from: 9, to: 9, direction: "none" },
  });
  // Inside (edges included) keeps the selection so Copy/Cut act on it.
  for (const at of [0, 3, 5])
    expect(richContextMenuTarget(selected, at)).toEqual({ move: null, selection: selected });
  const backward = { from: 2, to: 7, direction: "backward" } as const;
  expect(richContextMenuTarget(backward, 4).move).toBeNull();
  // A collapsed caret always moves; an unmapped point leaves the selection.
  expect(richContextMenuTarget({ from: 3, to: 3, direction: "none" }, 3).move).toEqual({
    from: 3,
    to: 3,
  });
  expect(richContextMenuTarget(selected, null)).toEqual({ move: null, selection: selected });
  expect(richContextMenuTarget(null, 4).selection).toEqual({ from: 4, to: 4, direction: "none" });
});
