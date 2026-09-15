import { expect, test } from "bun:test";
import { scrollAlignmentDelta } from "./scroll-alignment.ts";

test("nearest alignment handles small and oversized targets without unnecessary scrolling", () => {
  for (const [start, end, want] of [
    [2, 8, 0],
    [-2, 4, -2],
    [6, 12, 2],
    [-2, 12, 0],
    [2, 14, 2],
    [-4, 8, -2],
    [-2, 10, 0],
    [0, 12, 0],
  ]) {
    expect(scrollAlignmentDelta(start, end, 0, 10, "nearest")).toBe(want);
  }
});
