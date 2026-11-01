import { Color } from "../../std/color.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Window, windowSystem } from "../../gui/internal/widgets/window.ts";
import { windowFrameNode } from "../../gui/internal/window-frame/frame-node.ts";
import { holdWindowPresentation, ownFrameEndPatchDrain } from "../window-work.ts";
import { bindTestStorage } from "../storage-test-fixture.ts";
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
function withinFrameBudget(run: () => void) {
  const now = performance.now;
  const instant = now.call(performance);
  performance.now = () => instant;
  try {
    run();
  } finally {
    performance.now = now;
  }
}

test("expired interior patch repaints its window and retained overlay in the same frame", () => {
  const releaseStorage = bindTestStorage(new Map([["yore.skia.expiredDrainDebug", "1"]]));
  const surface = kit.MakeSurface(300, 220)!;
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
        viewportWidth: 300,
        viewportHeight: 220,
        containingWidth: 300,
        containingHeight: 220,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui" as const, size: 14 },
    },
  };
  const below = new Box()
    .w(300)
    .h(220)
    .background(Color.rgb(200, 0, 0));
  const tile = new Box()
    .w(20)
    .h(20)
    .background(Color.rgb(0, 0, 200));
  const win = new Window({ frame: { name: "Interior", width: 220, height: 180 } }).child(
    new Box().p(50).child(tile),
  );
  const overlay = new Box()
    .w(300)
    .h(220)
    .background(Color.rgb(255, 255, 255).withOpacity(0.1));
  const distant = new Window({ frame: { name: "Distant", width: 40, height: 40 } });
  const mounts = [
    below.mount(renderer, target),
    win.mount(renderer, { ...target, left: 20, top: 10 }),
    overlay.mount(renderer, target),
    distant.mount(renderer, { ...target, left: 250, top: 150 }),
  ];
  const frameId = windowSystem(win).frameId();
  const trees = [
    renderer.tree(below.id),
    renderer.tree(frameId),
    renderer.tree(overlay.id),
    renderer.tree(windowSystem(distant).frameId()),
  ];
  for (const tree of trees) tree.visible = true;
  trees[1]!.active = true;
  trees[1]!.framePatchDamage = () => [
    { left: 50, top: 70, right: 70, bottom: 90, width: 20, height: 20 },
  ];
  const pixels = () => {
    const shot = surface.makeImageSnapshot();
    try {
      return Array.from(
        shot.readPixels(0, 0, {
          width: 300,
          height: 220,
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
    trees[3]!.rect = () => {
      throw new Error("classification flushed the distant window");
    };
    const initial = pixels();
    const before =
      (
        globalThis as typeof globalThis & { yoreExpiredDrain?: { dump(): { rootOnly: number } } }
      ).yoreExpiredDrain?.dump().rootOnly ?? 0;
    let reads = 0;
    const stop = ownFrameEndPatchDrain(frameId, () => {
      reads++;
      tile.background(Color.rgb(0, 200, 0));
      win.flush();
      return true;
    });
    try {
      withinFrameBudget(() => expect(renderer.drawSurface(target, trees)).toBe(true));
      expect(reads).toBe(1);
      expect(
        (
          globalThis as typeof globalThis & { yoreExpiredDrain?: { dump(): { rootOnly: number } } }
        ).yoreExpiredDrain?.dump().rootOnly,
      ).toBeGreaterThan(before);
      expect(
        (
          globalThis as typeof globalThis & {
            yoreExpiredDrain?: { dump(): { overlayMs: Record<string, { count: number }> } };
          }
        ).yoreExpiredDrain?.dump().overlayMs.box.count,
      ).toBeGreaterThan(0);
      const fast = pixels();
      let changedPixels = 0;
      for (let i = 0; i < fast.length; i += 4)
        if (
          fast[i] !== initial[i] ||
          fast[i + 1] !== initial[i + 1] ||
          fast[i + 2] !== initial[i + 2]
        )
          changedPixels++;
      expect(changedPixels).toBe(400);
      stop();
      renderer.drawSurface(target, trees);
      expect(fast).toEqual(pixels());
      const tilePixel = (85 * 300 + 75) * 4;
      expect(fast[tilePixel + 1]).toBeGreaterThan(fast[tilePixel + 2]);
    } finally {
      stop();
    }
  } finally {
    for (const mount of mounts) mount.dispose();
    text.dispose();
    surface.dispose();
    releaseStorage();
  }
});

for (const scenario of [
  { name: "covering window", reason: "window-occluder:application-window" },
  { name: "inactive opacity", reason: "not-opaque:opacity" },
  { name: "edge damage", reason: "not-opaque:edge" },
  { name: "direct overlay", reason: "overlay-direct:" },
  { name: "transparent frame", reason: "not-opaque:background-alpha" },
  { name: "outside overlay", reason: "not-opaque:opacity" },
])
  test(`expired patch falls back and presents with ${scenario.name}`, () => {
    const releaseStorage = bindTestStorage(new Map([["yore.skia.expiredDrainDebug", "1"]]));
    const surface = kit.MakeSurface(300, 220)!;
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
          viewportWidth: 300,
          viewportHeight: 220,
          containingWidth: 300,
          containingHeight: 220,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
        typography: { family: "ui" as const, size: 14 },
      },
    };
    const below = new Box()
      .w(300)
      .h(220)
      .background(Color.rgb(200, 0, 0));
    const tile = new Box()
      .w(20)
      .h(20)
      .background(Color.rgb(0, 0, 200));
    const win = new Window({ frame: { name: "Fallback", width: 220, height: 180 } }).child(
      new Box().p(50).child(tile),
    );
    const overlay =
      scenario.name === "outside overlay" ? new Box().w(10).h(10) : new Box().w(300).h(220);
    const mounts = [
      below.mount(renderer, target),
      win.mount(renderer, { ...target, left: 20, top: 10 }),
      overlay.mount(renderer, target),
    ];
    const root = renderer.tree(windowSystem(win).frameId());
    const top = renderer.tree(overlay.id);
    const trees = [renderer.tree(below.id), root, top];
    for (const tree of trees) tree.visible = true;
    root.active = scenario.name !== "inactive opacity" && scenario.name !== "outside overlay";
    if (scenario.name === "outside overlay") {
      const original = top.paintCached.bind(top);
      top.paintCached = (canvas) => {
        original(canvas);
        const ink = new kit.Paint();
        try {
          ink.setColor(kit.Color(255, 255, 255, 0.3));
          canvas.drawRect(kit.LTRBRect(70, 80, 90, 100), ink);
        } finally {
          ink.delete();
        }
      };
    }
    root.framePatchDamage = () =>
      scenario.name === "edge damage"
        ? [{ left: 0, top: 70, right: 20, bottom: 90, width: 20, height: 20 }]
        : [{ left: 50, top: 70, right: 70, bottom: 90, width: 20, height: 20 }];
    if (scenario.name === "transparent frame")
      windowFrameNode(win).background(Color.rgb(0, 0, 0).withOpacity(0.5));
    if (scenario.name === "covering window") {
      const cover = new Window({ frame: { name: "Cover", width: 80, height: 70 } });
      mounts.push(cover.mount(renderer, { ...target, left: 60, top: 55 }));
      const tree = renderer.tree(windowSystem(cover).frameId());
      tree.visible = true;
      trees.push(tree);
    }
    try {
      renderer.drawSurface(target, trees);
      if (scenario.name === "direct overlay") top.replaysRetained = () => false;
      const dump = () =>
        (
          globalThis as typeof globalThis & {
            yoreExpiredDrain?: { dump(): { fallbacks: Record<string, number> } };
          }
        ).yoreExpiredDrain!.dump();
      const before = dump().fallbacks;
      const stop = ownFrameEndPatchDrain(windowSystem(win).frameId(), () => {
        tile.background(Color.rgb(0, 200, 0));
        win.flush();
        return true;
      });
      try {
        withinFrameBudget(() => expect(renderer.drawSurface(target, trees)).toBe(true));
        const after = dump().fallbacks;
        const reason = Object.keys(after).find((key) => key.startsWith(scenario.reason));
        expect(reason).toBeDefined();
        expect(after[reason!] ?? 0).toBe((before[reason!] ?? 0) + 1);
        if (scenario.name === "covering window" || scenario.name === "outside overlay") {
          const shot = surface.makeImageSnapshot();
          const fallback = Array.from(
            shot.readPixels(0, 0, {
              width: 300,
              height: 220,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            })!,
          );
          shot.delete();
          stop();
          renderer.drawSurface(target, trees);
          const full = surface.makeImageSnapshot();
          try {
            expect(fallback).toEqual(
              Array.from(
                full.readPixels(0, 0, {
                  width: 300,
                  height: 220,
                  colorType: kit.ColorType.RGBA_8888,
                  alphaType: kit.AlphaType.Unpremul,
                  colorSpace: kit.ColorSpace.SRGB,
                })!,
              ),
            );
          } finally {
            full.delete();
          }
        }
      } finally {
        stop();
      }
    } finally {
      for (const mount of mounts) mount.dispose();
      text.dispose();
      surface.dispose();
      releaseStorage();
    }
  });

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
    const stop = ownFrameEndPatchDrain(frameId, () => {
      if (++calls === 1) return false; // worker publishes during first composition
      box.background(Color.rgb(0, 0, 255));
      win.flush();
      release();
      return true;
    });
    try {
      withinFrameBudget(() => renderer.drawSurface(target, [tree]));
      expect(calls).toBe(2);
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
        withinFrameBudget(() => expect(renderer.drawSurface(target, trees)).toBe(true));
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
