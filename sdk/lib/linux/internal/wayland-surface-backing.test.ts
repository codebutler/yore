import { expect, test } from "bun:test";
import { displayPixelRatio, waylandSurfaceBacking } from "./wayland-surface-backing.ts";

test("Wayland backing is 1:1 at CSS scale", () => {
  expect(waylandSurfaceBacking(264, 400, 1)).toEqual({ width: 264, height: 400 });
});

test("Wayland backing matches the html-in-canvas host at device scale", () => {
  expect(waylandSurfaceBacking(264, 400, 2)).toEqual({ width: 528, height: 800 });
  expect(waylandSurfaceBacking(100, 50, 1.5)).toEqual({ width: 150, height: 75 });
});

test("Wayland backing rejects a non-positive scale", () => {
  expect(waylandSurfaceBacking(80, 60, 0)).toEqual({ width: 80, height: 60 });
  expect(waylandSurfaceBacking(80, 60, Number.NaN)).toEqual({ width: 80, height: 60 });
});

test("displayPixelRatio reads a finite global ratio", () => {
  const previous = globalThis.devicePixelRatio;
  Object.defineProperty(globalThis, "devicePixelRatio", { value: 2, configurable: true });
  try {
    expect(displayPixelRatio()).toBe(2);
  } finally {
    Object.defineProperty(globalThis, "devicePixelRatio", {
      value: previous,
      configurable: true,
    });
  }
});
