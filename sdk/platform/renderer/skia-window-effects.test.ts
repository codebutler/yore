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

test("a wobble leaves out companions that are not shown, and drops one that closes", () => {
  // Amp's drag carries its whole docked tree, the closed Sequencer included.
  // Only the grabbed window is required; a hidden companion must not end the
  // wobble for the windows that are on screen.
  const surface = kit.MakeSurface(300, 100)!;
  const text = new SkiaText(kit, { ui: face });
  const renderer = new SkiaWidgetRenderer();
  const mountBox = (left: number) => {
    const box = new Box().w(100).h(100);
    const mounted = box.mount(renderer, {
      kit,
      surface,
      text,
      scale: 1,
      palette: themePalette("light"),
      environment: {
        typography: { family: "ui", size: 14 },
        metrics: {
          viewportWidth: 300,
          viewportHeight: 100,
          containingWidth: 300,
          containingHeight: 100,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
      },
    });
    const tree = renderer.tree(box.id);
    tree.effectGeometry = { left, top: 0, width: 100, height: 100 };
    tree.flush();
    return { box, mounted, tree };
  };
  const lead = mountBox(0),
    viz = mountBox(100),
    sequencer = mountBox(200);
  sequencer.tree.visible = false;
  const all = [lead.tree, viz.tree, sequencer.tree];
  let meshes = 0;
  const effects = new SkiaWindowEffects(
    kit,
    {
      program: () => ({ delete() {} }),
      buffer: () => ({ delete() {} }),
      draw: () => void meshes++,
    },
    () => all,
    () => {},
    () => 0,
    () => false,
  );
  const paint = () => {
    meshes = 0;
    effects.paint(surface.getCanvas(), all, 1, 300, 100, () => {});
  };
  try {
    paint();
    const gesture = effects.wobble([lead.box.id, viz.box.id, sequencer.box.id], { x: 10, y: 5 });
    expect(gesture).not.toBeNull();
    paint();
    expect(effects.animating).toBe(true);
    expect(meshes).toBe(2); // Amp and Viz, one mesh each; the Sequencer is not shown.

    viz.tree.visible = false; // A companion closes mid-gesture.
    paint();
    expect(effects.animating).toBe(true);
    expect(meshes).toBe(1);

    lead.tree.visible = false; // The grabbed window goes: nothing left to wobble.
    paint();
    expect(effects.animating).toBe(false);
  } finally {
    effects.dispose();
    for (const m of [lead, viz, sequencer]) m.mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
