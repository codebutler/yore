import { expect, test } from "bun:test";
import { createNativeSkia } from "./ffi.ts";
const library = process.env.YORE_SKIA_FFI_LIBRARY;
(library ? test : test.skip)(
  "native gradient colors preserve outer holes and component iterator order",
  () => {
    if (!library) throw new Error("Missing native Skia library");
    const owner = createNativeSkia(library);
    const kit = owner.kit;
    const effects: string[] = [];
    const colors: Float32Array[] = [new Float32Array(4)];
    colors.length = 3;
    Object.defineProperty(colors[0], Symbol.iterator, {
      value: function* () {
        effects.push("first");
        colors[2] = Float32Array.of(0, 1, 0, 1);
        yield 1;
        yield 0;
        yield 0;
        yield 1;
        effects.push("first done");
      },
    });
    const surface = kit.MakeSurface(2, 1);
    if (!surface) throw new Error("Missing native raster surface");
    const paint = new kit.Paint();
    try {
      const shader = kit.Shader.MakeLinearGradient(
        [0, 0],
        [2, 0],
        colors,
        null,
        kit.TileMode.Clamp,
      );
      paint.setShader(shader);
      shader.delete();
      surface.getCanvas().drawPaint(paint);
      const actual = surface.getCanvas().readPixels(0, 0, {
        width: 2,
        height: 1,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      });
      const reference = kit.Shader.MakeLinearGradient(
        [0, 0],
        [2, 0],
        Float32Array.of(1, 0, 0, 1, 0, 1, 0, 1),
        null,
        kit.TileMode.Clamp,
      );
      paint.setShader(reference);
      reference.delete();
      surface.getCanvas().drawPaint(paint);
      const expected = surface.getCanvas().readPixels(0, 0, {
        width: 2,
        height: 1,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      });
      expect(actual).toEqual(expected);
      expect(effects).toEqual(["first", "first done"]);
      expect(actual).not.toBeNull();
      const before = owner.resources;
      Object.defineProperty(colors, "0", {
        get() {
          throw new Error("color getter");
        },
      });
      expect(() =>
        kit.Shader.MakeLinearGradient([0, 0], [2, 0], colors, null, kit.TileMode.Clamp),
      ).toThrow("color getter");
      expect(owner.resources).toBe(before);
    } finally {
      paint.delete();
      surface.dispose();
      owner.dispose();
    }
    expect(owner.resources).toBe(0);
  },
);
