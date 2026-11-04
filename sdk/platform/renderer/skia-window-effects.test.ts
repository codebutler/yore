import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/toolkit.ts";
import { SkiaWidgetRenderer, type SkiaTree } from "./skia-renderer.ts";
import { SkiaWindowEffects } from "./skia-window-effects.ts";
import { SkiaDesktopEffects } from "./skia-desktop-effects.ts";
import { FULL_DAMAGE, NO_DAMAGE } from "./output-damage.ts";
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

function mountTree(width = 100, height = 100) {
  const surface = kit.MakeSurface(width, height)!;
  const text = new SkiaText(kit, { ui: face });
  const renderer = new SkiaWidgetRenderer();
  const root = new Box().w(width).h(height);
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: width,
        viewportHeight: height,
        containingWidth: width,
        containingHeight: height,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.id);
  tree.flush();
  return {
    surface,
    root,
    tree,
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

function effectsFor(tree: SkiaTree, clock: { now: number }) {
  const counts = { meshes: 0 };
  const effects = new SkiaWindowEffects(
    kit,
    {
      program: () => ({ delete() {} }),
      buffer: () => ({ delete() {} }),
      draw: () => void counts.meshes++,
    },
    () => [tree],
    () => {},
    () => clock.now,
    () => false,
  );
  return { effects, counts };
}

test("a running genie reports full", () => {
  const view = mountTree();
  const clock = { now: 0 };
  const { effects } = effectsFor(view.tree, clock);
  const paint = () =>
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) =>
      tree.paintCached(canvas),
    );
  try {
    paint();
    expect(effects.outputDamage()).toBe(NO_DAMAGE);
    void effects.genieMinimize(view.root.id, { left: 0, top: 90, width: 10, height: 10 }, [
      view.root.id,
    ]);
    expect(effects.outputDamage()).toBe(FULL_DAMAGE); // Queued, not started yet.
    paint();
    expect(effects.outputDamage()).toBe(FULL_DAMAGE); // Running.
    clock.now = 100;
    paint();
    expect(effects.animating).toBe(true);
    expect(effects.outputDamage()).toBe(FULL_DAMAGE);
  } finally {
    effects.dispose();
    view.dispose();
  }
});

test("the frame after a run finishes reports full exactly once", async () => {
  const view = mountTree();
  const clock = { now: 0 };
  const { effects } = effectsFor(view.tree, clock);
  const paint = () =>
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) =>
      tree.paintCached(canvas),
    );
  try {
    paint();
    const revealed = effects.reveal([view.root.id]);
    paint();
    clock.now = 5000;
    paint(); // The last animated frame: the run finishes inside it.
    expect(await revealed).toBe(true);
    expect(effects.animating).toBe(false);
    expect(effects.outputDamage()).toBe(FULL_DAMAGE); // The live window replaces the snapshot.
    expect(effects.outputDamage()).toBe(FULL_DAMAGE); // Reading it twice does not consume it.
    paint();
    expect(effects.outputDamage()).toBe(NO_DAMAGE);
    paint();
    expect(effects.outputDamage()).toBe(NO_DAMAGE);
  } finally {
    effects.dispose();
    view.dispose();
  }
});

test("idle effects with a genie-minimized window report no damage", async () => {
  const view = mountTree();
  const clock = { now: 0 };
  const { effects, counts } = effectsFor(view.tree, clock);
  const painted: number[] = [];
  const paint = () =>
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
      painted.push(tree.scene.rootId);
      tree.paintCached(canvas);
    });
  try {
    paint();
    const minimized = effects.genieMinimize(
      view.root.id,
      { left: 0, top: 90, width: 10, height: 10 },
      [view.root.id],
      () => {
        view.tree.visible = false; // The window system hides the minimized window.
      },
    );
    paint();
    clock.now = 5000;
    paint();
    expect(await minimized).toBe(true);
    expect(effects.canRepaintRegion).toBe(false); // The snapshot is retained for restore.
    expect(effects.outputDamage()).toBe(FULL_DAMAGE); // The frame after the run.
    paint();
    // Idle: the retained snapshot is drawn nowhere, so it damages nothing.
    counts.meshes = 0;
    painted.length = 0;
    expect(effects.outputDamage()).toBe(NO_DAMAGE);
    paint();
    expect(counts.meshes).toBe(0);
    expect(painted).toEqual([]);
    expect(effects.outputDamage()).toBe(NO_DAMAGE);
  } finally {
    effects.dispose();
    view.dispose();
  }
});

