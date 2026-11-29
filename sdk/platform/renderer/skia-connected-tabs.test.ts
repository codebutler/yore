import { required as requireFixture } from "../../std/testing/required.ts";
import { Color } from "../../std/color.ts";
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { signal } from "../../std/signal.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { TabbedPane } from "../../gui/internal/widgets/tabbed-pane.ts";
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

// The join is a one-pixel fact: under the selected tab the strip's rule is
// gone (the tab's window-coloured bottom edge covers it); under the others
// it runs on. Both renderers read the same recipe, so this pins Skia's half.
for (const scheme of ["light", "dark"] as const) {
  test(`Skia draws connected tabs joined to their panel (${scheme})`, () => {
    const W = 240;
    const H = 90;
    const current = signal<"a" | "b">("a");
    const tabs = new TabbedPane(
      [
        { value: "a", label: "First" },
        { value: "b", label: "Second" },
      ],
      { variant: "connected" },
    )
      .bindValue(current)
      .onChange((value) => {
        current.set(value);
      })
      .pane("a", new Box().h(40));
    const root = new Box().flow("column").w(W).h(H).p(8).background(Color.window).children([tabs]);
    const surface = requireFixture(
      kit.MakeSurface(W, H),
      "skia-connected-tabs.test.ts:41: expected kit.MakeSurface(W, H)",
    );
    const text = new SkiaText(kit, { ui: uiFont, mono: uiFont });
    const renderer = new SkiaWidgetRenderer();
    const mounted = root.mount(renderer, {
      kit,
      surface,
      text,
      palette: themePalette(scheme),
      scale: 1,
      environment: {
        typography: { family: "ui", size: 14 },
        metrics: {
          viewportWidth: W,
          viewportHeight: H,
          containingWidth: W,
          containingHeight: H,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
      },
    });
    try {
      const tree = renderer.tree(root.id);
      tree.flush();
      renderer.draw(tree);
      const rect = (id: string) => tree.layout.get(id).rect;
      const [first, second] = tabs.strip.childNodes;
      const strip = rect(tabs.strip.id);
      const selected = rect(first.id);
      const other = rect(second.id);
      // Selected: two pixels taller and one pixel over the rule.
      expect(selected.top).toBe(other.top - 2);
      expect(selected.top + selected.height).toBe(strip.top + strip.height);
      expect(other.top + other.height).toBe(strip.top + strip.height - 1);

      const image = surface.makeImageSnapshot();
      const pixels = requireFixture(
        image.readPixels(0, 0, {
          width: W,
          height: H,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-connected-tabs.test.ts:78: expected image.readPixels(0, 0, { width: W, height: H, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, ",
      );
      if (process.env.YORE_SKIA_TABS_PNG) {
        const png = requireFixture(
          image.encodeToBytes(),
          "skia-connected-tabs.test.ts:86: expected image.encodeToBytes()",
        );
        writeFileSync(`${process.env.YORE_SKIA_TABS_PNG}-${scheme}.png`, png);
      }
      image.delete();
      const at = (x: number, y: number) =>
        Array.from(pixels.slice((y * W + x) * 4, (y * W + x) * 4 + 4));
      const rule = strip.top + strip.height - 1;
      const panel = at(Math.round(selected.left + selected.width / 2), rule + 6);
      expect(at(Math.round(selected.left + selected.width / 2), rule)).toEqual(panel);
      expect(at(Math.round(other.left + other.width / 2), rule)).not.toEqual(panel);
      // The panel's side border continues the rule's colour down the frame.
      const panes = rect(tabs.panes.id);
      expect(at(Math.round(panes.left), rule + 6)).toEqual(
        at(Math.round(other.left + other.width / 2), rule),
      );
    } finally {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    }
  });
}
