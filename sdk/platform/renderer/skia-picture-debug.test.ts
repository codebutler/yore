import { afterEach, expect, spyOn, test } from "bun:test";
import { bindTestStorage } from "../storage-test-fixture.ts";
import { maskPictures, windowPictures } from "./skia-picture-budget.ts";
import {
  installPictureDebug,
  noteWindowPicture,
  pictureCachingEnabled,
  resetPictureDebug,
  setPictureCaching,
} from "./skia-picture-debug.ts";

afterEach(() => {
  resetPictureDebug();
});

interface PictureDebugGlobal {
  memory(): Record<string, number>;
  dump(): unknown[];
}
function isPictureDebugGlobal(value: unknown): value is PictureDebugGlobal {
  return (
    typeof value === "object" &&
    value !== null &&
    "memory" in value &&
    typeof value.memory === "function" &&
    "dump" in value &&
    typeof value.dump === "function"
  );
}
function pictures(): PictureDebugGlobal {
  const value: unknown = Reflect.get(globalThis, "yoreSkiaPictures");
  if (!isPictureDebugGlobal(value)) throw new Error("Skia picture debug API was not installed");
  return value;
}

test("the debug view shows each budget's ceiling and warns once when a mask is evicted", () => {
  resetPictureDebug();
  const unbind = bindTestStorage(new Map([["yore.skia.pictureDebug", "1"]]));
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const owners: Array<{ releasePicture(): void }> = [];
  try {
    installPictureDebug();
    const memory = pictures().memory();
    expect(memory.ceiling).toBe(windowPictures.ceiling);
    expect(memory.maskCeiling).toBe(maskPictures.ceiling);
    // Two frames each filling the mask budget's limit: the second evicts
    // the first frame's masks.
    const fill = () => {
      maskPictures.beginFrame();
      for (let i = 0; i < 2; i++) {
        const owner = { releasePicture: () => {} };
        owners.push(owner);
        expect(maskPictures.reserve(owner, maskPictures.limit / 2)).toBe(true);
      }
    };
    const evictions = maskPictures.evictions;
    fill();
    fill();
    fill();
    expect(maskPictures.evictions).toBeGreaterThanOrEqual(evictions + 2);
    const masks = warn.mock.calls.filter((call) => String(call[0]).includes("mask budget"));
    expect(masks).toHaveLength(1);
  } finally {
    for (const owner of owners) maskPictures.forget(owner);
    warn.mockRestore();
    unbind();
  }
});

test("a reset forgets the counts and turns caching back on", () => {
  resetPictureDebug();
  const unbind = bindTestStorage(new Map([["yore.skia.pictureDebug", "1"]]));
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    installPictureDebug();
    noteWindowPicture(7, "recorded");
    noteWindowPicture(7, "reused");
    expect(pictures().dump()).toHaveLength(1);
    setPictureCaching(false);
    resetPictureDebug();
    expect(pictureCachingEnabled()).toBe(true);
    installPictureDebug();
    expect(pictures().dump()).toEqual([]);
  } finally {
    log.mockRestore();
    unbind();
  }
});
