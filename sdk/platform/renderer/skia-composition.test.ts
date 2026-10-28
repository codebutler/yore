import { Color } from "../../std/color.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Window, windowSystem } from "../../gui/internal/widgets/window.ts";
import {
  drainHeldWindowPatch,
  holdWindowPresentation,
  ownFrameEndPatchDrain,
} from "../window-work.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

// Pixel tests need to exercise the permitted frame-end drain even when the
// test host is busy. The production budget is covered separately.
function withinFrameBudget<T>(run: () => T): T {
  const now = performance.now;
  const instant = now.call(performance);
  performance.now = () => instant;
  try {
    return run();
  } finally {
    performance.now = now;
  }
}

test("a completed held-window patch is repainted before the same surface presents", () => {
  const surface = kit.MakeSurface(260, 180)!;
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      metrics: {
        viewportWidth: 260,
        viewportHeight: 180,
        containingWidth: 260,
        containingHeight: 180,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui" as const, size: 14 },
    },
  };
  const box = new Box()
    .w(80)
    .h(60)
    .background(Color.rgb(255, 0, 0));
  const win = new Window({ frame: { name: "Patch", width: 120, height: 100 } }).child(box);
  const mounted = win.mount(renderer, target);
  const frameId = windowSystem(win).frameId();
  const tree = renderer.tree(frameId);
  tree.visible = true;
  const pixel = () => {
    const shot = surface.makeImageSnapshot();
    try {
      return Array.from(
        shot.readPixels(5, 30, {
          width: 1,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        })!,
      );
    } finally {
      shot.delete();
    }
  };
  try {
    tree.flush();
    renderer.drawSurface(target, [tree]);
    expect(pixel()[0]).toBeGreaterThan(240);
    expect(pixel()[2]).toBeLessThan(40);
    const release = holdWindowPresentation(frameId, performance.now() + 100);
    let calls = 0;
    let lateDamageReads = 0;
    const originalDamage = tree.framePatchDamage.bind(tree);
    tree.framePatchDamage = () => {
      lateDamageReads++;
      return originalDamage();
    };
    const stop = ownFrameEndPatchDrain(
      frameId,
      () => {
        if (++calls === 1) return false; // worker publishes during first composition
        box.background(Color.rgb(0, 0, 255));
        win.flush();
        release();
        return true;
      },
      { midFrame: true },
    );
    try {
      withinFrameBudget(() => renderer.drawSurface(target, [tree]));
      expect(calls).toBe(2);
      // The second read is after observation and before composition; no
      // clipped frame-end repaint was needed.
      expect(lateDamageReads).toBe(0);
      expect(pixel()[0]).toBeLessThan(40);
      expect(pixel()[2]).toBeGreaterThan(240);
    } finally {
      stop();
      release();
    }
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("a patch arriving after the first composition still uses frame-end damage", () => {
  const surface = kit.MakeSurface(120, 100)!;
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      metrics: {
        viewportWidth: 120,
        viewportHeight: 100,
        containingWidth: 120,
        containingHeight: 100,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui" as const, size: 14 },
    },
  };
  const box = new Box()
    .w(80)
    .h(60)
    .background(Color.rgb(255, 0, 0));
  const mounted = box.mount(renderer, target);
  const tree = renderer.tree(box.id);
  const release = holdWindowPresentation(box.id, performance.now() + 100);
  let calls = 0;
  let damageReads = 0;
  const originalDamage = tree.framePatchDamage.bind(tree);
  tree.framePatchDamage = () => {
    damageReads++;
    return originalDamage();
  };
  const stop = ownFrameEndPatchDrain(box.id, () => {
    if (++calls < 2) return false;
    box.background(Color.rgb(0, 0, 255));
    box.flush();
    release();
    return true;
  });
  try {
    tree.flush();
    withinFrameBudget(() => renderer.drawSurface(target, [tree]));
    expect(calls).toBe(2);
    expect(damageReads).toBeGreaterThan(0);
  } finally {
    stop();
    release();
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("a mid-frame drain that retires another root skips the whole composition", () => {
  const surface = kit.MakeSurface(120, 100)!;
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      metrics: {
        viewportWidth: 120,
        viewportHeight: 100,
        containingWidth: 120,
        containingHeight: 100,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui" as const, size: 14 },
    },
  };
  const lower = new Box()
    .w(80)
    .h(60)
    .background(Color.rgb(255, 0, 0));
  const upper = new Box()
    .w(80)
    .h(60)
    .background(Color.rgb(0, 0, 255));
  const lowerMount = lower.mount(renderer, target);
  const upperMount = upper.mount(renderer, target);
  const trees = [renderer.tree(lower.id), renderer.tree(upper.id)];
  const pixel = () => {
    const shot = surface.makeImageSnapshot();
    try {
      return Array.from(
        shot.readPixels(5, 5, {
          width: 1,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        })!,
      );
    } finally {
      shot.delete();
    }
  };
  try {
    renderer.drawSurface(target, trees);
    const before = pixel();
    const release = holdWindowPresentation(lower.id, performance.now() + 100);
    let calls = 0;
    const stop = ownFrameEndPatchDrain(
      lower.id,
      () => {
        if (++calls === 1) return false;
        upperMount.dispose();
        lower.background(Color.rgb(0, 255, 0));
        lower.flush();
        return true;
      },
      { midFrame: true },
    );
    try {
      expect(withinFrameBudget(() => renderer.drawSurface(target, trees))).toBe(false);
      expect(calls).toBe(2);
      expect(pixel()).toEqual(before);
    } finally {
      stop();
      release();
    }
  } finally {
    lowerMount.dispose();
    upperMount.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("an over-budget mid-frame patch stays available to the fallback drain", () => {
  const surface = kit.MakeSurface(120, 100)!;
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      metrics: {
        viewportWidth: 120,
        viewportHeight: 100,
        containingWidth: 120,
        containingHeight: 100,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui" as const, size: 14 },
    },
  };
  const box = new Box()
    .w(80)
    .h(60)
    .background(Color.rgb(255, 0, 0));
  const mounted = box.mount(renderer, target);
  const tree = renderer.tree(box.id);
  const release = holdWindowPresentation(box.id, performance.now() + 100);
  let calls = 0;
  const stop = ownFrameEndPatchDrain(box.id, () => ++calls > 1, { midFrame: true });
  const actualNow = performance.now;
  let offset = 0;
  const observe = renderer.observeProgressMotion.bind(renderer);
  renderer.observeProgressMotion = (root, reduced) => {
    offset = 20;
    observe(root, reduced);
  };
  performance.now = () => actualNow.call(performance) + offset;
  try {
    expect(renderer.drawSurface(target, [tree])).toBe(true);
    expect(calls).toBe(1); // frame-start read; the mid-frame budget refuses it
    expect(drainHeldWindowPatch(box.id)).toBe(true); // the fallback still owns it
    expect(calls).toBe(2);
  } finally {
    performance.now = actualNow;
    renderer.observeProgressMotion = observe;
    stop();
    release();
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

for (const scale of [1, 2])
  test(`offset mailbox damage matches a full composition at DPR ${scale}`, () => {
    const surface = kit.MakeSurface(400 * scale, 160 * scale)!;
    const text = new SkiaText(kit, {});
    const renderer = new SkiaWidgetRenderer();
    const target = {
      kit,
      surface,
      text,
      scale,
      palette: themePalette("light"),
      environment: {
        metrics: {
          viewportWidth: 400,
          viewportHeight: 160,
          containingWidth: 400,
          containingHeight: 160,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
        typography: { family: "ui" as const, size: 14 },
      },
    };
    const lower = new Box()
      .w(100)
      .h(80)
      .background(Color.rgb(255, 0, 0));
    const upper = new Box()
      .w(80)
      .h(60)
      .background(Color.rgb(0, 0, 255));
    // Both roots are offset from the desktop origin. rect(rootId) includes that
    // offset, while the retained picture's damage rectangles are root-local.
    const lowerMount = lower.mount(renderer, { ...target, left: 150, top: 30 });
    const upperMount = upper.mount(renderer, { ...target, left: 200, top: 45 });
    const trees = [renderer.tree(lower.id), renderer.tree(upper.id)];
    const pixels = () => {
      const shot = surface.makeImageSnapshot();
      try {
        return Array.from(
          shot.readPixels(0, 0, {
            width: 400 * scale,
            height: 160 * scale,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          })!,
        );
      } finally {
        shot.delete();
      }
    };
    try {
      renderer.drawSurface(target, trees);
      let drains = 0;
      const release = holdWindowPresentation(lower.id, performance.now() + 100);
      const stop = ownFrameEndPatchDrain(lower.id, () => {
        drains++;
        if (drains === 1) return false;
        lower.background(Color.rgb(0, 255, 0));
        lower.flush();
        release();
        return true;
      });
      try {
        withinFrameBudget(() => renderer.drawSurface(target, trees));
        expect(drains).toBe(2);
        const clipped = pixels();
        const changedPixel = (40 * scale * (400 * scale) + 160 * scale) * 4;
        expect(clipped[changedPixel]).toBeLessThan(40);
        expect(clipped[changedPixel + 1]).toBeGreaterThan(240);
        renderer.drawSurface(target, trees);
        expect(clipped).toEqual(pixels());
      } finally {
        stop();
        release();
      }
      const fallbackRelease = holdWindowPresentation(lower.id, performance.now() + 100);
      let fallbackDrains = 0;
      const stopFallback = ownFrameEndPatchDrain(lower.id, () => {
        if (++fallbackDrains === 1) return false;
        lower.background(Color.rgb(0, 0, 255));
        lower.flush();
        trees[0]!.invalidate(); // force the full-window fallback damage region
        fallbackRelease();
        return true;
      });
      try {
        withinFrameBudget(() => renderer.drawSurface(target, trees));
        expect(fallbackDrains).toBe(2);
        const fallback = pixels();
        const changedPixel = (40 * scale * (400 * scale) + 160 * scale) * 4;
        expect(fallback[changedPixel]).toBeLessThan(40);
        expect(fallback[changedPixel + 2]).toBeGreaterThan(240);
        renderer.drawSurface(target, trees);
        expect(fallback).toEqual(pixels());
      } finally {
        stopFallback();
        fallbackRelease();
      }
    } finally {
      upperMount.dispose();
      lowerMount.dispose();
      text.dispose();
      surface.dispose();
    }
  });

for (const scale of [1, 2])
  for (const change of ["move", "shrink"] as const)
    test(`a drained window ${change} clears its old pixels at DPR ${scale}`, () => {
      const width = 400 * scale;
      const height = 200 * scale;
      const surface = kit.MakeSurface(width, height)!;
      const text = new SkiaText(kit, { ui: face, mono: face, code: face });
      const renderer = new SkiaWidgetRenderer();
      const target = {
        kit,
        surface,
        text,
        scale,
        palette: themePalette("light"),
        environment: {
          metrics: {
            viewportWidth: 400,
            viewportHeight: 200,
            containingWidth: 400,
            containingHeight: 200,
            fontSize: 14,
            characterWidth: 7,
            safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
          },
          typography: { family: "ui" as const, size: 14 },
        },
      };
      const win = new Window({
        frame: { name: "Moving", width: 160, height: 120, minWidth: 80, minHeight: 70 },
      }).child(new Box().grow().background(Color.rgb(255, 0, 0)));
      const mounted = win.mount(renderer, { ...target, left: 150, top: 30 });
      const frameId = windowSystem(win).frameId();
      const tree = renderer.tree(frameId);
      tree.visible = true;
      const pixels = () => {
        const shot = surface.makeImageSnapshot();
        try {
          return Array.from(
            shot.readPixels(0, 0, {
              width,
              height,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            })!,
          );
        } finally {
          shot.delete();
        }
      };
      try {
        tree.flush();
        renderer.drawSurface(target, [tree]);
        const before = pixels();
        const initialRect = tree.layout.get(frameId).rect;
        const initialWidth = initialRect.right - initialRect.left;
        const release = holdWindowPresentation(frameId, performance.now() + 100);
        let drains = 0;
        const stop = ownFrameEndPatchDrain(frameId, () => {
          if (++drains === 1) return false;
          if (change === "move") win.setGeometry({ left: 210, top: 55 });
          else win.setGeometry({ width: 100, height: 80 });
          release();
          return true;
        });
        try {
          withinFrameBudget(() => renderer.drawSurface(target, [tree]));
          expect(drains).toBe(2);
          if (change === "move") {
            expect(tree.left).toBe(210);
            expect(tree.top).toBe(55);
          } else {
            const rect = tree.layout.get(frameId).rect;
            expect(rect.right - rect.left).toBeLessThan(initialWidth);
          }
          const patched = pixels();
          expect(patched).not.toEqual(before);
          renderer.drawSurface(target, [tree]);
          expect(patched).toEqual(pixels());
        } finally {
          stop();
          release();
        }
      } finally {
        mounted.dispose();
        text.dispose();
        surface.dispose();
      }
    });

test("surface composition preserves lower roots and follows explicit stacking and visibility", () => {
  const surface = kit.MakeSurface(12, 8)!;
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      metrics: {
        viewportWidth: 12,
        viewportHeight: 8,
        containingWidth: 12,
        containingHeight: 8,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui" as const, size: 14 },
    },
  };
  const lower = new Box()
    .w(8)
    .h(8)
    .background(Color.rgb(255, 0, 0));
  const upper = new Box()
    .w(8)
    .h(8)
    .background(Color.rgb(0, 0, 255));
  const a = lower.mount(renderer, target);
  const b = upper.mount(renderer, { ...target, left: 4 });
  const lowerTree = renderer.tree(lower.id),
    upperTree = renderer.tree(upper.id);
  const pixel = (x: number) => {
    const shot = surface.makeImageSnapshot();
    try {
      return Array.from(
        shot.readPixels(x, 4, {
          width: 1,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        })!,
      );
    } finally {
      shot.delete();
    }
  };
  try {
    renderer.drawSurface(target, [lowerTree, upperTree]);
    expect(pixel(1)).toEqual([255, 0, 0, 255]);
    expect(pixel(5)).toEqual([0, 0, 255, 255]);
    renderer.drawSurface(target, [upperTree, lowerTree]);
    expect(pixel(5)).toEqual([255, 0, 0, 255]);
    expect(pixel(10)).toEqual([0, 0, 255, 255]);
    upperTree.visible = false;
    renderer.drawSurface(target, [lowerTree, upperTree]);
    expect(pixel(10)).toEqual([...target.palette.background.rgb, 255]);
    renderer.drawSurface(target, []);
    expect(pixel(1)).toEqual([...target.palette.background.rgb, 255]);
    expect(() => renderer.drawSurface({ ...target, scale: 2 }, [lowerTree])).toThrow(
      "share a surface",
    );
  } finally {
    a.dispose();
    b.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("surface composition rejects a stopped member before accessing the shared surface", () => {
  const surface = kit.MakeSurface(12, 8)!;
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      metrics: {
        viewportWidth: 12,
        viewportHeight: 8,
        containingWidth: 12,
        containingHeight: 8,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui" as const, size: 14 },
    },
  };
  const lower = new Box().w(8).h(8);
  const upper = new Box().w(8).h(8);
  const lowerMount = lower.mount(renderer, target);
  const upperMount = upper.mount(renderer, target);
  const lowerTree = renderer.tree(lower.id);
  const upperTree = renderer.tree(upper.id);

  upperMount.dispose();
  surface.dispose();
  try {
    expect(() => renderer.drawSurface(target, [lowerTree, upperTree])).toThrow("unmounted");
  } finally {
    lowerMount.dispose();
    text.dispose();
  }
});

test("print is a presentation-host command, not an unsupported fallback", () => {
  const surface = kit.MakeSurface(4, 4)!;
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const printed: Array<{ id: string; title?: string }> = [];
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      metrics: {
        viewportWidth: 4,
        viewportHeight: 4,
        containingWidth: 4,
        containingHeight: 4,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui" as const, size: 14 },
    },
    printWidget(id: string, options: { title?: string }) {
      printed.push({ id, title: options.title });
    },
  };
  const box = new Box().w(4).h(4);
  const mounted = box.mount(renderer, target);
  try {
    expect(
      renderer.command(renderer.tree(box.id), {
        type: "print",
        id: box.id,
        options: { title: "Box" },
      }),
    ).toEqual({ type: "none" });
    expect(printed).toEqual([{ id: box.id, title: "Box" }]);
    const headless = { ...target, printWidget: undefined };
    const plain = new Box().w(2).h(2);
    const plainMount = plain.mount(renderer, headless);
    try {
      expect(() =>
        renderer.command(renderer.tree(plain.id), {
          type: "print",
          id: plain.id,
          options: {},
        }),
      ).toThrow("presentation host");
    } finally {
      plainMount.dispose();
    }
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
