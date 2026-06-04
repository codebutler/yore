import { test, expect } from "bun:test";
import { computePlacement, parsePlacement, type Rect, type Size } from "./popover-placement.ts";

// A roomy viewport + a centered anchor → no flip/clamp, so the raw placement math
// is easy to assert. anchor 100×40 at (400,380); popover 120×80; gap 6.
const VIEW: Size = { width: 1000, height: 800 };
const ANCHOR: Rect = { x: 400, y: 380, width: 100, height: 40 };
const SIZE: Size = { width: 120, height: 80 };

test("parsePlacement splits side + alignment (bare side = center)", () => {
  expect(parsePlacement("bottom")).toEqual({ side: "bottom", align: "center" });
  expect(parsePlacement("top-start")).toEqual({ side: "top", align: "start" });
  expect(parsePlacement("right-end")).toEqual({ side: "right", align: "end" });
});

test("primary side positions (center alignment)", () => {
  // bottom: below the anchor by gap; x centered on the anchor.
  expect(computePlacement(ANCHOR, SIZE, "bottom", VIEW)).toEqual({ x: 390, y: 426, placement: "bottom" });
  // top: above by gap.
  expect(computePlacement(ANCHOR, SIZE, "top", VIEW)).toEqual({ x: 390, y: 294, placement: "top" });
  // right: to the right by gap; y centered.
  expect(computePlacement(ANCHOR, SIZE, "right", VIEW)).toEqual({ x: 506, y: 360, placement: "right" });
  // left: to the left by gap.
  expect(computePlacement(ANCHOR, SIZE, "left", VIEW)).toEqual({ x: 274, y: 360, placement: "left" });
});

test("alignment on the cross axis (bottom-start / bottom-end)", () => {
  expect(computePlacement(ANCHOR, SIZE, "bottom-start", VIEW).x).toBe(400); // anchor left
  expect(computePlacement(ANCHOR, SIZE, "bottom-end", VIEW).x).toBe(380); // anchor.right(500) - 120
});

test("flips to the opposite side when the requested side overflows", () => {
  // Anchor near the bottom edge: 'bottom' would overflow; 'top' fits → flip.
  const lowAnchor: Rect = { x: 400, y: 760, width: 100, height: 40 };
  const r = computePlacement(lowAnchor, SIZE, "bottom", VIEW);
  expect(r.placement).toBe("top");
  expect(r.y).toBe(674); // 760 - 80 - 6
});

test("keeps the requested side (no flip) when neither side fully fits", () => {
  // Tall popover in a short viewport: bottom doesn't fit, top doesn't fit either
  // → keep requested side, just clamp.
  const tall: Size = { width: 120, height: 700 };
  const r = computePlacement(ANCHOR, tall, "bottom", { width: 1000, height: 750 });
  expect(r.placement).toBe("bottom");
});

test("clamps the cross axis into the viewport (anchor at the left edge)", () => {
  const edge: Rect = { x: 0, y: 380, width: 100, height: 40 };
  const r = computePlacement(edge, SIZE, "bottom-start", VIEW);
  expect(r.x).toBe(4); // cross x would be 0 → clamped to pad
});

test("a popover larger than the viewport span pins to the pad (no negative origin)", () => {
  const huge: Size = { width: 2000, height: 80 };
  const r = computePlacement(ANCHOR, huge, "bottom", VIEW);
  expect(r.x).toBe(4); // clamp range inverted (max<min) → min (pad)
});

test("custom gap + pad are honored", () => {
  const r = computePlacement(ANCHOR, SIZE, "bottom", VIEW, 0, 0);
  expect(r.y).toBe(420); // anchor.bottom(420) + gap 0
});

test("maxHeight absent when the popover fits the chosen side", () => {
  // Roomy viewport — popover fits bottom; no cap needed.
  const r = computePlacement(ANCHOR, SIZE, "bottom", VIEW);
  expect(r.maxHeight).toBeUndefined();
});

test("maxHeight returned when neither top nor bottom fits (over-tall menu)", () => {
  // Viewport height 200; anchor at y=100, height 20; popover height 180.
  // bottom: needs 100+20+6+180=306 > 200 (overflows); top: needs 100-6-180=-86 < 0 (overflows).
  // Neither fits — maxHeight is the available space on the chosen side (bottom).
  const shortView: Size = { width: 1000, height: 200 };
  const lowAnchor: Rect = { x: 400, y: 100, width: 100, height: 20 };
  const tallSize: Size = { width: 120, height: 180 };
  const r = computePlacement(lowAnchor, tallSize, "bottom", shortView, 6, 4);
  // Neither side fits → side stays bottom (no flip because top doesn't fit either).
  expect(r.placement).toBe("bottom");
  // maxHeight = viewport.height - anchor.y - anchor.height - gap - pad = 200-100-20-6-4 = 70
  expect(r.maxHeight).toBe(70);
});

test("maxHeight absent when the over-tall side is left or right (not implemented for horizontal)", () => {
  // A very wide popover anchored near the right edge — left/right overflow.
  const narrowView: Size = { width: 200, height: 800 };
  const anchor: Rect = { x: 100, y: 380, width: 60, height: 40 };
  const wideSize: Size = { width: 180, height: 80 };
  const r = computePlacement(anchor, wideSize, "right", narrowView, 6, 4);
  // Horizontal overflow — maxHeight not set (only top/bottom overflow triggers it).
  expect(r.maxHeight).toBeUndefined();
});
