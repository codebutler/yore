import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box, Window } from "../../gui/toolkit.ts";
import { SkiaWidgetRenderer, type SkiaTree } from "./skia-renderer.ts";
import { SkiaWindowEffects } from "./skia-window-effects.ts";
import { SkiaDesktopEffects } from "./skia-desktop-effects.ts";
import {
  FULL_DAMAGE,
  NO_DAMAGE,
  WINDOW_PICTURE_GUTTER,
  type OutputDamage,
} from "./output-damage.ts";
import type { EffectMeshResource, SkiaEffectMeshBackend } from "./skia-effect-mesh.ts";
import type { Rect } from "./types.ts";
import { WINDOW_PACED_MORPH_MS, windowMoveProgress, windowPacedStep } from "./window-motion.ts";
import { SkiaText } from "./skia-text.ts";
import { themePalette } from "../theme-palette.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

test("a completed reveal requests a live frame after snapshot content changes", async () => {
  const surface = requireFixture(
    kit.MakeSurface(100, 100),
    "skia-window-effects.test.ts:21: expected kit.MakeSurface(100, 100)",
  );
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
  const paint = () => {
    effects.paint(surface.getCanvas(), [tree], 1, 100, 100, () => painted.push(version));
  };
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
  const surface = requireFixture(
    kit.MakeSurface(300, 100),
    "skia-window-effects.test.ts:92: expected kit.MakeSurface(300, 100)",
  );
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

function mountTree(width = 100, height = 100, root: Box | Window = new Box().w(width).h(height)) {
  const surface = requireFixture(
    kit.MakeSurface(width, height),
    "skia-window-effects.test.ts:168: expected kit.MakeSurface(width, height)",
  );
  const text = new SkiaText(kit, { ui: face });
  const renderer = new SkiaWidgetRenderer();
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
  const tree = renderer.tree(root instanceof Window ? root.frameId() : root.id);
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
  const paint = () => {
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
      tree.paintCached(canvas);
    });
  };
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

test("a paced window's animation goes on until its last picture is there", () => {
  const view = mountTree();
  const clock = { now: 0 };
  const { effects } = effectsFor(view.tree, clock);
  const paint = () => {
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
      tree.paintCached(canvas);
    });
  };
  let ended = 0;
  let drawn: Rect | null = { left: 0, top: 0, width: 100, height: 100 };
  view.tree.pacer = {
    frame: (wanted) => ({ frame: drawn ?? wanted, waiting: drawn !== null }),
    end: () => void ended++,
  };
  try {
    paint();
    void effects.morphResize(view.root.id, () => {
      view.root.w(50).h(50);
      view.tree.flush();
    });
    paint();
    clock.now = 5000;
    paint();
    // Its time is over, and it is still as large as its picture.
    expect({ running: effects.animating, ended }).toEqual({ running: true, ended: 0 });
    expect(view.tree.effectGeometry).toMatchObject({ width: 100, height: 100 });
    // Its pictures come again: it goes the rest of its way, at its own pace.
    drawn = null;
    clock.now = 5016;
    paint();
    expect(effects.animating).toBe(true);
    while (effects.animating && clock.now < 5500) {
      clock.now += 16;
      paint();
    }
    expect({ running: effects.animating, ended }).toEqual({ running: false, ended: 1 });
    expect(view.tree.effectGeometry).toBeNull();
  } finally {
    effects.dispose();
    view.dispose();
  }
});

test("a paced window's animation takes no leap while its program draws", () => {
  const win = new Window({
    frame: { name: "paced", noTitlebar: true, left: 0, top: 0, width: 100, height: 100 },
  });
  const view = mountTree(100, 100, win);
  win.reveal(false);
  // Nobody holds its first paint back here.
  view.tree.noteShown(false);
  view.tree.flush();
  const clock = { now: 0 };
  const { effects } = effectsFor(view.tree, clock);
  const paint = () => {
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
      tree.paintCached(canvas);
    });
  };
  // A program that takes 133 ms to its first picture and 33 to each other.
  let picture = { left: 0, top: 0, width: 100, height: 100 };
  let ask: { frame: typeof picture; due: number } | null = null;
  let pictures = 0;
  view.tree.pacer = {
    frame: (wanted) => {
      if (ask && clock.now >= ask.due) {
        picture = ask.frame;
        ask = null;
        pictures++;
      }
      if (!ask && wanted.width !== picture.width)
        ask = { frame: { ...wanted }, due: clock.now + (pictures ? 33 : 133) };
      return { frame: picture, waiting: ask !== null };
    },
    end() {},
  };
  try {
    paint();
    void effects.morphResize(win.frameId(), () => {
      win.setGeometry({ width: 50, height: 50 });
    });
    let last = 100;
    let leap = 0;
    while (clock.now === 0 || effects.animating) {
      paint();
      const width = view.tree.effectGeometry?.width ?? (effects.animating ? last : 50);
      leap = Math.max(leap, last - width);
      last = width;
      clock.now += 16;
      expect(clock.now).toBeLessThan(600);
    }
    expect(last).toBe(50);
    // No more than a quarter of its 50 pixels' way at once.
    expect(leap).toBeLessThan(12.5);
    expect(pictures).toBeGreaterThan(7);
  } finally {
    effects.dispose();
    view.dispose();
  }
});

