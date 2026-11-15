import { required as requireFixture } from "../../std/testing/required.ts";
// A note pad's ruled lines and an icon grid's cell grid on real CanvasKit:
// the same typed values the DOM lowers to background gradients (#1508).

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { TextArea } from "../../gui/internal/widgets/text-area.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const uiFont = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;
const RED = { rgb: [255, 0, 0] as const, opacity: 1 };

function render(child: Box | TextArea) {
  const root = new Box().w(100).h(100).relative().child(child);
  const surface = requireFixture(
    kit.MakeSurface(100, 100),
    "skia-note-grid-lines.test.ts:27: expected kit.MakeSurface(100, 100)",
  );
  const text = new SkiaText(kit, { ui: uiFont, handwriting: uiFont });
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 100,
        viewportHeight: 100,
        containingWidth: 100,
        containingHeight: 100,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  renderer.draw(renderer.tree(root.id));
  const image = surface.makeImageSnapshot();
  const red = (x: number, y: number) => {
    const [r, g, b] = Array.from(
      requireFixture(
        image.readPixels(x, y, {
          width: 1,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-note-grid-lines.test.ts:54: expected image.readPixels(x, y, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, ",
      ),
    );
    return r > 200 && g < 60 && b < 60;
  };
  return {
    red,
    dispose() {
      image.delete();
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("a note pad rules the last pixel row of every 24px line box from 8px down", () => {
  const note = new TextArea().ruledNote().w(100).h(100);
  widgetKernel(note).paint({ ruledLines: { color: RED, offset: 8 } });
  const frame = render(note);
  try {
    // 16px handwriting at 1.5 leading: lines at 7, 31, 55, 79 (padding box).
    for (const y of [7, 31, 55, 79]) expect([y, frame.red(50, y)]).toEqual([y, true]);
    for (const y of [8, 30, 32, 54]) expect([y, frame.red(50, y)]).toEqual([y, false]);
  } finally {
    frame.dispose();
  }
});

test("an icon grid draws a 1px line along the left and top of every 10px cell", () => {
  const grid = new Box("icon-grid").w(100).h(100);
  widgetKernel(grid).paint({ gridLines: { color: RED, spacing: 10 } });
  const frame = render(grid);
  try {
    for (const x of [0, 10, 50, 90]) expect([x, frame.red(x, 5)]).toEqual([x, true]);
    for (const x of [1, 9, 55]) expect([x, frame.red(x, 5)]).toEqual([x, false]);
    for (const y of [0, 20]) expect([y, frame.red(5, y)]).toEqual([y, true]);
  } finally {
    frame.dispose();
  }
});

test("a field whose face the host does not bundle still draws, in the UI face", () => {
  const field = new TextArea().chatFont().value("hello").w(100).h(40);
  const frame = render(field);
  frame.dispose();
});
