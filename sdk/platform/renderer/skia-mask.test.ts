import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { Color } from "../../std/color.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

// A 4×2 mask: opaque on the left half, clear on the right.
const maskSurface = requireFixture(
  kit.MakeSurface(4, 2),
  "skia-mask.test.ts:15: expected kit.MakeSurface(4, 2)",
);
const ink = new kit.Paint();
ink.setColor(kit.BLACK);
maskSurface.getCanvas().clear(kit.TRANSPARENT);
maskSurface.getCanvas().drawRect(kit.LTRBRect(0, 0, 2, 2), ink);
const maskImage = maskSurface.makeImageSnapshot();
const maskBytes = requireFixture(
  maskImage.encodeToBytes(),
  "skia-mask.test.ts:21: expected maskImage.encodeToBytes()",
);
maskImage.delete();
ink.delete();
maskSurface.dispose();

// Widget.mask on Skia: the widget painted in its foreground where the image
// is opaque (Glyphs' mono tiles). It used to throw "Unsupported Skia paint
// feature", which took the desktop down the moment a tile scrolled in.
test("a mask paints the foreground where the image is opaque, contained in the box", async () => {
  const glyph = new Box()
    .w(8)
    .h(4)
    .flexNone()
    .foreground(Color.rgb(0, 0, 255))
    .mask("mask.png");
  const root = new Box()
    .w(8)
    .h(4)
    .background(Color.rgb(255, 255, 255))
    .child(glyph);
  const surface = requireFixture(
    kit.MakeSurface(8, 4),
    "skia-mask.test.ts:41: expected kit.MakeSurface(8, 4)",
  );
  const renderer = new SkiaWidgetRenderer();
  let ready!: () => void;
  const invalidated = new Promise<void>((resolve) => (ready = resolve));
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text: new SkiaText(kit, {}),
    palette: themePalette("light"),
    scale: 1,
    assets: { read: () => fixturePromise(() => maskBytes) },
    invalidate: () => {
      ready();
    },
    environment: {
      metrics: {
        viewportWidth: 8,
        viewportHeight: 4,
        containingWidth: 8,
        containingHeight: 4,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const tree = renderer.tree(root.id);
  const pixel = (x: number, y: number) => {
    renderer.draw(tree);
    const image = surface.makeImageSnapshot();
    try {
      return Array.from(
        requireFixture(
          image.readPixels(x, y, {
            width: 1,
            height: 1,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "skia-mask.test.ts:72: expected image.readPixels(x, y, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, ",
        ),
      );
    } finally {
      image.delete();
    }
  };
  try {
    expect(pixel(1, 2)).toEqual([255, 255, 255, 255]); // not loaded yet: nothing drawn
    await invalidated;
    expect(pixel(1, 2)).toEqual([0, 0, 255, 255]);
    expect(pixel(6, 2)).toEqual([255, 255, 255, 255]);
    glyph.mask(null);
    mounted.flush();
    expect(pixel(1, 2)).toEqual([255, 255, 255, 255]);
  } finally {
    mounted.dispose();
    surface.delete();
  }
});
