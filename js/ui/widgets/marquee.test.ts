import { test, expect } from "bun:test";
import { Marquee, marqueeRect, marqueeHits, type MarqueeTarget } from "./marquee.tsx";

// Pure geometry + intersection for the rubber-band marquee. The consumer
// (desktop) drives the gesture; these are the headless-testable math units
// (browser-free → bun test, per the leaf-logic convention).

// ── marqueeRect ──────────────────────────────────────────────────────────────

test("marqueeRect normalizes corners regardless of drag direction", () => {
  // Drag down-right and up-left over the same span → identical rect.
  expect(marqueeRect(10, 20, 50, 80)).toEqual({ x: 10, y: 20, w: 40, h: 60 });
  expect(marqueeRect(50, 80, 10, 20)).toEqual({ x: 10, y: 20, w: 40, h: 60 });
});

test("marqueeRect with no snap leaves coordinates exact", () => {
  expect(marqueeRect(13, 27, 44, 58, 0)).toEqual({ x: 13, y: 27, w: 31, h: 31 });
});

test("marqueeRect snaps BOTH corners to the grid (v1 snapCell)", () => {
  // Snap to 10px: min/max corners each round to the nearest cell boundary.
  // x: min(13,44)=13→10, max=44→40 ⇒ x=10 w=30; y: 27→30, 58→60 ⇒ y=30 h=30.
  expect(marqueeRect(13, 27, 44, 58, 10)).toEqual({ x: 10, y: 30, w: 30, h: 30 });
});

test("marqueeRect collapses to zero size when start == current", () => {
  expect(marqueeRect(100, 100, 100, 100, 10)).toEqual({ x: 100, y: 100, w: 0, h: 0 });
});

// ── marqueeHits ──────────────────────────────────────────────────────────────

const T = (id: string, left: number, top: number, right: number, bottom: number): MarqueeTarget =>
  ({ id, rect: { left, top, right, bottom } });

test("marqueeHits returns only intersecting target ids", () => {
  const band = { x: 0, y: 0, w: 50, h: 50 };
  const hits = marqueeHits(band, [
    T("inside", 10, 10, 40, 40), // fully inside
    T("overlap", 40, 40, 90, 90), // overlaps the corner
    T("miss", 60, 60, 100, 100), // entirely outside
  ]);
  expect(hits).toEqual(["inside", "overlap"]);
});

test("marqueeHits treats edge-touching as non-intersecting (strict overlap)", () => {
  // A target whose left edge == the band's right edge does NOT count.
  const band = { x: 0, y: 0, w: 50, h: 50 };
  expect(marqueeHits(band, [T("touch", 50, 0, 90, 50)])).toEqual([]);
});

test("marqueeHits defangs a hostile getter via Number() coercion", () => {
  const band = { x: 0, y: 0, w: 50, h: 50 };
  // A target whose rect fields are non-numbers (a leaked host object stand-in)
  // coerces to NaN and matches nothing — never enters the hit-set.
  const evil: MarqueeTarget = {
    id: "evil",
    // oxlint-disable-next-line typescript/consistent-type-assertions
    rect: { left: {}, top: {}, right: {}, bottom: {} } as unknown as MarqueeTarget["rect"],
  };
  expect(marqueeHits(band, [evil])).toEqual([]);
});

// ── Marquee widget ─────────────────────────────────────────────────────────────

test("Marquee → a pointer-transparent absolute layer", () => {
  const spec = Marquee({ rect: () => null });
  expect(spec.kind).toBe("div");
  expect(spec.style).toMatchObject({ position: "absolute", pointerEvents: "none", zIndex: "1" });
  expect(spec.attrs?.["data-marquee-layer"]).toBe("");
});
