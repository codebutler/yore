import { ownWindowWork } from "../window-work.ts";
import { windowSystem } from "../../gui/internal/window-system.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

test("unchanged window pixels are reused and invalidation replaces the owned raster", () => {
  const surface = kit.MakeSurface(400, 240)!;
  const text = new SkiaText(kit, { ui: face, mono: face });
  const renderer = new SkiaWidgetRenderer();
  const root = new Window({ frame: { name: "Cache", width: 240, height: 180 } });
  const caption = new Box().text("First");
  root.child(caption);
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
        viewportWidth: 400,
        viewportHeight: 240,
        containingWidth: 400,
        containingHeight: 240,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  };
  const mounted = root.mount(renderer, target);
  const tree = renderer.tree(root.frameId());
  root.reveal(false);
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
      width: 400,
      height: 240,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    });
  };
  try {
    const first = draw();
    expect(tree.cachedPicture).not.toBeNull();
    expect(draw()).toEqual(first);
    expect(walks).toBe(1);
    caption.text("Second");
    mounted.flush();
    expect(draw()).not.toEqual(first);
    expect(walks).toBe(2);
    draw();
    expect(walks).toBe(2);
    // Native async producers (caret, image decode, canvas commits) notify only
    // their own tree. No scene patch is needed to invalidate its raster.
    tree.invalidate();
    draw();
    expect(walks).toBe(3);
    target.palette = themePalette("dark");
    const dark = draw();
    expect(walks).toBe(4);
    expect(dark).not.toEqual(first);
    draw();
    expect(walks).toBe(4);
    target.scale = 2;
    draw();
    expect(walks).toBe(5);
    root.setActive(true);
    draw();
    expect(walks).toBe(6);
    const work = ownWindowWork(root.frameId());
    try {
      work.set(true);
      windowSystem(root).applyFrameState({ notResponding: true });
      const layout = tree.layout.flush.bind(tree.layout);
      tree.layout.flush = () => {
        throw new Error("Suspended layout ran");
      };
      caption.text("Pending while suspended");
      mounted.flush();
      const stalled = draw();
      expect(walks).toBe(6);
      expect(stalled).not.toEqual(dark);
      tree.layout.flush = layout;
      work.set(false);
      windowSystem(root).applyFrameState({ notResponding: false });
      expect(draw()).not.toEqual(stalled);
      expect(walks).toBe(7);
    } finally {
      work.dispose();
    }
  } finally {
    mounted.dispose();
    expect(tree.cachedPicture).toBeNull();
    text.dispose();
    surface.dispose();
  }
});
