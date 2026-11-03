import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/toolkit.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { SkiaWindowEffects } from "./skia-window-effects.ts";
import { SkiaText } from "./skia-text.ts";
import { themePalette } from "../theme-palette.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

test("a completed reveal requests a live frame after snapshot content changes", async () => {
  const surface = kit.MakeSurface(100, 100)!;
  const text = new SkiaText(kit, { ui: face });
  const renderer = new SkiaWidgetRenderer();
  const root = new Box().w(100).h(100);
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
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
  const tree = renderer.tree(root.id);
  let now = 0,
    invalidations = 0,
    version = 0;
  const painted: number[] = [];
  const effects = new SkiaWindowEffects(
    kit,
    {
      program: () => ({ delete() {} }),
      buffer: () => ({ delete() {} }),
      draw() {},
    },
    () => [tree],
    () => invalidations++,
    () => now,
    () => false,
  );
  const paint = () =>
    effects.paint(surface.getCanvas(), [tree], 1, 100, 100, () => painted.push(version));
  try {
    tree.flush();
    paint(); // Establish a frame target before asking for effects.
    painted.length = 0;
    const revealed = effects.reveal([root.id]);
    expect(invalidations).toBe(1);
    paint();
    expect(painted).toEqual([0]); // Snapshot.
    version = 1; // Resources arrive while the animation is using that snapshot.
    now = 2000;
    paint();
    expect(await revealed).toBe(true);
    expect(effects.animating).toBe(false);
    expect(painted).toEqual([0]);
    expect(invalidations).toBe(2); // The desktop must draw even with no timers/input.
    paint();
    expect(painted).toEqual([0, 1]);
  } finally {
    effects.dispose();
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
