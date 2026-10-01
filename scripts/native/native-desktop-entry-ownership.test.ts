import { describe, expect, test } from "bun:test";

import {
  acquireNativeDesktopFrame,
  completeNativeDesktopEntry,
  disposeNativeDesktopServices,
} from "./native-desktop-entry-ownership.ts";

describe("native desktop executable ownership helpers", () => {
  test("preserves every falsey thrown run value and aggregates cleanup independently", () => {
    for (const value of [undefined, null, 0, false, ""]) {
      let observed: unknown = Symbol("not-thrown");
      let threw = false;
      try {
        completeNativeDesktopEntry(true, value, []);
      } catch (error) {
        threw = true;
        observed = error;
      }
      expect(threw).toBe(true);
      expect(observed).toBe(value);
    }

    const cleanup = new Error("cleanup");
    try {
      completeNativeDesktopEntry(true, undefined, [cleanup]);
      throw new Error("expected aggregate");
    } catch (error) {
      expect(error).toBeInstanceOf(AggregateError);
      expect((error as AggregateError).errors).toEqual([undefined, cleanup]);
    }
  });

  test("frees pixels when surface creation throws or returns null", () => {
    const createFailure = new Error("create failed");
    let freedAfterThrow = 0;
    expect(() =>
      acquireNativeDesktopFrame({
        allocatePixels: () => ({ view: new Uint8Array(16) }),
        createSurface: () => {
          throw createFailure;
        },
        readPixels: (pixels) => pixels.view,
        freePixels: () => {
          freedAfterThrow++;
        },
      }),
    ).toThrow(createFailure);
    expect(freedAfterThrow).toBe(1);

    let freedAfterNull = 0;
    expect(() =>
      acquireNativeDesktopFrame({
        allocatePixels: () => ({ view: new Uint8Array(16) }),
        createSurface: () => null,
        readPixels: (pixels) => pixels.view,
        freePixels: () => {
          freedAfterNull++;
        },
      }),
    ).toThrow("CanvasKit BGRA surface allocation failed");
    expect(freedAfterNull).toBe(1);
  });

  test("attempts pixel release after surface disposal throws and never double releases", () => {
    const surfaceFailure = new Error("surface dispose failed");
    const freeFailure = new Error("pixel free failed");
    const calls: string[] = [];
    const frame = acquireNativeDesktopFrame({
      allocatePixels: () => ({ view: new Uint8Array(16) }),
      createSurface: () => ({
        dispose: () => {
          calls.push("surface");
          throw surfaceFailure;
        },
      }),
      readPixels: (pixels) => pixels.view,
      freePixels: () => {
        calls.push("pixels");
        throw freeFailure;
      },
    });
    try {
      frame.dispose();
      throw new Error("expected aggregate");
    } catch (error) {
      expect(error).toBeInstanceOf(AggregateError);
      expect((error as AggregateError).errors).toEqual([surfaceFailure, freeFailure]);
    }
    expect(calls).toEqual(["surface", "pixels"]);
    frame.dispose();
    expect(calls).toEqual(["surface", "pixels"]);
  });

  test("attempts keyboard disposal after scheduler disposal throws", () => {
    const schedulerFailure = new Error("scheduler dispose failed");
    const keyboardFailure = new Error("keyboard dispose failed");
    const calls: string[] = [];
    try {
      disposeNativeDesktopServices(
        () => {
          calls.push("scheduler");
          throw schedulerFailure;
        },
        () => {
          calls.push("keyboard");
          throw keyboardFailure;
        },
      );
      throw new Error("expected aggregate");
    } catch (error) {
      expect(error).toBeInstanceOf(AggregateError);
      expect((error as AggregateError).errors).toEqual([schedulerFailure, keyboardFailure]);
    }
    expect(calls).toEqual(["scheduler", "keyboard"]);
  });
});
