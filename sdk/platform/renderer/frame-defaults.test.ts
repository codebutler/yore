import { expect, test } from "bun:test";
import { FRAME_RESIZE_GRIP } from "./frame-defaults.ts";

test("the DOM grip image is byte-identical to the hand-written one it replaced", () => {
  // Built from FRAME_RESIZE_GRIP_MARKS since the Skia renderer started
  // painting the same marks; these literals are the pre-refactor images, so
  // the DOM renderer's pixels cannot drift.
  expect(FRAME_RESIZE_GRIP.light).toBe(
    `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><path stroke='%23284870' stroke-opacity='0.6' stroke-width='1' fill='none' d='M2 9 L9 2 M5 9 L9 5 M8 9 L9 8'/></svg>")`,
  );
  expect(FRAME_RESIZE_GRIP.dark).toBe(
    `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><path stroke='%23a0c8ff' stroke-opacity='0.5' stroke-width='1' fill='none' d='M2 9 L9 2 M5 9 L9 5 M8 9 L9 8'/></svg>")`,
  );
});
