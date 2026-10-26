// A non-window root (the desktop's icon layer, the taskbar, a popup surface)
// is replayed from a display list while nothing it depends on changes, and
// re-recorded when something does (#2013). Windows keep their raster cache
// (skia-picture-cache.test.ts); other roots may paint outside their bounds,
// which a display list does not care about.

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

test("a non-window root replays its display list until an input changes", () => {
  const surface = kit.MakeSurface(320, 200)!;
  const text = new SkiaText(kit, { ui: face, mono: face });
  const renderer = new SkiaWidgetRenderer();
  const caption = new Text("First");
  const root = new Box().w(320).h(200).child(caption);
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui" as const, size: 14 },
      metrics: {
        viewportWidth: 320,
        viewportHeight: 200,
        containingWidth: 320,
        containingHeight: 200,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  };
  const mounted = root.mount(renderer, target);
  const tree = renderer.tree(root.id);
  let walks = 0;
  const paint = tree.painter.paint.bind(tree.painter);
  tree.painter.paint = (...args) => {
    walks++;
    paint(...args);
  };
  const draw = () => {
    tree.flush();
    renderer.draw(tree);
    return surface.getCanvas().readPixels(0, 0, {
      width: 320,
      height: 200,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    });
  };
  try {
    const first = draw();
    expect(walks).toBe(1);
    // Nothing changed: the list is replayed, the painter does not walk.
    expect(draw()).toEqual(first);
    expect(draw()).toEqual(first);
    expect(walks).toBe(1);
    // A content change re-records.
    caption.text("Second");
    mounted.flush();
    const second = draw();
    expect(second).not.toEqual(first);
    expect(walks).toBe(2);
    expect(draw()).toEqual(second);
    expect(walks).toBe(2);
    // So does anything the presentation depends on: the palette, the scale,
    // and an async producer's own invalidation.
    target.palette = themePalette("dark");
    expect(draw()).not.toEqual(second);
    expect(walks).toBe(3);
    tree.invalidate();
    draw();
    expect(walks).toBe(4);
    target.scale = 2;
    draw();
    expect(walks).toBe(5);
    draw();
    expect(walks).toBe(5);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