test("a picture that comes late is not caught up with in one step", () => {
  expect([16, 40, 60, 100].map(windowPacedStep)).toEqual([16, 40, 40, 50]);
  // A third of a second late, it still goes on no further than the longest
  // step: a fifth of the way there.
  expect(windowPacedStep(300)).toBe(60);
  expect(windowPacedStep(5000)).toBe(60);
  let leap = 0;
  for (let at = 0; at <= WINDOW_PACED_MORPH_MS; at += 5)
    leap = Math.max(
      leap,
      windowMoveProgress(Math.min(1, (at + windowPacedStep(300)) / WINDOW_PACED_MORPH_MS)) -
        windowMoveProgress(at / WINDOW_PACED_MORPH_MS),
    );
  expect(leap).toBeLessThan(0.4);
});

test("an animation that turns back goes on from where the window is", async () => {
  const win = new Window({
    frame: { name: "turning", noTitlebar: true, left: 0, top: 0, width: 100, height: 100 },
  });
  const view = mountTree(100, 100, win);
  win.reveal(false);
  view.tree.noteShown(false);
  view.tree.flush();
  const clock = { now: 0 };
  const { effects } = effectsFor(view.tree, clock);
  const paint = () => {
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
      tree.paintCached(canvas);
    });
  };
  const to = (size: number) =>
    effects.morphResize(win.frameId(), () => {
      win.setGeometry({ width: size, height: size });
    });
  let ended = 0;
  view.tree.pacer = {
    frame: (wanted) => ({ frame: wanted, waiting: false }),
    end: () => void ended++,
  };
  const width = () => view.tree.rect(win.frameId()).width;
  try {
    paint();
    const first = to(50);
    paint();
    for (const now of [16, 32, 48, 64, 80, 96, 112, 128]) {
      clock.now = now;
      paint();
    }
    const there = width();
    expect(there).toBeGreaterThan(50);
    expect(there).toBeLessThan(100);
    void to(100);
    await first;
    // Not at the end of the way it left, before or after the next frame.
    expect({ width: width(), ended }).toEqual({ width: there, ended: 0 });
    paint();
    let last = width();
    expect(Math.abs(last - there)).toBeLessThan(5);
    while (effects.animating) {
      clock.now += 16;
      paint();
      expect(width()).toBeGreaterThanOrEqual(last);
      last = width();
      expect(clock.now).toBeLessThan(2000);
    }
    expect({ width: width(), ended, own: view.tree.effectGeometry }).toEqual({
      width: 100,
      ended: 1,
      own: null,
    });
    // One that never starts leaves nothing of the way behind.
    void to(50);
    paint();
    clock.now += 60;
    paint();
    void to(100);
    effects.dispose();
    expect(view.tree.effectGeometry).toBeNull();
  } finally {
    effects.dispose();
    view.dispose();
  }
});

