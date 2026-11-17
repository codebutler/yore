import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Window } from "../../gui/internal/widgets/window.ts";
import { windowSystem } from "../../gui/internal/widgets/window.ts";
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

function fixture(titlebar = false, reducedMotion = false) {
  const surface = requireFixture(
    kit.MakeSurface(300, 200),
    "skia-window-motion.test.ts:22: expected kit.MakeSurface(300, 200)",
  );
  const text = new SkiaText(kit, titlebar ? { ui: uiFont, mono: uiFont } : {});
  const renderer = new SkiaWidgetRenderer();
  const root = new Window({
    frame: titlebar
      ? { name: "motion", width: 160, height: 120 }
      : { name: "motion", noTitlebar: true, width: 80, height: 80 },
  });
  const clock = {
    time: 0,
    frames: new Set<(time: number) => void>(),
    now() {
      return this.time;
    },
    frame(callback: (time: number) => void) {
      this.frames.add(callback);
      return () => {
        this.frames.delete(callback);
      };
    },
  };
  const frames = clock.frames;
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion,
    clock,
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
  root.reveal(false);
  return {
    root,
    renderer,
    surface,
    tree: () => renderer.tree(windowSystem(root).frameId()),
    frames,
    advance(time: number) {
      clock.time = time;
      const callbacks = [...frames];
      frames.clear();
      for (const callback of callbacks) callback(time);
    },
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("Skia window movement animates on host frames and settles once", async () => {
  const f = fixture();
  try {
    const settled: number[] = [];
    f.root.onGeometryChange((frame) => settled.push(frame.left));
    const completion = f.root.moveTo(100, 40, 300);
    expect(f.root.frame()).toMatchObject({ left: 0, top: 0 });
    f.advance(75);
    // A quarter into CSS ease-in-out is roughly 13%, not smoothstep's 16%.
    expect(f.root.frame().left).toBeCloseTo(12.916, 2);
    f.advance(150);
    expect(f.root.frame().left).toBeCloseTo(50, 3);
    expect(f.root.frame().top).toBeCloseTo(20, 3);
    expect(settled).toEqual([]);
    f.advance(300);
    await completion;
    expect(f.root.frame()).toMatchObject({ left: 100, top: 40 });
    expect(settled).toEqual([100]);
    expect(f.frames.size).toBe(0);
  } finally {
    f.dispose();
  }
});

test("a new geometry command cancels Skia window movement", async () => {
  const f = fixture();
  try {
    const completion = f.root.moveTo(100, 40, 300);
    f.advance(150);
    f.root.setGeometry({ left: 25, top: 30 });
    await completion;
    expect(f.frames.size).toBe(0);
    f.advance(300);
    expect(f.root.frame()).toMatchObject({ left: 25, top: 30 });
  } finally {
    f.dispose();
  }
});

test("unmount cancels a pending Skia window movement", async () => {
  const f = fixture();
  const completion = f.root.moveTo(100, 40, 300);
  f.dispose();
  await completion;
  expect(f.frames.size).toBe(0);
});

test("a Skia window rolls up and down on host frames, cut at an eased edge", () => {
  const f = fixture(true);
  try {
    const tree = f.tree();
    const root = tree.scene.rootId;
    const height = () => tree.rect(root).height;
    const expanded = height();
    f.root.applyFrameState({ collapsed: true });
    // The expanded layout stays presented while the edge moves up.
    expect(tree.shade).not.toBeNull();
    expect(height()).toBe(expanded);
    expect(tree.shadeHeight()).toBe(expanded);
    f.advance(75);
    const midway = requireFixture(
      tree.shadeHeight(),
      "skia-window-motion.test.ts:146: expected tree.shadeHeight()",
    );
    expect(midway).toBeLessThan(expanded);
    expect(f.renderer.draw(tree)).toBeTrue();
    // Below the edge is the desktop: the frame's colour is not there.
    const below = Math.ceil(midway) + 6;
    const pixels = requireFixture(
      f.surface.makeImageSnapshot().readPixels(40, below, {
        width: 1,
        height: 1,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "skia-window-motion.test.ts:151: expected f.surface.makeImageSnapshot().readPixels(40, below, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colo",
    );
    const inside = requireFixture(
      f.surface.makeImageSnapshot().readPixels(40, Math.floor(midway) - 20, {
        width: 1,
        height: 1,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "skia-window-motion.test.ts:158: expected f.surface.makeImageSnapshot().readPixels(40, Math.floor(midway) - 20, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaT",
    );
    expect([...pixels]).not.toEqual([...inside]);
    f.advance(149.9);
    const last = requireFixture(
      tree.shadeHeight(),
      "skia-window-motion.test.ts:167: expected tree.shadeHeight()",
    );
    f.advance(150);
    expect(tree.shade).toBeNull();
    const collapsed = height();
    // The collapsed layout lands where the edge stopped: no snap.
    expect(Math.abs(last - collapsed)).toBeLessThan(0.5);
    expect(collapsed).toBeLessThan(midway);
    expect(f.frames.size).toBe(0);

    f.root.applyFrameState({ collapsed: false });
    expect(tree.shadeHeight()).toBeCloseTo(collapsed, 5);
    f.advance(225);
    const rising = requireFixture(
      tree.shadeHeight(),
      "skia-window-motion.test.ts:179: expected tree.shadeHeight()",
    );
    expect(rising).toBeGreaterThan(collapsed);
    expect(rising).toBeLessThan(expanded);
    // Flipped mid-motion, it goes back from where the edge is.
    f.root.applyFrameState({ collapsed: true });
    expect(tree.shadeHeight()).toBeCloseTo(rising, 5);
    f.advance(400);
    expect(tree.shade).toBeNull();
    expect(height()).toBe(collapsed);
  } finally {
    f.dispose();
  }
});

test("reduced motion rolls a Skia window up at once", () => {
  const f = fixture(true, true);
  try {
    const tree = f.tree();
    const expanded = tree.rect(tree.scene.rootId).height;
    f.root.applyFrameState({ collapsed: true });
    expect(tree.shade).toBeNull();
    expect(tree.rect(tree.scene.rootId).height).toBeLessThan(expanded);
  } finally {
    f.dispose();
  }
});
