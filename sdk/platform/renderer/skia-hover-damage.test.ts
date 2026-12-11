import { required as requireFixture } from "../../std/testing/required.ts";
// A pointer moving among tiles under the synchronous layout: entering a tile
// repaints that tile, and moving onto a child inside it flips only hover
// metadata that nothing paints, so the cached window is not repainted at all.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Style } from "../../gui/internal/style.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
import type { PaintCull } from "./paint-extent.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

test("hover inside a tile repaints nothing; crossing tiles repaints just the two", async () => {
  const surface = requireFixture(kit.MakeSurface(300, 200), "expected a surface");
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const tile = () =>
    new Box()
      .w(60)
      .h(60)
      .p(10)
      .flexNone()
      .background(Color.rgb(230, 230, 230))
      .hover(new Style().background(Color.rgb(180, 200, 240)))
      .child(
        new Box()
          .w(40)
          .h(40)
          .background(Color.rgb(40, 60, 120)),
      );
  const first = tile();
  const second = tile();
  const root = new Window({ frame: { name: "Hover", width: 220, height: 120 } }).child(
    new Box().flexRow().gap(20).children([first, second]),
  );
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 300,
        viewportHeight: 200,
        containingWidth: 300,
        containingHeight: 200,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.frameId());
  const culls: Array<PaintCull | undefined> = [];
  const paint = tree.painter.paint.bind(tree.painter);
  tree.painter.paint = (canvas, scene, layout, sliders, progress, cull, ...rest) => {
    culls.push(cull);
    paint(canvas, scene, layout, sliders, progress, cull, ...rest);
  };
  const draw = () => {
    renderer.draw(tree);
  };
  // What the surface shows now, without clearing it first: a skipped repaint
  // must leave exactly what a full paint draws.
  const pixels = () =>
    requireFixture(
      surface.getCanvas().readPixels(0, 0, {
        width: 300,
        height: 200,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Premul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "expected the surface's pixels",
    );
  const matchesFullPaint = async () => {
    const shown = pixels();
    tree.invalidate();
    draw();
    expect(Buffer.from(shown).equals(Buffer.from(pixels()))).toBe(true);
    await Bun.sleep(0); // a new extent snapshot follows the full frame
    draw();
  };
  const at = (box: Box, dx: number, dy: number) => {
    const rect = tree.layout.get(box.id).rect;
    renderer.pointer(tree, { type: "move", x: rect.left + dx, y: rect.top + dy, pointerId: 1 });
  };
  try {
    root.reveal(false);
    draw();
    await Bun.sleep(0); // the retained extent snapshot follows the full frame
    draw();
    // The pointer comes in over the window's background first.
    at(first, -8, -8);
    draw();
    await Bun.sleep(0);
    draw();
    const firstRect = tree.layout.get(first.id).rect;
    const secondRect = tree.layout.get(second.id).rect;

    at(first, 3, 3); // the tile's padding: the tile is hovered
    culls.length = 0;
    draw();
    // Entering it repaints the tile: the window, body and row it sits in
    // turned hovered too, and their pixels do not read that.
    expect(culls.length).toBeGreaterThan(0);
    expect(culls.every((cull) => cull !== undefined)).toBe(true);
    expect(tree.presentationPath[0]).toBe(first.id);

    // Onto the child: its hovered flag flips, but no pixel depends on it.
    at(first, 30, 30);
    expect(tree.presentationPath[0]).not.toBe(first.id);
    culls.length = 0;
    draw();
    expect(culls).toEqual([]);
    await matchesFullPaint();

    // Across to the second tile: both tiles repaint, nothing beyond them.
    at(second, 3, 3);
    culls.length = 0;
    draw();
    expect(culls.length).toBeGreaterThan(0);
    for (const cull of culls) {
      const rect = requireFixture(cull, "expected a bounded repaint").rect;
      expect(rect.left).toBeGreaterThanOrEqual(firstRect.left - 2);
      expect(rect.right).toBeLessThanOrEqual(secondRect.right + 2);
      expect(rect.top).toBeGreaterThanOrEqual(firstRect.top - 2);
      expect(rect.bottom).toBeLessThanOrEqual(secondRect.bottom + 2);
    }
    await matchesFullPaint();
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("a hover look that paints past a square tile repaints where it went, on and off", async () => {
  // At rest the tile cannot paint past its box, so its extent is the box.
  // Its hover look reaches out of it (a shadow, an outset outline): the
  // hovered frame and the frame after must both equal a full paint, so the
  // damage of each covers where the look is and where it was.
  const looks: Array<[string, Style]> = [
    ["shadow", new Style().shadow(Color.rgb(20, 20, 20), 3, 4, 6, 2)],
    ["outline", new Style().outline(Color.rgb(200, 30, 30), 2, 3)],
  ];
  for (const [look, hover] of looks) {
    const surface = requireFixture(kit.MakeSurface(300, 200), "expected a surface");
    const text = new SkiaText(kit, { ui: face, mono: face, code: face });
    const renderer = new SkiaWidgetRenderer();
    const tile = new Box()
      .w(60)
      .h(60)
      .flexNone()
      .background(Color.rgb(230, 230, 230))
      .hover(hover);
    const root = new Window({ frame: { name: "Hover", width: 220, height: 120 } }).child(
      new Box().flexRow().p(20).children([tile]),
    );
    const mounted = root.mount(renderer, {
      kit,
      surface,
      text,
      scale: 1,
      palette: themePalette("light"),
      reducedMotion: true,
      environment: {
        typography: { family: "ui", size: 14 },
        metrics: {
          viewportWidth: 300,
          viewportHeight: 200,
          containingWidth: 300,
          containingHeight: 200,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
      },
    });
    const tree = renderer.tree(root.frameId());
    const pixels = () =>
      requireFixture(
        surface.getCanvas().readPixels(0, 0, {
          width: 300,
          height: 200,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Premul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "expected the surface's pixels",
      );
    const settle = async () => {
      renderer.draw(tree);
      await Bun.sleep(0); // the retained extent snapshot follows the full frame
      renderer.draw(tree);
    };
    const step = async (dx: number, dy: number) => {
      const rect = tree.layout.get(tile.id).rect;
      renderer.pointer(tree, { type: "move", x: rect.left + dx, y: rect.top + dy, pointerId: 1 });
      renderer.draw(tree);
      const shown = pixels();
      tree.invalidate();
      renderer.draw(tree);
      const same = Buffer.from(shown).equals(Buffer.from(pixels()));
      await Bun.sleep(0);
      renderer.draw(tree);
      return same;
    };
    try {
      root.reveal(false);
      await settle();
      await step(-15, -15); // over the row, beside the tile
      await settle();
      const extent = requireFixture(tree.hitBound(tile.id), "expected the tile's extent");
      expect({ look, extent }).toEqual({ look, extent: tree.layout.get(tile.id).rect });
      expect({ look, on: await step(30, 30) }).toEqual({ look, on: true });
      expect({ look, off: await step(-15, -15) }).toEqual({ look, off: true });
    } finally {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    }
  }
});