test("a pending close capture is full; the held close snapshot damages nothing", async () => {
  const view = mountTree();
  const clock = { now: 0 };
  const { effects, counts } = effectsFor(view.tree, clock);
  const paint = () =>
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) =>
      tree.paintCached(canvas),
    );
  try {
    paint(); // `hostsEnabled` needs a painted frame.
    const captured = effects.prepareCloseCapture!([view.root.id]);
    expect(effects.outputDamage()).toBe(FULL_DAMAGE);
    paint(); // Captures off screen.
    const release = await captured;
    expect(effects.canRepaintRegion).toBe(false); // The snapshot is held for the close.
    counts.meshes = 0;
    expect(effects.outputDamage()).toBe(NO_DAMAGE);
    paint();
    expect(counts.meshes).toBe(0);
    release();
    expect(effects.outputDamage()).toBe(NO_DAMAGE);
  } finally {
    effects.dispose();
    view.dispose();
  }
});

test("a wobble cancelled between frames reports full once", () => {
  const view = mountTree();
  const clock = { now: 0 };
  const { effects } = effectsFor(view.tree, clock);
  const paint = () =>
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) =>
      tree.paintCached(canvas),
    );
  try {
    paint();
    const gesture = effects.wobble([view.root.id], { x: 10, y: 5 })!;
    expect(effects.outputDamage()).toBe(FULL_DAMAGE);
    paint(); // Draws the warped mesh.
    gesture.cancel();
    expect(effects.animating).toBe(false);
    expect(effects.outputDamage()).toBe(FULL_DAMAGE); // The mesh is still on screen.
    paint();
    expect(effects.outputDamage()).toBe(NO_DAMAGE);
  } finally {
    effects.dispose();
    view.dispose();
  }
});

test("cube reports full while running and once after", async () => {
  const view = mountTree();
  let now = 0;
  const desktop = new SkiaDesktopEffects(
    kit,
    {
      program: () => ({ delete() {} }),
      buffer: () => ({ delete() {} }),
      draw() {},
    },
    () => {},
    () => now,
    () => false,
  );
  const paint = () =>
    desktop.paint(view.surface.getCanvas(), () => view.surface.makeImageSnapshot(), 100, 100, 1);
  try {
    paint();
    expect(desktop.outputDamage()).toBe(NO_DAMAGE);
    let advanced = 0;
    const turned = desktop.cube(1, () => void advanced++);
    expect(desktop.outputDamage()).toBe(FULL_DAMAGE);
    paint(); // Captures the first face and advances.
    expect(advanced).toBe(1);
    expect(desktop.outputDamage()).toBe(FULL_DAMAGE);
    paint(); // Captures the second face and starts.
    expect(desktop.outputDamage()).toBe(FULL_DAMAGE);
    now = 60_000;
    paint(); // The last frame: the cube finishes inside it.
    expect(await turned).toBe(true);
    expect(desktop.animating).toBe(false);
    expect(desktop.outputDamage()).toBe(FULL_DAMAGE);
    paint();
    expect(desktop.outputDamage()).toBe(NO_DAMAGE);
    paint();
    expect(desktop.outputDamage()).toBe(NO_DAMAGE);
  } finally {
    desktop.dispose();
    view.dispose();
  }
});
