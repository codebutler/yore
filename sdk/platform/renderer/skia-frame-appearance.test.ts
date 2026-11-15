import { expect, test } from "bun:test";
import { required } from "../../std/testing/required.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Window, windowSystem } from "../../gui/internal/widgets/window.ts";
import { themePalette } from "../theme-palette.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const uiFont = required(CORE_FONT_ASSETS.ui[0], "CanvasKit appearance UI font");
const face = new Uint8Array(readFileSync(new URL(`../../../${uiFont.path}`, import.meta.url)))
  .buffer;

test("Skia realizes appearance({ mobileClusterSeparator }) over the mount option", () => {
  const surface = required(kit.MakeSurface(400, 300), "CanvasKit appearance surface");
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const root = new Window({
    frame: {
      name: "Stacked",
      width: 200,
      height: 160,
      mobile: true,
      mobileClusterSeparator: "subtle",
    },
  }).child(new Box());
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    clock: { now: () => 0 },
    invalidate: () => {},
    left: 0,
    top: 0,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 400,
        viewportHeight: 300,
        containingWidth: 400,
        containingHeight: 300,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  } as never);
  try {
    const tree = renderer.tree(windowSystem(root).frameId());
    const separator = () => {
      tree.flush();
      return tree.layout.get(tree.scene.rootId).paint.borderTop;
    };
    const subtle = separator();
    expect(subtle?.width).toBe(1);
    root.appearance({ mobileClusterSeparator: "strong" });
    const strong = separator();
    expect(strong?.width).toBe(1);
    expect(strong?.color).not.toEqual(subtle?.color);
    root.appearance({ mobileClusterSeparator: null });
    expect(separator()?.width ?? 0).toBe(0);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
