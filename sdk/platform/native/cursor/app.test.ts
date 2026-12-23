// A cursor the OS refuses, or an image that does not decode, never ends the
// app: it is reported and the arrow stands in.

import { afterEach, beforeEach, expect, test } from "bun:test";
import type { NativeCursor } from "../skia/objects.ts";
import { createAppCursor, tintCursor } from "./app.ts";
import { dataUrlBytes, sdlSystemCursor } from "./values.ts";

/** The warnings reported while a test runs. */
let warnings: unknown[][] = [];
const consoleWarn = console.warn;
beforeEach(() => {
  warnings = [];
  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };
});
afterEach(() => {
  console.warn = consoleWarn;
});

/** An app whose `setCursor` fails (as `status(-1)` throws) for `refuse`. */
function app(refuse: (cursor: NativeCursor) => boolean) {
  const shown: NativeCursor[] = [];
  return {
    shown,
    setCursor(cursor: NativeCursor) {
      if (refuse(cursor)) throw new Error("SDL_SetCursor failed");
      shown.push(cursor);
      return true;
    },
  };
}

const decode = () => ({ width: 1, height: 1, data: new Uint8Array(4) });

test("a cursor SDL refuses is reported, and the arrow shows instead", () => {
  const native = app(
    (cursor) => cursor.type === "system" && cursor.id !== sdlSystemCursor("default"),
  );
  const cursor = createAppCursor(native, decode);
  expect(() => {
    cursor.apply("text");
  }).not.toThrow();
  expect(native.shown).toEqual([{ type: "system", id: sdlSystemCursor("default") }]);
  expect(warnings.length).toBeGreaterThan(0);
  // A later cursor is tried again.
  cursor.apply("pointer");
  expect(warnings).toHaveLength(2);
});

test("an arrow SDL refuses too is reported, never thrown", () => {
  const native = app(() => true);
  const cursor = createAppCursor(native, decode);
  expect(() => {
    cursor.apply({ image: "data:image/png;base64,AAAA", hotspot: [0, 0], fallback: "text" });
  }).not.toThrow();
  expect(native.shown).toEqual([]);
  expect(warnings.length).toBeGreaterThan(0);
});

test("a malformed data URL is no image, not an exception", () => {
  expect(dataUrlBytes("data:image/png;base64,@@@not base64@@@")).toBeNull();
  expect(dataUrlBytes("data:image/svg+xml,%E0%A4%A")).toBeNull();
  const native = app(() => false);
  const cursor = createAppCursor(native, decode);
  expect(() => {
    cursor.apply({ image: "data:image/png;base64,@@@", hotspot: [0, 0], fallback: "text" });
  }).not.toThrow();
  expect(native.shown).toEqual([{ type: "system", id: sdlSystemCursor("text") }]);
});

test("somebody else's pointer is in their colour, with its outline", () => {
  const picture = Uint8Array.of(255, 255, 255, 255, 0, 0, 0, 255, 128, 128, 128, 90);
  expect(Array.from(tintCursor(picture, [80, 214, 162]))).toEqual([
    80, 214, 162, 255, 0, 0, 0, 255, 40, 107, 81, 90,
  ]);
});
