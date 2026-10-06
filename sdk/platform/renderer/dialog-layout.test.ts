import { expect, test } from "bun:test";
import { modalFrameLayout } from "./dialog-layout.ts";

test("modal layout respects work-area struts, oversized content, and viewport changes", () => {
  const portrait = { left: 0, top: 40, right: 390, bottom: 844 };
  expect(modalFrameLayout(portrait, { width: 390, height: 844 }, true)).toEqual({
    left: 0,
    top: 40,
    width: 390,
    height: 804,
  });
  expect(
    modalFrameLayout(
      { left: 60, top: 0, right: 844, bottom: 390 },
      { width: 390, height: 804 },
      true,
    ),
  ).toEqual({ left: 60, top: 0, width: 784, height: 390 });
  expect(modalFrameLayout(portrait, { width: 280, height: 120 }, false)).toEqual({
    left: 55,
    top: 382,
  });
  expect(modalFrameLayout(portrait, { width: 800, height: 900 }, false)).toEqual({
    left: 0,
    top: 40,
  });
});
