import { expect, test } from "bun:test";
import { required } from "../../std/testing/required.ts";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { drawTextCaret } from "./skia-text-caret.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

test("a block uses text ink and reverses the covered glyph into the background in both themes", () => {
  for (const [ink, paper] of [
    [
      [40, 70, 110],
      [242, 239, 224],
    ],
    [
      [180, 215, 255],
      [13, 20, 31],
    ],
  ]) {
    const surface = required(kit.MakeSurface(16, 24), "CanvasKit text-caret surface");
    const paint = new kit.Paint();
    try {
      const canvas = surface.getCanvas();
      canvas.clear(kit.Color(...paper));
      drawTextCaret(
        kit,
        canvas,
        paint,
        { left: 2, top: 2, right: 12, bottom: 22, width: 10, height: 20 },
        "block",
        kit.Color(...ink),
        kit.Color(...paper),
        () => {
          paint.setColor(kit.RED);
          canvas.drawRect(kit.XYWHRect(5, 5, 3, 10), paint);
        },
      );
      const pixels = required(
        canvas.readPixels(0, 0, {
          width: 16,
          height: 24,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "CanvasKit text-caret pixels",
      );
      const pixel = (x: number, y: number) =>
        Array.from(pixels.slice((y * 16 + x) * 4, (y * 16 + x) * 4 + 3));
      expect(pixel(3, 3)).toEqual(ink);
      expect(pixel(6, 6)).toEqual(paper);
      expect(pixel(0, 0)).toEqual(paper);
    } finally {
      paint.delete();
      surface.dispose();
    }
  }
});
