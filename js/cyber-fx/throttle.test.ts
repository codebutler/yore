import { expect, test } from "bun:test";
import { createThrottle } from "./throttle.ts";

test("one pass per kind per window", () => {
  let t = 0;
  const allow = createThrottle(80, () => t);
  expect(allow("close")).toBe(true);
  expect(allow("close")).toBe(false);
  t = 79;
  expect(allow("close")).toBe(false);
  t = 80;
  expect(allow("close")).toBe(true);
});

test("kinds are independent", () => {
  const allow = createThrottle(80, () => 0);
  expect(allow("open")).toBe(true);
  expect(allow("close")).toBe(true);
  expect(allow("open")).toBe(false);
});
