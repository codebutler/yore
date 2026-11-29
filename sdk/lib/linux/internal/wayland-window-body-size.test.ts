import { expect, test } from "bun:test";
import type { Window } from "../../../gui/toolkit.ts";
import { setWaylandWindowBodySize } from "./wayland-window-body-size.ts";

function semanticFixture(onSize?: () => void) {
  const calls: string[] = [];
  let lifecycle: "mounted" | "disposed" = "mounted";
  const window = {
    get lifecycle() {
      return lifecycle;
    },
    setBodySize(width: number, height: number) {
      calls.push(`${String(width)}x${String(height)}`);
      onSize?.();
      return window;
    },
  } as Window;
  return { window, calls, dispose: () => (lifecycle = "disposed" as const) };
}

test("Wayland body size reaches a mounted window", () => {
  const semantic = semanticFixture();
  expect(setWaylandWindowBodySize(semantic.window, 320, 240)).toBe(true);
  expect(semantic.calls).toEqual(["320x240"]);
});

test("a window closed before the guest frame lands is left alone", () => {
  const semantic = semanticFixture();
  semantic.dispose();
  expect(setWaylandWindowBodySize(semantic.window, 320, 240)).toBe(false);
  expect(semantic.calls).toEqual([]);
});

test("a window that closes while sizing reports the size was not kept", () => {
  const semantic = semanticFixture(() => semantic.dispose());
  expect(setWaylandWindowBodySize(semantic.window, 640, 480)).toBe(false);
});
