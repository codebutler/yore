import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { createNativeSkia } from "./ffi.ts";
import { SkiaDrawingSurface } from "../../drawing/skia-surface.ts";
import { replayPicture } from "../../drawing/surfaces.ts";
import { picturePaint } from "../../../gui/internal/shape-geom.ts";
import { themePalette } from "../../theme-palette.ts";
import { SkiaCanvasSurface } from "../../renderer/skia-canvas-surface.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
(library ? test : test.skip)(
  "native Skia replays Painter paths, shaders, clips and pixel blits",
  () => {
    const owner = createNativeSkia(
      requireFixture(library, "drawing-stream.test.ts:13: expected library"),
    );
    const { kit } = owner;
    const baseline = owner.resources;
    const surface = new SkiaDrawingSurface(
      kit,
      (w, h) => kit.MakeSurface(w, h),
      { width: 20, height: 10, density: 1 },
      { colorScheme: "light", palette: themePalette("light") },
      {
        draw() {
          throw new Error("unexpected text");
        },
        measure: () => 0,
        ascent: () => 0,
      },
    );
    const red = picturePaint("#ff0000");
    const black = picturePaint("#000000");
    try {
      const b = surface.begin(1);
      b.clear("#000000");
      b.drawRect(0, 0, 10, 10, red);
      b.drawArc(10, 0, 10, 10, 0, 180, true, red);
      b.save();
      b.skew(0.1, 0);
      b.restore();
      b.drawPoints("points", [19, 9], red);
      b.drawPath(
        {
          kind: "op",
          op: "union",
          fill: "winding",
          a: { kind: "verbs", fill: "winding", verbs: [7, 0, 0, 3, 3] },
          b: { kind: "verbs", fill: "winding", verbs: [9, 2, 2, 1] },
        },
        red,
      );
      b.drawPath(
        {
          kind: "verbs",
          fill: "winding",
          verbs: [
            0, 0, 0, 4, 1, 0, 2, 2, 0.5, 6, 3, 3, 4, 4, 1, 8, 5, 0, 2, 2, 10, 5, 5, 2, 2, 1, 1, 1,
            1, 11, 0, 0, 2, 2, 0, 90,
          ],
        },
        black,
      );
      b.drawRect(10, 0, 2, 2, {
        ...red,
        pathEffect: { kind: "corner", radius: 1 },
        shader: {
          kind: "conical",
          x0: 10,
          y0: 0,
          r0: 0,
          x1: 11,
          y1: 1,
          r1: 2,
          colors: ["#ff0000", "#000000"],
          stops: null,
          tile: "mirror",
        },
      });
      b.drawCircle(18, 2, 1, {
        ...red,
        imageFilter: { kind: "shadow", dx: 1, dy: 1, sigma: 1, color: "#000000", only: true },
      });
      expect(surface.flush()).toBe(true);
      expect(
        Array.from(
          requireFixture(
            surface.snapshot(),
            "drawing-stream.test.ts:82: expected surface.snapshot()",
          ).slice((8 * 20 + 8) * 4, (8 * 20 + 8) * 4 + 4),
        ),
      ).toEqual([255, 0, 0, 255]);
      replayPicture(surface.begin(2), [{ op: "clear", args: ["#0088ff"] }]);
      surface.flush();
      expect(
        Array.from(
          requireFixture(
            surface.snapshot(),
            "drawing-stream.test.ts:87: expected surface.snapshot()",
          ).slice(0, 4),
        ),
      ).toEqual([0, 136, 255, 255]);
    } finally {
      surface.dispose();
    }
    const clipping = requireFixture(
      kit.MakeSurface(2, 2),
      "drawing-stream.test.ts:91: expected kit.MakeSurface(2, 2)",
    );
    try {
      const canvas = clipping.getCanvas();
      canvas.save();
      canvas.clipRect(kit.XYWHRect(0, 0, 1, 1), kit.ClipOp.Intersect, false);
      expect(canvas.quickReject(kit.XYWHRect(0, 0, 1, 1))).toBe(false);
      expect(canvas.quickReject(kit.XYWHRect(2, 0, 1, 1))).toBe(true);
      canvas.restore();
    } finally {
      clipping.dispose();
    }
    const pixels = new SkiaCanvasSurface(
      kit,
      2,
      2,
      () => true,
      () => {},
    );
    try {
      pixels.blitPixels(
        {
          type: "blit-pixels",
          data: { width: 1, height: 1, data: new Uint8ClampedArray([12, 34, 56, 255]) },
          x: 0,
          y: 0,
          destWidth: 2,
          destHeight: 2,
        },
        true,
      );
      expect(
        requireFixture(
          pixels.image(),
          "drawing-stream.test.ts:121: expected pixels.image()",
        ).width(),
      ).toBe(2);
    } finally {
      pixels.dispose();
    }
    expect(owner.resources).toBe(baseline);
    owner.dispose();
  },
);
