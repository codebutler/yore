import { required as requireFixture } from "../../std/testing/required.ts";
import { windowSystem } from "../../gui/internal/window-system.ts";
import { windowPictures } from "./skia-picture-budget.ts";
import { ownWindowWork } from "../window-work.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Color } from "../../std/color.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

test("display lists replay only under positive scale and translation", () => {
  const surface = requireFixture(
    kit.MakeSurface(80, 80),
    "skia-picture-cache.test.ts:23: expected kit.MakeSurface(80, 80)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const root = new Box()
    .w(40)
    .h(40)
    .background(Color.rgb(40, 80, 120));
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 80,
        viewportHeight: 80,
        containingWidth: 80,
        containingHeight: 80,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.id);
  const canvas = surface.getCanvas();
  // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
  // oxlint-disable-next-line typescript/unbound-method
  const drawPicture = canvas.drawPicture;
  // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
  // oxlint-disable-next-line typescript/unbound-method
  const getTotalMatrix = canvas.getTotalMatrix;
  let replays = 0;
  canvas.drawPicture = function (...args) {
    replays++;
    drawPicture.apply(this, args);
  };
  try {
    tree.flush();
    tree.paintCached(canvas);
    tree.paintCached(canvas);
    expect(replays).toBe(2);
    canvas.save();
    canvas.translate(10, 10);
    canvas.scale(0.1, 0.1);
    tree.paintCached(canvas);
    expect(replays).toBe(3);
    canvas.rotate(17, 0, 0);
    tree.paintCached(canvas);
    expect(replays).toBe(3);
    canvas.restore();
    tree.paintCached(canvas);
    expect(replays).toBe(4);
    // Native canvases omit this query and record unbounded glyph layers;
    // their display lists must remain reusable.
    Object.defineProperty(canvas, "getTotalMatrix", { value: undefined, configurable: true });
    tree.paintCached(canvas);
    tree.paintCached(canvas);
    expect(replays).toBe(6);
  } finally {
    Object.defineProperty(canvas, "getTotalMatrix", { value: getTotalMatrix, configurable: true });
    canvas.drawPicture = drawPicture;
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("window placement reuses local layout and pixel-aligned rasters", () => {
  for (const scale of [1, 1.5, 2]) {
    const surface = requireFixture(
      kit.MakeSurface(600, 480),
      "skia-picture-cache.test.ts:91: expected kit.MakeSurface(600, 480)",
    );
    const text = new SkiaText(kit, { ui: face, mono: face, code: face });
    const renderer = new SkiaWidgetRenderer();
    const child = new Box()
      .w(80)
      .h(30)
      .background(Color.rgb(20, 120, 200));
    const root = new Window({ frame: { name: "Moving", width: 200, height: 120 } }).child(child);
    const target = {
      kit,
      surface,
      text,
      scale,
      palette: themePalette("light"),
      reducedMotion: true,
      environment: {
        typography: { family: "ui" as const, size: 14 },
        metrics: {
          viewportWidth: 300,
          viewportHeight: 240,
          containingWidth: 300,
          containingHeight: 240,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
      },
    };
    const mounted = root.mount(renderer, target);
    const tree = renderer.tree(windowSystem(root).frameId());
    let layouts = 0;
    const flush = tree.layout.flush.bind(tree.layout);
    tree.layout.flush = (...args) => {
      layouts++;
      {
        flush(...args);
        return;
      }
    };
    const draw = () => {
      tree.flush();
      renderer.drawSurface(target, [tree]);
    };
    const pixels = () =>
      requireFixture(
        surface.getCanvas().readPixels(0, 0, {
          width: 600,
          height: 480,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-picture-cache.test.ts:132: expected surface.getCanvas().readPixels(0, 0, { width: 600, height: 480, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit",
      );
    try {
      root.setVisibility(true);
      root.setGeometry({ left: 10, top: 10 });
      draw();
      draw();
      const local = { ...tree.layout.get(child.id).rect };
      const cached = tree.cachedPicture;
      const before = layouts;
      for (let step = 1; step <= 8; step++) {
        // Multiples of two CSS pixels are integral at each tested DPR.
        root.setGeometry({ left: 10 + step * 2, top: 10 + step * 2 });
        draw();
        expect(layouts).toBe(before);
        expect(tree.cachedPicture).toBe(cached);
        expect(tree.layout.get(child.id).rect).toEqual(local);
        expect(child.rect().left).toBeCloseTo(local.left + tree.left);
      }
      // Placement is always resolved, even after an unsupported direct write.
      tree.left = -100;
      tree.top = -100;
      tree.flush();
      expect(tree.left).toBe(26);
      expect(tree.top).toBe(26);
      expect(layouts).toBe(before);
      tree.effectGeometry = { left: 30, top: 40, width: 200, height: 120 };
      draw();
      const withEffect = layouts;
      tree.effectGeometry = { left: 32, top: 42, width: 200, height: 120 };
      draw();
      expect(layouts).toBe(withEffect);
      expect(tree.left).toBe(32);
      expect(tree.top).toBe(42);
      tree.effectGeometry = null;
      draw();
      const beforeFractional = layouts;
      root.setGeometry({ left: 17.3, top: 13.7 });
      draw();
      expect(layouts).toBe(beforeFractional);
      const raster = pixels();
      // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
      // oxlint-disable-next-line typescript/unbound-method
      const original = tree.blit;
      tree.blit = (canvas) => {
        tree.painter.paint(
          canvas,
          tree.scene,
          tree.layout,
          tree.pendingSliderProjections,
          tree.progressStarts,
        );
      };
      try {
        draw();
        const direct = pixels();
        let error = 0;
        for (let i = 0; i < raster.length; i++)
          error = Math.max(error, Math.abs(raster[i] - direct[i]));
        expect(error).toBeLessThanOrEqual(3);
      } finally {
        tree.blit = original;
      }
      root.setGeometry({ width: 220 });
      draw();
      expect(layouts).toBeGreaterThan(before);
      expect(tree.layout.get(tree.scene.rootId).rect.width).toBe(220);
      root.setGeometry({ left: { unit: "percent", value: 50 } });
      draw();
      expect(tree.left).toBe(150);
      target.environment.metrics.containingWidth = 400;
      draw();
      expect(tree.left).toBe(200);
    } finally {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    }
  }
});

test("bulk picture culling matches direct paint through insertion, re-add, reorder and scroll", () => {
  const surface = requireFixture(
    kit.MakeSurface(400, 320),
    "skia-picture-cache.test.ts:216: expected kit.MakeSurface(400, 320)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const scroller = new Box().w(180).h(100).scrollY().flexCol();
  const root = new Window({ frame: { name: "Bulk picture", width: 280, height: 220 } }).child(
    scroller,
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
        viewportWidth: 400,
        viewportHeight: 320,
        containingWidth: 400,
        containingHeight: 320,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.frameId());
  const culls: Array<{ children?: unknown }> = [];
  const paint = tree.painter.paint.bind(tree.painter);
  tree.painter.paint = (...args) => {
    if (args[5]) culls.push(args[5]);
    {
      paint(...args);
      return;
    }
  };
  const pixels = () => {
    tree.flush();
    surface.getCanvas().clear(kit.TRANSPARENT);
    renderer.draw(tree);
    return requireFixture(
      surface.getCanvas().readPixels(0, 0, {
        width: 400,
        height: 320,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "skia-picture-cache.test.ts:254: expected surface.getCanvas().readPixels(0, 0, { width: 400, height: 320, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit",
    );
  };
  const compare = (bulk: boolean) => {
    culls.length = 0;
    const cached = pixels();
    expect(culls.some((cull) => cull.children === undefined)).toBe(bulk);
    // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
    // oxlint-disable-next-line typescript/unbound-method
    const original = tree.blit;
    tree.blit = (canvas) => {
      tree.painter.paint(
        canvas,
        tree.scene,
        tree.layout,
        tree.pendingSliderProjections,
        tree.progressStarts,
      );
    };
    let direct: Uint8Array;
    try {
      direct = pixels();
    } finally {
      tree.blit = original;
    }
    let maximum = 0;
    for (let index = 0; index < cached.length; index++)
      maximum = Math.max(maximum, Math.abs(cached[index] - direct[index]));
    expect(maximum).toBeLessThanOrEqual(3);
    // A stable frame resets the cache's consecutive-change bypass before
    // the next structural edit in this sequence.
    pixels();
  };
  const rows = Array.from({ length: 129 }, (_, index) =>
    new Box()
      .w(160)
      .h(14)
      .flexNone()
      .background(Color.rgb(30 + (index % 100), 80, 190)),
  );
  try {
    root.reveal(false);
    pixels();
    const beforeBoundary = tree.scene.revision;
    scroller.replaceChildren(rows.slice(0, 126));
    mounted.flush();
    expect(tree.scene.changesSince(beforeBoundary)?.size).toBe(128);
    compare(false); // exactly 128 changed IDs does not take the bulk path

    scroller.replaceChildren([]);
    mounted.flush();
    compare(false);
    const beforeBulk = tree.scene.revision;
    scroller.replaceChildren(rows);
    mounted.flush();
    expect(tree.scene.changesSince(beforeBulk)?.size).toBeGreaterThan(128);
    compare(true); // insert many

    scroller.replaceChildren([]);
    mounted.flush();
    compare(true);
    scroller.replaceChildren(rows);
    mounted.flush();
    compare(true); // re-add the same detached identities

    const beforeReorder = tree.scene.revision;
    scroller.replaceChildren([...rows].reverse());
    mounted.flush();
    // A wide child-list reorder changes few IDs but still needs the culled
    // recording path, including the new paint order.
    expect(tree.scene.changesSince(beforeReorder)?.size).toBeLessThanOrEqual(128);
    compare(true);

    scroller.scrollTo(0, 110);
    pixels();
    const extra = Array.from({ length: 129 }, (_, index) =>
      new Box()
        .w(160)
        .h(14)
        .flexNone()
        .background(Color.rgb(50, 120 + (index % 100), 30)),
    );
    scroller.replaceChildren([...extra, ...rows]);
    mounted.flush();
    compare(true); // new top rows under an existing scroll offset

    const beforeTruncation = tree.scene.revision;
    for (let index = 0; index < 260; index++) {
      rows[0].background(Color.rgb(index % 200, 60, 170));
      mounted.flush();
    }
    expect(tree.scene.changesSince(beforeTruncation)).toBeNull();
    compare(true); // a truncated scene log is also a bulk change
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("unchanged window pixels are reused and invalidation replaces the owned raster", () => {
  let surface = requireFixture(
    kit.MakeSurface(400, 240),
    "skia-picture-cache.test.ts:357: expected kit.MakeSurface(400, 240)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face });
  let measurementChanged: (() => void) | undefined;
  const measure = text.measure.bind(text);
  text.measure = (...args) => {
    const owner = args[5];
    measurementChanged = owner?.changed.bind(owner);
    return measure(...args);
  };
  const renderer = new SkiaWidgetRenderer();
  const root = new Window({ frame: { name: "Cache", labelSuffix: " *", width: 240, height: 180 } });
  const caption = new Box().text("First");
  root.child(caption);
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui" as const, size: 14 },
      metrics: {
        viewportWidth: 400,
        viewportHeight: 240,
        containingWidth: 400,
        containingHeight: 240,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  };
  const mounted = root.mount(renderer, target);
  const tree = renderer.tree(root.frameId());
  root.reveal(false);
  let walks = 0;
  const paint = tree.painter.paint.bind(tree.painter);
  tree.painter.paint = (...args) => {
    walks++;
    paint(...args);
  };
  const draw = () => {
    tree.flush();
    renderer.draw(tree);
    return surface.getCanvas().readPixels(0, 0, {
      width: 400,
      height: 240,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    });
  };
  try {
    const first = draw();
    // The first draw walks the window twice: the first-paint hold's probe
    // (skia-first-paint.test.ts), which finds nothing loading and releases
    // the window at once, then its raster. Count from the raster on.
    expect(walks).toBe(2);
    walks = 1;
    expect(tree.cachedPicture).not.toBeNull();
    expect(draw()).toEqual(first);
    expect(walks).toBe(1);
    caption.text("Second");
    mounted.flush();
    expect(draw()).not.toEqual(first);
    expect(walks).toBe(2);
    draw();
    expect(walks).toBe(2);
    // Native async producers (caret, image decode, canvas commits) notify only
    // their own tree. No scene patch is needed to invalidate its raster.
    tree.invalidate();
    draw();
    expect(walks).toBe(3);
    target.palette = themePalette("dark");
    const dark = draw();
    expect(walks).toBe(4);
    expect(dark).not.toEqual(first);
    draw();
    expect(walks).toBe(4);
    target.scale = 2;
    draw();
    expect(walks).toBe(5);
    root.setActive(true);
    draw();
    expect(walks).toBe(6);
    draw(); // settle the consecutive-miss bypass
    const old = tree.cachedPicture;
    const replacement = requireFixture(
      kit.MakeSurface(400, 240),
      "skia-picture-cache.test.ts:439: expected kit.MakeSurface(400, 240)",
    );
    target.surface = replacement;
    surface.dispose();
    surface = replacement;
    draw();
    expect(tree.cachedPicture).not.toBeNull();
    expect(tree.cachedPicture).not.toBe(old);
    windowSystem(root).applyFrameState({ minimized: true });
    expect(tree.cachedPicture).toBeNull();
    expect(windowPictures.bytes).toBe(0);
    windowSystem(root).applyFrameState({ minimized: false });
    draw();
    draw();
    expect(tree.cachedPicture).not.toBeNull();
    windowSystem(root).applyFrameState({ offDesktop: true });
    expect(tree.cachedPicture).toBeNull();
    windowSystem(root).applyFrameState({ offDesktop: false });
    draw();
    draw();
    expect(tree.cachedPicture).not.toBeNull();
    // A changing producer stops allocating/copying and settles back into the
    // cache on its first unchanged frame.
    for (let i = 0; i < 8; i++) {
      caption.text(`Frame ${String(i)}`);
      mounted.flush();
      draw();
    }
    const stale = tree.cachedPicture;
    draw();
    expect(tree.cachedPicture).not.toBe(stale);
    for (const scale of [1.25, 1.5]) {
      target.scale = scale;
      root.move(17.3, 13.7);
      draw();
      const cached = requireFixture(draw(), "skia-picture-cache.test.ts:473: expected draw()");
      // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
      // oxlint-disable-next-line typescript/unbound-method
      const method = tree.blit;
      tree.blit = (canvas) => {
        tree.painter.paint(
          canvas,
          tree.scene,
          tree.layout,
          tree.pendingSliderProjections,
          tree.progressStarts,
        );
      };
      let direct;
      try {
        direct = requireFixture(draw(), "skia-picture-cache.test.ts:485: expected draw()");
      } finally {
        tree.blit = method;
      }
      let maxDifference = 0;
      for (let i = 0; i < cached.length; i++)
        maxDifference = Math.max(maxDifference, Math.abs(cached[i] - direct[i]));
      // RGBA8 intermediate premultiplication differs by up to three code
      // values; a half-pixel displacement produces much larger edge errors.
      expect(maxDifference).toBeLessThanOrEqual(3);
    }
    const canvas = surface.getCanvas();
    // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
    // oxlint-disable-next-line typescript/unbound-method
    const allocate = canvas.makeSurface;
    tree.releasePicture();
    canvas.makeSurface = () => null;
    try {
      tree.paintCached(canvas);
      expect(tree.cachedPicture).toBeNull();
      expect(windowPictures.bytes).toBe(0);
    } finally {
      canvas.makeSurface = allocate;
    }
    draw();
    const stable = tree.cachedPicture;
    draw();
    expect(tree.cachedPicture).toBe(stable);
    expect(measurementChanged).toBeDefined();
    const beforeCompletion = walks;
    requireFixture(
      measurementChanged,
      "skia-picture-cache.test.ts:514: expected measurementChanged",
    )();
    // Resource completion must dirty the picture even before the next layout.
    tree.paintCached(surface.getCanvas());
    expect(walks).toBe(beforeCompletion + 1);
    const beforeSuspension = walks;
    const work = ownWindowWork(root.frameId());
    try {
      work.set(true);
      windowSystem(root).applyFrameState({ notResponding: true });
      const layout = tree.layout.flush.bind(tree.layout);
      tree.layout.flush = () => {
        throw new Error("Suspended layout ran");
      };
      caption.text("Pending while suspended");
      mounted.flush();
      root.title("renamed.txt");
      const labels: string[] = [];
      const textDraw = text.draw.bind(text);
      text.draw = (...args) => {
        labels.push(args[1]);
        return textDraw(...args);
      };
      const stalled = draw();
      text.draw = textDraw;
      expect(labels).toContain("renamed.txt * (Not Responding)");
      expect(walks).toBe(beforeSuspension);
      expect(stalled).not.toEqual(dark);
      tree.layout.flush = layout;
      work.set(false);
      windowSystem(root).applyFrameState({ notResponding: false });
      expect(draw()).not.toEqual(stalled);
      expect(walks).toBe(beforeSuspension + 1);
    } finally {
      work.dispose();
    }
  } finally {
    mounted.dispose();
    expect(tree.cachedPicture).toBeNull();
    text.dispose();
    surface.dispose();
  }
});

test("deferred chrome uses compact title metrics and leaves titleless content free of a title band", () => {
  for (const noTitlebar of [false, true]) {
    const surface = requireFixture(
      kit.MakeSurface(300, 180),
      "skia-picture-cache.test.ts:558: expected kit.MakeSurface(300, 180)",
    );
    const text = new SkiaText(kit, { ui: face, mono: face });
    const root = new Window({
      frame: { name: "Compact", utility: true, noTitlebar, width: 220, height: 120 },
    });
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
          viewportWidth: 300,
          viewportHeight: 180,
          containingWidth: 300,
          containingHeight: 180,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
      },
    });
    const tree = renderer.tree(root.frameId());
    root.reveal(false);
    tree.flush();
    renderer.draw(tree);
    const work = ownWindowWork(root.frameId());
    try {
      work.set(true);
      windowSystem(root).applyFrameState({ notResponding: true });
      const labels: { text: string; size: unknown }[] = [];
      const draw = text.draw.bind(text);
      text.draw = (...args) => {
        labels.push({ text: args[1], size: args[2].size });
        return draw(...args);
      };
      renderer.draw(tree);
      expect(labels).toEqual(noTitlebar ? [] : [{ text: "Compact (Not Responding)", size: 11 }]);
    } finally {
      work.dispose();
      mounted.dispose();
      text.dispose();
      surface.dispose();
    }
  }
});