test("every run kind is held as a run and reads full while queued and running", async () => {
  const target = { left: 0, top: 90, width: 10, height: 10 };
  // A row returns a promise only for its own assertions, awaited before the
  // row ends; the effects' own promises settle when a run ends, which these
  // rows never reach.
  type Start = (effects: SkiaWindowEffects, id: number, paint: () => void) => Promise<void> | void;
  const kinds: [string, Start][] = [
    ["genie", (e, id) => void e.genieMinimize(id, target, [id])],
    [
      "flip",
      (e, id) => {
        e.flip([id], target, "minimize", () => {});
      },
    ],
    [
      "dissolve",
      (e, id) => {
        e.dissolve("burn", [id]);
      },
    ],
    ["reveal", (e, id) => void e.reveal([id])],
    [
      "sheet",
      (e, id) =>
        void e.sheet(
          id,
          () => target,
          "minimize",
          () => {},
        ),
    ],
    ["morph", (e, id) => void e.morphResize(id, () => {})],
    ["reverse restore", (e, id) => void e.genieRestore(id, target, [id])],
    [
      "close capture → dissolve",
      async (e, id, paint) => {
        const captured = e.prepareCloseCapture([id]);
        paint(); // Captures off screen; nothing runs yet.
        await captured;
        expect(e.animating).toBe(false);
        e.dissolve("fade", [id]);
      },
    ],
    [
      "supersede",
      async (e, id) => {
        const first = e.genieMinimize(id, target, [id]);
        e.flip([id], target, "minimize", () => {});
        // The second run of the window ends the first, unplayed.
        expect(await first).toBe(false);
      },
    ],
  ];
  for (const [kind, start] of kinds) {
    const view = mountTree();
    const clock = { now: 0 };
    const { effects } = effectsFor(view.tree, clock);
    const paint = () => {
      effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
        tree.paintCached(canvas);
      });
    };
    try {
      paint(); // `hostsEnabled` needs a painted frame.
      expect(effects.animating).toBe(false);
      const checks = start(effects, view.root.id, paint);
      await Promise.resolve();
      // Queued: `animating` is true only while a run (or wobble) is held.
      expect({ kind, animating: effects.animating }).toEqual({ kind, animating: true });
      expect({ kind, damage: effects.outputDamage() }).toEqual({ kind, damage: FULL_DAMAGE });
      effects.advance([view.tree]);
      expect({ kind, damage: effects.outputDamage() }).toEqual({ kind, damage: FULL_DAMAGE });
      // Started inside this paint: still held, and full until an `advance`
      // plans it.
      paint();
      expect({ kind, animating: effects.animating }).toEqual({ kind, animating: true });
      expect({ kind, damage: effects.outputDamage() }).toEqual({ kind, damage: FULL_DAMAGE });
      // The row's own assertions, before it ends.
      if (checks) await settlesWithin(checks, 1000, kind);
    } finally {
      effects.dispose();
      view.dispose();
    }
  }
});

