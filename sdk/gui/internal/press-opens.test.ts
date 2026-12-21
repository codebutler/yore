import { expect, test } from "bun:test";
import { pressOpens } from "./press-opens.ts";

test("a touch opens on its first tap only; a mouse or pen on a double-click", () => {
  expect(pressOpens({ clickCount: 1, pointerType: "touch" })).toBe(true);
  expect(pressOpens({ clickCount: 2, pointerType: "touch" })).toBe(false);
  expect(pressOpens({ clickCount: 3, pointerType: "touch" })).toBe(false);
  expect(pressOpens({ clickCount: 1, pointerType: "mouse" })).toBe(false);
  expect(pressOpens({ clickCount: 2, pointerType: "mouse" })).toBe(true);
  expect(pressOpens({ clickCount: 2, pointerType: "pen" })).toBe(true);
  // A keyboard or assistive press carries no pointer and is a single click.
  expect(pressOpens({ clickCount: 1 })).toBe(false);
});
