import { describe, test, expect, beforeEach } from "bun:test";
import {
  pointInTriangle,
  beginSafeZone,
  endSafeZone,
  safeOpen,
  cancelPending,
} from "./menu-triangle.ts";

describe("pointInTriangle", () => {
  // Triangle with vertices at (0,0), (10,0), (0,10)
  const a = { x: 0, y: 0 };
  const b = { x: 10, y: 0 };
  const c = { x: 0, y: 10 };

  test("point inside triangle", () => {
    expect(pointInTriangle({ x: 2, y: 2 }, a, b, c)).toBe(true);
  });

  test("point on triangle vertex", () => {
    expect(pointInTriangle({ x: 0, y: 0 }, a, b, c)).toBe(true);
  });

  test("point outside triangle", () => {
    expect(pointInTriangle({ x: 8, y: 8 }, a, b, c)).toBe(false);
  });

  test("point far outside", () => {
    expect(pointInTriangle({ x: 100, y: 100 }, a, b, c)).toBe(false);
  });
});

// A right-side submenu rect (left edge at x=200)
const submenuRect = { left: 200, right: 300, top: 100, bottom: 200 };
const parentMenuRect = { left: 100, right: 200, top: 80, bottom: 250 };

describe("safeOpen with active safe zone", () => {
  beforeEach(() => {
    endSafeZone();
    // Open flyout at cursor (150, 150) — inside the parent menu panel
    beginSafeZone({ submenuRect, parentMenuRect, cursorX: 150, cursorY: 150, side: "right" });
  });

  test("cursor inside triangle → defers action", async () => {
    let fired = false;
    // Cursor at (160, 150): between origin (150,150) and flyout left edge x=200
    // This point is inside the triangle (origin → (200,100) → (200,200))
    safeOpen(160, 150, () => { fired = true; }, { delay: 50 });
    // Should not have fired yet
    expect(fired).toBe(false);
    await new Promise<void>((resolve) => setTimeout(resolve, 80));
    expect(fired).toBe(true);
  });

  test("cursor outside triangle → fires immediately", () => {
    let fired = false;
    // Cursor at (100, 50): well outside the triangle
    safeOpen(100, 50, () => { fired = true; });
    expect(fired).toBe(true);
  });

  test("cancelPending aborts the deferred action", async () => {
    let fired = false;
    safeOpen(160, 150, () => { fired = true; }, { delay: 100 });
    cancelPending();
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
    expect(fired).toBe(false);
  });
});

describe("left-side flyout", () => {
  beforeEach(() => {
    endSafeZone();
    // Flyout opens to the LEFT — near edge is the RIGHT edge of the flyout
    const leftFlyoutRect = { left: 0, right: 100, top: 100, bottom: 200 };
    beginSafeZone({ submenuRect: leftFlyoutRect, parentMenuRect, cursorX: 150, cursorY: 150, side: "left" });
  });

  test("cursor sweeping toward left flyout right edge defers action", async () => {
    let fired = false;
    // Edge is at x=100; origin is at (150,150). Cursor at (120, 150) is inside.
    safeOpen(120, 150, () => { fired = true; }, { delay: 50 });
    expect(fired).toBe(false);
    await new Promise<void>((resolve) => setTimeout(resolve, 80));
    expect(fired).toBe(true);
  });
});

describe("endSafeZone", () => {
  test("clears active zone so safeOpen fires immediately", () => {
    beginSafeZone({ submenuRect, parentMenuRect, cursorX: 150, cursorY: 150 });
    endSafeZone();
    let fired = false;
    // Now inside triangle area but zone is cleared
    safeOpen(160, 150, () => { fired = true; });
    expect(fired).toBe(true);
  });
});
