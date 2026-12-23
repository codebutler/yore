import { describe, expect, test } from "bun:test";
import { createNativePixelWorkerSurfaces } from "./worker-surfaces.ts";
import type { SkiaApi } from "../../renderer/skia-api.ts";

// open() never touches the kit; only take() makes an image.
const kit = {} as SkiaApi;

describe("native pixel worker surfaces", () => {
  test("a software canvas and a WebGL-or-software request both get a pixel surface", () => {
    const surfaces = createNativePixelWorkerSurfaces(kit);
    try {
      for (const context of ["offscreen", "webgl-or-software"] as const) {
        const lease = surfaces.open(32, 16, context, () => {});
        expect(lease.transfer).toMatchObject({ width: 32, height: 16, displayPaced: true });
        lease.close();
      }
    } finally {
      surfaces.dispose();
    }
  });

  test("a plain WebGL request is refused, naming the missing worker WebGL", () => {
    const surfaces = createNativePixelWorkerSurfaces(kit);
    try {
      expect(() => surfaces.open(32, 16, "webgl", () => {})).toThrow(
        "WebGL, which is not available",
      );
      expect(() => surfaces.open(32, 16, "webgl2", () => {})).toThrow(
        "WebGL, which is not available",
      );
    } finally {
      surfaces.dispose();
    }
  });
});