/** `promise`, or a rejection naming `what` after `ms`. */
async function settlesWithin<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${what}: not settled after ${String(ms)} ms`));
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The window's snapshot rect: its frame with the shadow gutter. */
function snapshotRect(tree: SkiaTree): Rect {
  const r = tree.rect(tree.scene.rootId);
  const g = WINDOW_PICTURE_GUTTER;
  return {
    left: r.left - g,
    top: r.top - g,
    right: r.right + g,
    bottom: r.bottom + g,
    width: r.width + g * 2,
    height: r.height + g * 2,
  };
}

/** True when one rect of `damage` holds all of `inner`. */
function holds(damage: OutputDamage, inner: Rect): boolean {
  return (
    damage.kind === "rects" &&
    damage.rects.some(
      (r) =>
        r.left <= inner.left &&
        r.top <= inner.top &&
        r.right >= inner.right &&
        r.bottom >= inner.bottom,
    )
  );
}

test("the frame after a run finishes repaints its last draw and window exactly once", async () => {
  const view = mountTree();
  const clock = { now: 0 };
  const { effects } = effectsFor(view.tree, clock);
  const paint = () => {
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
      tree.paintCached(canvas);
    });
  };
  try {
    paint();
    const revealed = effects.reveal([view.root.id]);
    paint();
    clock.now = 5000;
    paint(); // The last animated frame: the run finishes inside it.
    expect(await revealed).toBe(true);
    expect(effects.animating).toBe(false);
    // The live window replaces the snapshot, where the snapshot was.
    expect(holds(effects.outputDamage(), snapshotRect(view.tree))).toBe(true);
    // Reading it twice does not consume it.
    expect(holds(effects.outputDamage(), snapshotRect(view.tree))).toBe(true);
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
  const paint = () => {
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
      painted.push(tree.scene.rootId);
      tree.paintCached(canvas);
    });
  };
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
    // The frame after the run: its last mesh and the window's place.
    const after = effects.outputDamage();
    expect(holds(after, snapshotRect(view.tree))).toBe(true);
    expect(holds(after, { left: 0, top: 90, right: 10, bottom: 100, width: 10, height: 10 })).toBe(
      true,
    );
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
  const paint = () => {
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
      tree.paintCached(canvas);
    });
  };
  try {
    paint(); // `hostsEnabled` needs a painted frame.
    const captured = effects.prepareCloseCapture([view.root.id]);
    expect(effects.outputDamage()).toBe(FULL_DAMAGE);
    paint(); // Captures off screen.
    const release = await captured;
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

test("a wobble cancelled between frames repaints its mesh once", () => {
  const view = mountTree();
  const clock = { now: 0 };
  const { effects } = effectsFor(view.tree, clock);
  const paint = () => {
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
      tree.paintCached(canvas);
    });
  };
  try {
    paint();
    const gesture = requireFixture(
      effects.wobble([view.root.id], { x: 10, y: 5 }),
      "skia-window-effects.test.ts:353: expected effects.wobble([view.root.id], { x: 10, y: 5 })",
    );
    expect(effects.outputDamage()).toBe(FULL_DAMAGE);
    paint(); // Draws the warped mesh.
    gesture.cancel();
    expect(effects.animating).toBe(false);
    // The mesh is still on screen, and the window's live place.
    expect(holds(effects.outputDamage(), snapshotRect(view.tree))).toBe(true);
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
  const paint = () => {
    desktop.paint(view.surface.getCanvas(), () => view.surface.makeImageSnapshot(), 100, 100, 1);
  };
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

/** A mesh backend that records each draw's vertex bounds (desktop CSS px). */
function recordingBackend() {
  const vertices = new WeakMap<EffectMeshResource, Float32Array>();
  const draws: Rect[] = [];
  const backend: SkiaEffectMeshBackend = {
    program: () => ({ delete() {} }),
    buffer: (_canvas, data) => {
      const resource = { delete() {} };
      vertices.set(resource, data.slice());
      return resource;
    },
    draw(_canvas, _program, buffer) {
      const data = requireFixture(
        vertices.get(buffer),
        "Expected benchmark fixture: vertices.get(buffer)",
      );
      let left = Infinity,
        top = Infinity,
        right = -Infinity,
        bottom = -Infinity;
      for (let i = 0; i < data.length; i += 6) {
        left = Math.min(left, data[i]);
        right = Math.max(right, data[i]);
        top = Math.min(top, data[i + 1]);
        bottom = Math.max(bottom, data[i + 1]);
      }
      draws.push({ left, top, right, bottom, width: right - left, height: bottom - top });
    },
  };
  return { backend, draws };
}

test("genie frame damage covers this and the previous mesh", () =>
  fixturePromise(() => {
    const view = mountTree(400, 300);
    view.tree.effectGeometry = { left: 100, top: 60, width: 120, height: 100 };
    view.tree.flush();
    const clock = { now: 0 };
    const { backend, draws } = recordingBackend();
    const effects = new SkiaWindowEffects(
      kit,
      backend,
      () => [view.tree],
      () => {},
      () => clock.now,
      () => false,
    );
    const frame = () => {
      effects.advance([view.tree]);
      const damage = effects.outputDamage();
      draws.length = 0;
      effects.paint(view.surface.getCanvas(), [view.tree], 1, 400, 300, (tree, canvas) => {
        tree.paintCached(canvas);
      });
      return { damage, mesh: draws.slice() };
    };
    const target = { left: 300, top: 280, width: 60, height: 20 };
    try {
      frame();
      void effects.genieMinimize(view.root.id, target, [view.root.id]);
      // The first frame captures the window: full.
      let last = frame();
      expect(last.damage).toBe(FULL_DAMAGE);
      expect(last.mesh.length).toBe(1);
      const capture = snapshotRect(view.tree);
      let bounded = 0;
      for (let t = 40; t < 480; t += 40) {
        clock.now = t;
        const next = frame();
        expect(next.mesh.length).toBe(1);
        if (next.damage.kind === "full") continue; // Its last frame settles inside paint.
        bounded++;
        expect(holds(next.damage, next.mesh[0])).toBe(true); // This frame's mesh.
        expect(holds(next.damage, last.mesh[0])).toBe(true); // The last frame's.
        expect(holds(next.damage, capture)).toBe(true);
        expect(
          holds(next.damage, {
            ...target,
            right: target.left + target.width,
            bottom: target.top + target.height,
          }),
        ).toBe(true);
        // Bounded, not the whole output.
        const covered = next.damage.rects.reduce(
          (box, r) => ({
            left: Math.min(box.left, r.left),
            top: Math.min(box.top, r.top),
            right: Math.max(box.right, r.right),
            bottom: Math.max(box.bottom, r.bottom),
          }),
          { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
        );
        expect(covered.left).toBeGreaterThan(60);
        expect(covered.top).toBeGreaterThan(30);
        expect(covered.right).toBeLessThan(370);
        last = next;
      }
      expect(bounded).toBeGreaterThan(5);
      expect(effects.takeOverflow()).toBe(false);
    } finally {
      effects.dispose();
      view.dispose();
    }
  }));

test("wobble damage covers displaced vertices", () => {
  const view = mountTree(400, 300);
  view.tree.effectGeometry = { left: 100, top: 80, width: 100, height: 100 };
  view.tree.flush();
  const clock = { now: 0 };
  const { backend, draws } = recordingBackend();
  const effects = new SkiaWindowEffects(
    kit,
    backend,
    () => [view.tree],
    () => {},
    () => clock.now,
    () => false,
  );
  const frame = () => {
    effects.advance([view.tree]);
    const damage = effects.outputDamage();
    draws.length = 0;
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 400, 300, (tree, canvas) => {
      tree.paintCached(canvas);
    });
    return { damage, mesh: draws.slice() };
  };
  try {
    frame();
    const live = snapshotRect(view.tree);
    const gesture = requireFixture(
      effects.wobble([view.root.id], { x: 110, y: 85 }),
      "Expected benchmark fixture: effects.wobble([view.root.id], { x: 110, y: 85 })",
    );
    let last = frame();
    // A new wobble replaces the live window: its place is repainted.
    expect(holds(last.damage, live)).toBe(true);
    expect(holds(last.damage, last.mesh[0])).toBe(true);
    let displaced = false;
    for (let step = 1; step <= 12; step++) {
      // Drag: the window moves, its springs lag behind.
      clock.now = step * 16;
      view.tree.effectGeometry = {
        left: 100 + step * 9,
        top: 80 + step * 4,
        width: 100,
        height: 100,
      };
      view.tree.flush();
      const next = frame();
      expect(next.damage.kind).toBe("rects");
      expect(next.mesh.length).toBe(1);
      expect(holds(next.damage, next.mesh[0])).toBe(true);
      expect(holds(next.damage, last.mesh[0])).toBe(true);
      // The mesh is not the rigid window: the vertices moved off it.
      const rigid = snapshotRect(view.tree);
      const mesh = next.mesh[0];
      if (Math.abs(mesh.left - rigid.left) > 2 || Math.abs(mesh.bottom - rigid.bottom) > 2)
        displaced = true;
      last = next;
    }
    expect(displaced).toBe(true);
    gesture.release();
    expect(effects.takeOverflow()).toBe(false);
  } finally {
    effects.dispose();
    view.dispose();
  }
});

/** A backend whose surface may be a CPU one: like CanvasKit's, it refuses a
 *  mesh buffer there. */
function cpuBackend(gpu: { on: boolean }) {
  const counts = { meshes: 0 };
  const backend: SkiaEffectMeshBackend = {
    available: () => gpu.on,
    program: () => ({ delete() {} }),
    buffer: () => {
      if (!gpu.on) throw new Error("effect meshes require a GPU surface");
      return { delete() {} };
    },
    draw: () => void counts.meshes++,
  };
  return { backend, counts };
}

test("effects on a surface without meshes refuse to play and land their end state", async () => {
  const view = mountTree();
  const { backend, counts } = cpuBackend({ on: false });
  const effects = new SkiaWindowEffects(
    kit,
    backend,
    () => [view.tree],
    () => {},
    () => 0,
    () => false,
  );
  const paint = () => {
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
      tree.paintCached(canvas);
    });
  };
  const target = { left: 0, top: 90, width: 10, height: 10 };
  try {
    paint();
    expect(effects.hostsEnabled()).toBe(false);
    let flipped = 0;
    effects.flip([view.root.id], target, "minimize", () => void flipped++);
    expect(flipped).toBe(1);
    expect(await effects.genieMinimize(view.root.id, target, [view.root.id], () => {})).toBe(false);
    expect(
      await effects.sheet(
        view.root.id,
        () => target,
        "restore",
        () => {},
      ),
    ).toBe(false);
    expect(await effects.reveal([view.root.id])).toBe(false);
    effects.dissolve("burn", [view.root.id]);
    expect(effects.wobble([view.root.id], { x: 10, y: 5 })).toBeNull();
    expect(effects.animating).toBe(false);
    expect(() => {
      paint();
    }).not.toThrow();
    expect(counts.meshes).toBe(0);
  } finally {
    effects.dispose();
    view.dispose();
  }
});

test("effects running when the surface loses its meshes end at their end state", async () => {
  const view = mountTree();
  const gpu = { on: true };
  const { backend } = cpuBackend(gpu);
  const clock = { now: 0 };
  const effects = new SkiaWindowEffects(
    kit,
    backend,
    () => [view.tree],
    () => {},
    () => clock.now,
    () => false,
  );
  const paint = () => {
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
      tree.paintCached(canvas);
    });
  };
  const target = { left: 0, top: 90, width: 10, height: 10 };
  try {
    paint();
    let minimized = 0;
    const genie = effects.genieMinimize(
      view.root.id,
      target,
      [view.root.id],
      () => void minimized++,
    );
    paint(); // Captured and drawn once.
    clock.now = 50;
    paint();
    expect(effects.animating).toBe(true);
    // The context is lost and the presentation comes back on the CPU.
    gpu.on = false;
    clock.now = 100;
    effects.advance([view.tree]);
    expect(() => {
      paint();
    }).not.toThrow();
    expect(await genie).toBe(true);
    expect(minimized).toBe(1);
    expect(effects.animating).toBe(false);
    expect(effects.hostsEnabled()).toBe(false);
    // The frame after repaints what the genie drew.
    expect(effects.outputDamage()).not.toBe(NO_DAMAGE);
  } finally {
    effects.dispose();
    view.dispose();
  }
});

test("the cube refuses a surface without meshes and ends unplayed when it loses them", async () => {
  const view = mountTree();
  const gpu = { on: false };
  const { backend } = cpuBackend(gpu);
  const desktop = new SkiaDesktopEffects(
    kit,
    backend,
    () => {},
    () => 0,
    () => false,
  );
  const paint = () => {
    desktop.paint(view.surface.getCanvas(), () => view.surface.makeImageSnapshot(), 100, 100, 1);
  };
  try {
    expect(desktop.enabled()).toBe(false);
    expect(await desktop.cube(1, () => {})).toBe(false);
    gpu.on = true;
    const turned = desktop.cube(1, () => {});
    paint(); // Captures the first face and advances.
    gpu.on = false;
    expect(() => {
      paint();
    }).not.toThrow();
    expect(await turned).toBe(false);
    expect(desktop.animating).toBe(false);
    expect(desktop.outputDamage()).toBe(FULL_DAMAGE);
  } finally {
    desktop.dispose();
    view.dispose();
  }
});

/** Hide the root's layout until `laidOut.on`, as a window whose layout
 *  worker has not answered yet. Returns the restore. */
function withoutFirstLayout(tree: SkiaTree, laidOut: { on: boolean }): () => void {
  const layout = tree.layout;
  const has = layout.has.bind(layout);
  Object.defineProperty(layout, "has", {
    configurable: true,
    value: (id: number) => (laidOut.on || id !== tree.scene.rootId) && has(id),
  });
  return () => delete (layout as { has?: unknown }).has;
}

test("a run waiting for its window's first layout keeps waiting, within its bound, then plays", async () => {
  const view = mountTree();
  const clock = { now: 1000 };
  const { effects } = effectsFor(view.tree, clock);
  const paint = () => {
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
      tree.paintCached(canvas);
    });
  };
  const frame = () => {
    effects.advance([view.tree]);
    paint();
  };
  const laidOut = { on: true };
  let restore = () => {};
  try {
    paint();
    laidOut.on = false;
    restore = withoutFirstLayout(view.tree, laidOut);
    let minimized = 0;
    let settled: boolean | undefined;
    const genie = effects.genieMinimize(
      view.root.id,
      { left: 0, top: 90, width: 10, height: 10 },
      [view.root.id],
      () => void minimized++,
    );
    void genie.then((played) => void (settled = played));
    // Frames go by, past the run's duration but inside the wait's bound,
    // with no layout yet.
    for (const now of [1300, 1600, 1950]) {
      clock.now = now;
      frame();
    }
    await Promise.resolve();
    expect(minimized).toBe(0);
    expect(settled).toBeUndefined();
    expect(effects.animating).toBe(true);
    // The layout lands: the run starts there and plays its whole length.
    laidOut.on = true;
    clock.now = 1990;
    frame();
    expect(effects.animating).toBe(true);
    expect(minimized).toBe(0);
    clock.now = 20_000;
    frame();
    expect(await genie).toBe(true);
    expect(minimized).toBe(1);
  } finally {
    restore();
    effects.dispose();
    view.dispose();
  }
});

test("a sheet whose window never gets a first layout lands its end state after a bounded wait", async () => {
  const view = mountTree();
  const clock = { now: 1000 };
  const { effects, counts } = effectsFor(view.tree, clock);
  const paint = () => {
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
      tree.paintCached(canvas);
    });
  };
  const frame = () => {
    effects.advance([view.tree]);
    paint();
  };
  const laidOut = { on: true };
  let restore = () => {};
  try {
    paint();
    laidOut.on = false;
    restore = withoutFirstLayout(view.tree, laidOut);
    const steps: number[] = [];
    const sheet = effects.sheet(
      view.root.id,
      () => ({ left: 0, top: 0, width: 10, height: 10 }),
      "minimize",
      (progress) => void steps.push(progress),
    );
    clock.now = 1500;
    frame();
    expect(effects.animating).toBe(true);
    expect(effects.outputDamage()).toBe(FULL_DAMAGE);
    // A second past its queueing, with still no layout, the wait ends: the
    // run lands its end state at once, never drawing a mesh.
    clock.now = 2000;
    frame();
    expect(await sheet).toBe(true);
    expect(steps).toEqual([1]);
    expect(effects.animating).toBe(false);
    expect(counts.meshes).toBe(0);
    // The waiting frames left the window out unbounded, so the frame after
    // repaints whole; then the effects are idle.
    clock.now = 2016;
    effects.advance([view.tree]);
    expect(effects.outputDamage()).toBe(FULL_DAMAGE);
    paint();
    clock.now = 2032;
    effects.advance([view.tree]);
    expect(effects.outputDamage()).toBe(NO_DAMAGE);
    paint();
  } finally {
    restore();
    effects.dispose();
    view.dispose();
  }
});

test("a genie whose window never gets a first layout completes once, after a bounded wait", async () => {
  const view = mountTree();
  const clock = { now: 1000 };
  const { effects } = effectsFor(view.tree, clock);
  const frame = () => {
    effects.advance([view.tree]);
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
      tree.paintCached(canvas);
    });
  };
  const laidOut = { on: true };
  let restore = () => {};
  try {
    frame();
    laidOut.on = false;
    restore = withoutFirstLayout(view.tree, laidOut);
    let minimized = 0;
    const genie = effects.genieMinimize(
      view.root.id,
      { left: 0, top: 90, width: 10, height: 10 },
      [view.root.id],
      () => void minimized++,
    );
    clock.now = 1999;
    frame();
    expect(effects.animating).toBe(true);
    clock.now = 2000;
    frame();
    // Its completion runs once, and the run reports played, so policy does
    // not queue a flip to wait again.
    expect(await genie).toBe(true);
    expect(minimized).toBe(1);
    expect(effects.animating).toBe(false);
    clock.now = 2016;
    frame();
    expect(minimized).toBe(1);
  } finally {
    restore();
    effects.dispose();
    view.dispose();
  }
});

test("a restore that lands without a first layout releases the minimized snapshot", async () => {
  const view = mountTree();
  const clock = { now: 1000 };
  const { effects } = effectsFor(view.tree, clock);
  // Every snapshot the effects take, live until deleted.
  const canvas = view.surface.getCanvas();
  const live = new Set<object>();
  const makeSurface = canvas.makeSurface.bind(canvas);
  canvas.makeSurface = (info) => {
    const surface = makeSurface(info);
    if (!surface) return surface;
    const snapshot = surface.makeImageSnapshot.bind(surface);
    surface.makeImageSnapshot = (...args) => {
      const image = snapshot(...args);
      live.add(image);
      const remove = image.delete.bind(image);
      image.delete = () => {
        live.delete(image);
        remove();
      };
      return image;
    };
    return surface;
  };
  const frame = () => {
    effects.advance([view.tree]);
    effects.paint(canvas, [view.tree], 1, 100, 100, (tree, target) => {
      tree.paintCached(target);
    });
  };
  const target = { left: 0, top: 90, width: 10, height: 10 };
  const laidOut = { on: true };
  let restore = () => {};
  try {
    frame();
    const minimized = effects.genieMinimize(view.root.id, target, [view.root.id], () => {
      view.tree.visible = false;
    });
    frame();
    clock.now = 5000;
    frame();
    expect(await minimized).toBe(true);
    frame();
    // The minimized window's snapshot is held for its restore.
    expect(live.size).toBe(1);
    view.tree.visible = true;
    laidOut.on = false;
    restore = withoutFirstLayout(view.tree, laidOut);
    const restored = effects.genieRestore(view.root.id, target, [view.root.id]);
    clock.now = 5500;
    frame();
    expect(effects.animating).toBe(true);
    clock.now = 6000;
    frame();
    expect(await restored).toBe(true);
    expect(effects.animating).toBe(false);
    // Landed without playing: the snapshot it would have flown is released,
    // not left for a later restore to fly a stale picture.
    expect(live.size).toBe(0);
  } finally {
    restore();
    effects.dispose();
    view.dispose();
  }
});

test("a flip calls its completion exactly once, played or not", async () => {
  const target = { left: 0, top: 90, width: 10, height: 10 };
  const settle = async () => {
    for (let i = 0; i < 3; i++) await Promise.resolve();
  };
  // Played.
  {
    const view = mountTree();
    const clock = { now: 0 };
    const { effects } = effectsFor(view.tree, clock);
    const frame = () => {
      effects.advance([view.tree]);
      effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
        tree.paintCached(canvas);
      });
    };
    try {
      frame();
      let done = 0;
      effects.flip([view.root.id], target, "minimize", () => void done++);
      frame();
      clock.now = 5000;
      frame();
      await settle();
      expect(done).toBe(1);
    } finally {
      effects.dispose();
      view.dispose();
    }
  }
  // Superseded by a second flip of the same window.
  {
    const view = mountTree();
    const clock = { now: 0 };
    const { effects } = effectsFor(view.tree, clock);
    const frame = () => {
      effects.advance([view.tree]);
      effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
        tree.paintCached(canvas);
      });
    };
    try {
      frame();
      let first = 0,
        second = 0;
      effects.flip([view.root.id], target, "minimize", () => void first++);
      frame();
      effects.flip([view.root.id], target, "restore", () => void second++);
      await settle();
      expect(first).toBe(1);
      frame(); // The restore starts.
      clock.now = 5000;
      frame();
      await settle();
      expect([first, second]).toEqual([1, 1]);
    } finally {
      effects.dispose();
      view.dispose();
    }
  }
  // No such window.
  {
    const view = mountTree();
    const { effects } = effectsFor(view.tree, { now: 0 });
    try {
      let done = 0;
      effects.flip([view.root.id + 1000], target, "minimize", () => void done++);
      await settle();
      expect(done).toBe(1);
    } finally {
      effects.dispose();
      view.dispose();
    }
  }
  // Disposed host.
  {
    const view = mountTree();
    const { effects } = effectsFor(view.tree, { now: 0 });
    try {
      effects.dispose();
      let done = 0;
      effects.flip([view.root.id], target, "minimize", () => void done++);
      await settle();
      expect(done).toBe(1);
    } finally {
      view.dispose();
    }
  }
  // Disposed mid-flip.
  {
    const view = mountTree();
    const clock = { now: 0 };
    const { effects } = effectsFor(view.tree, clock);
    try {
      effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
        tree.paintCached(canvas);
      });
      let done = 0;
      effects.flip([view.root.id], target, "minimize", () => void done++);
      effects.dispose();
      await settle();
      expect(done).toBe(1);
    } finally {
      view.dispose();
    }
  }
});

test("a wobble drawn before dispose leaves its settle damage", () => {
  const view = mountTree();
  const clock = { now: 0 };
  const { effects } = effectsFor(view.tree, clock);
  try {
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
      tree.paintCached(canvas);
    });
    expect(effects.wobble([view.root.id], { x: 10, y: 5 })).not.toBeNull();
    clock.now = 16;
    effects.advance([view.tree]);
    effects.paint(view.surface.getCanvas(), [view.tree], 1, 100, 100, (tree, canvas) => {
      tree.paintCached(canvas);
    });
    effects.dispose();
    // No plan of a disposed host's: what is left is its settle damage.
    effects.advance([view.tree]);
    // Ended like any wobble: the next frame repaints what its mesh covered.
    expect(effects.animating).toBe(false);
    expect(holds(effects.outputDamage(), snapshotRect(view.tree))).toBe(true);
  } finally {
    view.dispose();
  }
});
