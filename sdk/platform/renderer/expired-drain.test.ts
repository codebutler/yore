import { expect, test } from "bun:test";
import type { Rect, WidgetId } from "./types.ts";
import {
  classifyAboveRoots,
  declaredOpaqueInteriorReason,
  insideOpaqueInterior,
} from "./expired-drain.ts";

const rect = (left: number, top: number, right: number, bottom: number): Rect => ({
  left,
  top,
  right,
  bottom,
  width: right - left,
  height: bottom - top,
});

test("retained overlays replay in order; a covering window or direct overlay falls back", () => {
  const damage = rect(40, 40, 70, 70);
  const overlay = (id: number, retained = true) => ({
    id: id as WidgetId,
    kind: "surface",
    visible: true,
    bounds: rect(0, 0, 100, 100),
    retained,
  });
  const window = {
    id: 3 as WidgetId,
    kind: "application-window",
    visible: true,
    bounds: rect(70, 20, 120, 90),
    retained: false,
  };
  expect(classifyAboveRoots(damage, [overlay(1), overlay(2)])).toEqual({
    overlays: [1, 2],
    fallback: null,
  });
  expect(classifyAboveRoots(damage, [overlay(1), window]).fallback).toBe(
    "window-occluder:application-window",
  );
  expect(classifyAboveRoots(damage, [overlay(1), overlay(2, false)]).fallback).toBe(
    "overlay-direct:2|surface",
  );
  expect(classifyAboveRoots(damage, [{ ...window, bounds: rect(100, 20, 120, 90) }])).toEqual({
    overlays: [],
    fallback: null,
  });
});

test("opaque interior requires the whole clipped damage to clear the frame edge", () => {
  const frame = rect(0, 0, 200, 120);
  expect(insideOpaqueInterior(frame, [rect(24, 24, 176, 96)])).toBe(true);
  expect(insideOpaqueInterior(frame, [rect(23, 24, 50, 50)])).toBe(false);
  expect(insideOpaqueInterior(frame, [rect(30, 30, 50, 50), rect(60, 60, 177, 80)])).toBe(false);
});

test("opaque interior requires unit opacity, a solid background, and no root effect", () => {
  const paint = { background: { rgb: [10, 20, 30] as [number, number, number], opacity: 1 } };
  expect(declaredOpaqueInteriorReason(paint, 1, false)).toBeNull();
  expect(declaredOpaqueInteriorReason({ ...paint, opacity: 0.92 }, 1, false)).toBe("opacity");
  expect(declaredOpaqueInteriorReason({}, null, false)).toBe("background");
  expect(declaredOpaqueInteriorReason(paint, 0.8, false)).toBe("background-alpha");
  expect(declaredOpaqueInteriorReason(paint, 1, true)).toBe("root-effect");
});
