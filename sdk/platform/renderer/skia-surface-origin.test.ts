// A surface that shows part of a larger plane (`SurfaceFrame.origin`): a
// standalone app's popup window shows its menu where the menu lies in its
// opener window's coordinates, which may be anywhere, negative included.

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { required } from "../../std/testing/required.ts";
import { Box } from "../../gui/toolkit.ts";
import { Color } from "../../std/color.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { SkiaText } from "./skia-text.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

function pixel(surface: ReturnType<typeof kit.MakeSurface> & object, x: number, y: number) {
  const image = surface.makeImageSnapshot();
  try {
    const info = {
      width: 1,
      height: 1,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    };
    return [...required(image.readPixels(x, y, info), "pixels")];
  } finally {
    image.delete();
  }
}

for (const [left, top] of [
  [300, 200],
  [-40, -25],
])
  test(`a surface with origin (${String(left)}, ${String(top)}) shows the plane from there`, () => {
    const scale = 2;
    const surface = required(kit.MakeSurface(20 * scale, 10 * scale), "surface");
    const text = new SkiaText(kit, { ui: face });
    const renderer = new SkiaWidgetRenderer();
    // A fixed root at its place in the plane, as a menu Surface is.
    const root = new Box()
      .fixed()
      .left(left)
      .top(top)
      .w(20)
      .h(10)
      .background(Color.rgb(255, 0, 0));
    const metrics = {
      viewportWidth: 800,
      viewportHeight: 600,
      containingWidth: 800,
      containingHeight: 600,
      fontSize: 14,
      characterWidth: 7,
      safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
    };
    const target = {
      kit,
      surface,
      text,
      scale,
      palette: themePalette("light"),
      environment: { typography: { family: "ui" as const, size: 14 }, metrics },
    };
    const mount = root.mount(renderer, target);
    try {
      const tree = renderer.tree(root.id);
      const origin = { left, top };
      expect(renderer.drawSurface(target, [tree], undefined, { bufferAge: 0, origin }).drawn).toBe(
        true,
      );
      for (const [x, y] of [
        [0, 0],
        [39, 19],
        [20, 10],
      ])
        expect(pixel(surface, x ?? 0, y ?? 0)).toEqual([255, 0, 0, 255]);
      // The next frame (the surface still holds the last one) composes the
      // change whole: damage in plane coordinates means nothing here.
      root.background(Color.rgb(0, 0, 255));
      mount.flush();
      const next = renderer.drawSurface(target, [tree], undefined, { bufferAge: 1, origin });
      expect(next.damage.kind).toBe("full");
      expect(pixel(surface, 39, 19)).toEqual([0, 0, 255, 255]);
    } finally {
      mount.dispose();
      text.dispose();
      surface.dispose();
    }
  });
