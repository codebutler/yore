import { expect, test } from "bun:test";
import {
  DESKTOP_FILE_DRAG_TYPE,
  DESKTOP_ICON_DRAG_TYPE,
  desktopIconDropSlots,
  desktopIconPositionFromDrop,
  isDesktopGridDrag,
  isDesktopVfsPath,
  shouldRepositionUncaughtDesktopDrop,
} from "./desktop-icons.ts";

test("desktop VFS paths are only entries sitting on /Home/Desktop", () => {
  expect(isDesktopVfsPath("/Home/Desktop/Notes")).toBe(true);
  expect(isDesktopVfsPath("/Home/Documents/Notes")).toBe(false);
  expect(isDesktopVfsPath("/Home/Desktop")).toBe(false);
  expect(isDesktopVfsPath("/")).toBe(false);
});

test("grid drags include both file and furniture MIME types", () => {
  expect(isDesktopGridDrag([DESKTOP_FILE_DRAG_TYPE])).toBe(true);
  expect(isDesktopGridDrag([DESKTOP_ICON_DRAG_TYPE])).toBe(true);
  expect(isDesktopGridDrag(["Files"])).toBe(false);
  expect(isDesktopGridDrag(null)).toBe(false);
});

test("uncaught desktop-icon drops reposition; Filer imports do not", () => {
  expect(
    shouldRepositionUncaughtDesktopDrop([DESKTOP_FILE_DRAG_TYPE], ["/Home/Desktop/Notes"]),
  ).toBe(true);
  expect(shouldRepositionUncaughtDesktopDrop([DESKTOP_ICON_DRAG_TYPE], [])).toBe(true);
  expect(
    shouldRepositionUncaughtDesktopDrop([DESKTOP_FILE_DRAG_TYPE], ["/Home/Documents/Notes"]),
  ).toBe(false);
  expect(
    shouldRepositionUncaughtDesktopDrop(
      [DESKTOP_FILE_DRAG_TYPE],
      ["/Home/Desktop/A", "/Home/Documents/B"],
    ),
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
