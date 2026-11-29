import { expect, test } from "bun:test";
import { brushCursorState } from "./cursor-state.ts";

test("Brush awareness preserves cursor geometry and original peer strings", () => {
  expect(
    brushCursorState({ cursor: { x: -2.5, y: 40 }, user: { pubkey: "peer", name: "  é😀 " } }, 7),
  ).toEqual({ x: -2.5, y: 40, pubkey: "peer", name: "  é😀 " });
  expect(brushCursorState({ cursor: { x: 0, y: 0 }, user: {} }, 7)).toEqual({
    x: 0,
    y: 0,
    pubkey: "7",
    name: "",
  });
  expect(brushCursorState({ cursor: { x: 0, y: 0 }, user: { pubkey: false, name: 0 } }, 7)).toEqual(
    { x: 0, y: 0, pubkey: "7", name: "" },
  );
});

test("Brush ignores malformed awareness instead of constructing invalid canvas nodes", () => {
  for (const state of [
    null,
    false,
    {},
    { cursor: 1, user: {} },
    { cursor: { x: "3", y: 4 }, user: {} },
    { cursor: { x: 3 }, user: {} },
    { cursor: { x: 3, y: 4 }, user: { pubkey: 42 } },
    { cursor: { x: 3, y: 4 }, user: { name: {} } },
  ]) {
    expect(brushCursorState(state, 1)).toBeNull();
  }
});
