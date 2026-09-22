import { expect, test } from "bun:test";
import { acceptCue, createThrottle } from "./throttle.ts";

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

test("a dropped cue does not consume the throttle", () => {
  let t = 0;
  const allow = createThrottle(80, () => t);
  expect(acceptCue("open", { enabled: true, openReady: true, primed: false }, allow)).toBe(false);
  expect(acceptCue("open", { enabled: true, openReady: false, primed: true }, allow)).toBe(false);
  expect(acceptCue("close", { enabled: false, openReady: true, primed: true }, allow)).toBe(false);
  expect(acceptCue("open", { enabled: true, openReady: true, primed: true }, allow)).toBe(true);
  t = 80;
  expect(acceptCue("open", { enabled: true, openReady: true, primed: true }, allow)).toBe(true);
});
