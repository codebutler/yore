import { expect, test } from "bun:test";
import {
  desktopIconDropSlots,
  desktopIconPositionFromDrop,
  isDesktopVfsPath,
  shouldRepositionUncaughtDesktopDrop,
} from "./drag.ts";

test("desktop VFS paths are only entries sitting on /Home/Desktop", () => {
  expect(isDesktopVfsPath("/Home/Desktop/Notes", "/Home/Desktop")).toBe(true);
  expect(isDesktopVfsPath("/Home/Documents/Notes", "/Home/Desktop")).toBe(false);
  expect(isDesktopVfsPath("/Home/Desktop", "/Home/Desktop")).toBe(false);
  expect(isDesktopVfsPath("/", "/Home/Desktop")).toBe(false);
});

test("uncaught desktop-icon drops reposition; Filer imports do not", () => {
  const desktop = "/Home/Desktop";
  expect(shouldRepositionUncaughtDesktopDrop(["/Home/Desktop/Notes"], desktop)).toBe(true);
  expect(shouldRepositionUncaughtDesktopDrop([], desktop, "computer")).toBe(true);
  expect(shouldRepositionUncaughtDesktopDrop(["/Home/Documents/Notes"], desktop)).toBe(false);
  expect(
    shouldRepositionUncaughtDesktopDrop(["/Home/Desktop/A", "/Home/Documents/B"], desktop),
  ).toBe(false);
});

test("desktop icon drop math uses the top-right anchor", () => {
  expect(
    desktopIconPositionFromDrop({ x: 1160, y: 80 }, { x: 10, y: 10 }, { right: 1280, top: 0 }, 88),
  ).toEqual({ x: 42, y: 70 });
  expect(
    desktopIconPositionFromDrop({ x: 1040, y: 160 }, { x: 10, y: 10 }, { right: 1280, top: 0 }, 88),
  ).toEqual({ x: 162, y: 150 });
});

test("drop slots follow the source icon and shift a multi-selection by the same delta", () => {
  const clamp = (position: { x: number; y: number }) => ({
    x: Math.max(0, position.x),
    y: Math.max(0, position.y),
  });
  expect(desktopIconDropSlots({ x: 160, y: 200 }, { x: 40, y: 40 }, [], clamp)).toEqual([
    { x: 160, y: 200 },
  ]);
  expect(
    desktopIconDropSlots(
      { x: 160, y: 200 },
      { x: 40, y: 40 },
      [
        { x: 40, y: 40 },
        { x: 40, y: 120 },
      ],
      clamp,
    ),
  ).toEqual([
    { x: 160, y: 200 },
    { x: 160, y: 280 },
  ]);
});
