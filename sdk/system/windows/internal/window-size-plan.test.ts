import { expect, test } from "bun:test";
import { planInitialWindowSize } from "./window-size-plan.ts";

const snap = (value: number) => Math.round(value / 10) * 10;

test("frame dimensions round to the desktop grid", () => {
  expect(planInitialWindowSize({ width: 642, height: 502 }, snap)).toEqual({
    frame: { width: 640, height: 500 },
    content: null,
    defaultFallback: false,
  });
});

test("aspect-body and exact-initial windows keep their frame dimensions", () => {
  expect(
    planInitialWindowSize({ width: 642, height: 502, exactInitialSize: true }, snap).frame,
  ).toEqual({ width: 642, height: 502 });
  expect(
    planInitialWindowSize({ width: 770, height: 453, aspectBody: "256/144" }, snap).frame,
  ).toEqual({ width: 770, height: 453 });
});

test("one authored axis is honored on its own", () => {
  expect(planInitialWindowSize({ width: 324 }, snap).frame).toEqual({ width: 320 });
  expect(planInitialWindowSize({ height: 324 }, snap).frame).toEqual({ height: 320 });
});

test("nothing authored asks the caller for its default-size fallback", () => {
  expect(planInitialWindowSize({}, snap)).toEqual({
    frame: null,
    content: null,
    defaultFallback: true,
  });
  expect(planInitialWindowSize({ width: null, height: null }, snap).defaultFallback).toBe(true);
});

test("content dimensions pass through exactly, never grid-rounded", () => {
  expect(planInitialWindowSize({ contentWidth: 642, contentHeight: 481 }, snap)).toEqual({
    frame: null,
    content: { width: 642, height: 481 },
    defaultFallback: false,
  });
});

test("content sizing survives an aspect-body window", () => {
  const plan = planInitialWindowSize(
    { contentWidth: 768, contentHeight: 432, aspectBody: "256/144" },
    snap,
  );
  expect(plan.content).toEqual({ width: 768, height: 432 });
  expect(plan.frame).toBeNull();
});

test("a content axis on its own is an authoring error", () => {
  expect(() => planInitialWindowSize({ contentWidth: 640 }, snap)).toThrow("together");
  expect(() => planInitialWindowSize({ contentHeight: 480 }, snap)).toThrow("together");
});

test("frame and content sizing cannot both be authored", () => {
  expect(() =>
    planInitialWindowSize({ width: 642, contentWidth: 640, contentHeight: 480 }, snap),
  ).toThrow("not both");
  expect(() =>
    planInitialWindowSize({ height: 502, contentWidth: 640, contentHeight: 480 }, snap),
  ).toThrow("not both");
});
