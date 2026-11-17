import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
// At device scale 2 the desktop's window rasters alone exceed the 64 MiB
// picture budget, and the full-screen display-list roots (the vignette, the
// desktop icon surface, the taskbar) re-recorded on about two-thirds of frames
// instead of replaying (frame-cost Task 3d, docs/perf/2026-11-skia-output-damage.md):
//
// - `first record`: a window that re-recorded reserved its raster, and the
//   reservation swept every owner the frame had not reached yet: the roots
//   drawn after it lost their lists every frame;
// - `changed: paint`: icon masks shared that budget, were never touched while
//   the windows that drew them replayed, were swept the same way, and every
//   restore invalidated each root showing the icon.
//
// Here the same shape runs at scale 2 with the budget's limit below the
// frame's own rasters: one window is resized every frame, the others and the
// display-list root must keep replaying, and the replay matches direct paint.

import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Icon } from "../../gui/internal/widgets/icon.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { windowSystem } from "../../gui/internal/window-system.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer, type SkiaTree } from "./skia-renderer.ts";
import { maskPictures, windowPictures } from "./skia-picture-budget.ts";
import { setPictureCaching } from "./skia-picture-debug.ts";
import { themePalette } from "../theme-palette.ts";
import {
  paintTraceEnabled,
  setPaintTraceEnabled,
  type PaintTraceFrame,
  type PaintTracePaint,
} from "./skia-paint-trace.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

interface PaintTraceGlobal {
  frames(): PaintTraceFrame[];
  reset(): void;
}
const trace = () =>
  requireFixture(
    (globalThis as { yoreSkiaPaint?: PaintTraceGlobal }).yoreSkiaPaint,
    "skia-display-list-budget.test.ts:49: expected (globalThis as { yoreSkiaPaint?: PaintTraceGlobal }).yoreSkiaPaint",
  );

afterEach(() => {
  if (paintTraceEnabled()) trace().reset();
  setPaintTraceEnabled(false);
});

const WIDTH = 480;
const HEIGHT = 320;

function targetFor(scale: number, surface: ReturnType<typeof kit.MakeSurface>, text: SkiaText) {
  return {
    kit,
    surface: requireFixture(surface, "skia-display-list-budget.test.ts:62: expected surface"),
    text,
    scale,
    palette: themePalette("light"),
    reducedMotion: true,
    assets: {
      read: () =>
        fixturePromise(() =>
          new TextEncoder().encode(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M2 2h8v20H2zM14 2h8v8h-8z"/></svg>',
          ),
        ),
      rasterizeSvg: () =>
        fixturePromise(() => ({
          width: 24,
          height: 24,
          data: new Uint8ClampedArray(24 * 24 * 4).fill(255),
        })),
    },
    environment: {
      typography: { family: "ui" as const, size: 14 },
      metrics: {
        viewportWidth: WIDTH,
        viewportHeight: HEIGHT,
        containingWidth: WIDTH,
        containingHeight: HEIGHT,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  };
}

/** Let mask loads, restores and atlas jobs settle. */
async function settle(trees: readonly SkiaTree[]): Promise<void> {
  for (let round = 0; round < 4; round++) {
    const cache = trees[0].masks.cache;
    await Promise.all([
      ...cache.entries.values(),
      ...cache.rebuilding.values(),
      ...cache.atlasJobs.values(),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

test("at scale 2, display lists and window rasters keep replaying while the frame's rasters exceed the budget", async () => {
  const scale = 2;
  const surface = requireFixture(
    kit.MakeSurface(WIDTH * scale, HEIGHT * scale),
    "skia-display-list-budget.test.ts:108: expected kit.MakeSurface(WIDTH * scale, HEIGHT * scale)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const target = targetFor(scale, surface, text);
  const windowAt = (name: string, left: number, top: number, body: Box) => {
    const root = new Window({ frame: { name, width: 200, height: 120 } }).child(body);
    const mounted = root.mount(renderer, target);
    root.setVisibility(true);
    root.setGeometry({ left, top });
    root.reveal(false);
    return { root, mounted, tree: renderer.tree(windowSystem(root).frameId()) };
  };
  // A static window that shows the same icon as the display-list root.
  const still = windowAt(
    "Still",
    10,
    10,
    new Box().child(new Icon("mail")).child(new Text("Unchanged")),
  );
  const steady = windowAt("Steady", 230, 10, new Box().child(new Text("Also unchanged")));
  const changing = windowAt("Changing", 120, 150, new Box().child(new Text("Resized")));
  // A full-surface non-window root drawn last, as the desktop draws its
  // vignette and icon surface after the windows they sit under.
  const list = new Box()
    .w(WIDTH)
    .h(HEIGHT)
    .child(new Icon("mail"))
    .child(new Text("Desktop").foreground(Color.rgb(30, 60, 90)));
  const listMounted = list.mount(renderer, target);
  const listTree = renderer.tree(list.id);
  const trees = [still.tree, steady.tree, changing.tree, listTree];
  const draw = () => {
    for (const tree of trees) tree.flush();
    surface.getCanvas().clear(kit.WHITE);
    renderer.drawSurface(target, trees);
  };
  const pixels = () =>
    requireFixture(
      surface.getCanvas().readPixels(0, 0, {
        width: WIDTH * scale,
        height: HEIGHT * scale,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "skia-display-list-budget.test.ts:145: expected surface.getCanvas().readPixels(0, 0, { width: WIDTH * scale, height: HEIGHT * scale, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpr",
    );
  /** A root's outcome this frame, with what the trace says changed. */
  const outcome = (paints: PaintTracePaint[], tree: SkiaTree) => {
    const own = paints.find((paint) => paint.root === tree.scene.rootId);
    return own ? `${own.outcome}${own.detail ? ` (${own.detail})` : ""}` : "none";
  };
  const previousLimit = windowPictures.limit;
  try {
    // Warm up: masks load asynchronously, every root records, and the icon
    // atlas publishes its pages once it has been quiet for 200 ms. Settled
    // means two frames in a row with every root reused; no clock decides it.
    setPaintTraceEnabled(true);
    let settled = 0;
    let last: string[] = [];
    for (let attempt = 0; attempt < 20 && settled < 2; attempt++) {
      trace().reset();
      draw();
      const paints = requireFixture(
        trace().frames().at(-1),
        "skia-display-list-budget.test.ts:168: expected trace().frames().at(-1)",
      ).paints;
      last = trees.map((tree) => outcome(paints, tree));
      if (last.every((o) => o === "reused")) settled++;
      else {
        settled = 0;
        await settle(trees);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    setPaintTraceEnabled(false);
    expect({ settled, last }).toEqual({
      settled: 2,
      last: Array.from({ length: 4 }, () => "reused"),
    });
    // The windows this frame replays alone exceed the limit, as ten windows
    // at scale 2 exceed 64 MiB on a desktop.
    const frameBytes = windowPictures.bytes;
    Object.defineProperty(windowPictures, "limit", { value: Math.floor(frameBytes / 3) });
    const seen: Record<string, string[]> = { still: [], steady: [], changing: [], list: [] };
    setPaintTraceEnabled(true);
    for (let frame = 1; frame <= 6; frame++) {
      // A new raster size (a window being resized) reserves a new raster; a
      // content change alone repaints in place. Every other frame, so the
      // window does not retire its cache as an animation (three misses).
      if (frame % 2) changing.root.setGeometry({ width: frame % 4 === 1 ? 204 : 200 });
      changing.mounted.flush();
      trace().reset();
      draw();
      const paints = requireFixture(
        trace().frames().at(-1),
        "skia-display-list-budget.test.ts:193: expected trace().frames().at(-1)",
      ).paints;
      seen.still.push(outcome(paints, still.tree));
      seen.steady.push(outcome(paints, steady.tree));
      seen.changing.push(outcome(paints, changing.tree).replace(/ \(.*/, ""));
      seen.list.push(outcome(paints, listTree));
      // A mask the frame dropped restores asynchronously and invalidates the
      // roots that show it: give that the chance to happen.
      await settle(trees);
    }
    setPaintTraceEnabled(false);
    // The resized window really re-records; nothing else does.
    expect(seen.changing).toEqual([
      "recorded",
      "reused",
      "recorded",
      "reused",
      "recorded",
      "reused",
    ]);
    expect(seen.still).toEqual(Array.from({ length: 6 }, () => "reused"));
    expect(seen.steady).toEqual(Array.from({ length: 6 }, () => "reused"));
    expect(seen.list).toEqual(Array.from({ length: 6 }, () => "reused"));
    // The replayed list is the direct paint, pixel for pixel: the same
    // windows, then the root's tree painted straight onto the surface.
    draw();
    const cached = pixels();
    surface.getCanvas().clear(kit.WHITE);
    renderer.drawSurface(target, trees.slice(0, 3));
    const canvas = surface.getCanvas();
    canvas.save();
    canvas.scale(scale, scale);
    try {
      listTree.masks.cache.withoutAtlasChanges(() => {
        listTree.painter.paint(
          canvas,
          listTree.scene,
          listTree.layout,
          listTree.pendingSliderProjections,
          listTree.progressStarts,
        );
      });
    } finally {
      canvas.restore();
    }
    const direct = pixels();
    expect(cached.some((value) => value !== 255)).toBe(true);
    let differing = 0;
    for (let i = 0; i < cached.length; i++) if (cached[i] !== direct[i]) differing++;
    expect(differing).toBe(0);
  } finally {
    Object.defineProperty(windowPictures, "limit", { value: previousLimit });
    still.mounted.dispose();
    steady.mounted.dispose();
    changing.mounted.dispose();
    listMounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("a display list the budget evicted says so when it records again", () => {
  const surface = requireFixture(
    kit.MakeSurface(WIDTH, HEIGHT),
    "skia-display-list-budget.test.ts:254: expected kit.MakeSurface(WIDTH, HEIGHT)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face });
  const renderer = new SkiaWidgetRenderer();
  const root = new Box().w(WIDTH).h(HEIGHT).child(new Text("Evicted"));
  const mounted = root.mount(renderer, targetFor(1, surface, text));
  const tree = renderer.tree(root.id);
  const other = { releasePicture: () => {} };
  const previousLimit = windowPictures.limit;
  try {
    tree.flush();
    renderer.draw(tree);
    const listBytes = windowPictures.bytes;
    expect(listBytes).toBeGreaterThan(0);
    // A later frame needs the room: the list, unused this frame, is evicted.
    windowPictures.beginFrame();
    Object.defineProperty(windowPictures, "limit", { value: listBytes + 100 });
    const evictions = windowPictures.evictions;
    expect(windowPictures.reserve(other, 200)).toBe(true);
    expect(windowPictures.evictions).toBe(evictions + 1);
    setPaintTraceEnabled(true);
    trace().reset();
    renderer.draw(tree);
    const paint = requireFixture(
      requireFixture(
        trace().frames().at(-1),
        "skia-display-list-budget.test.ts:276: expected trace() .frames() .at(-1)",
      ).paints.find((p) => p.root === root.id),
      "skia-display-list-budget.test.ts:276: expected trace() .frames() .at(-1)! .paints.find((p) => p.root === root.id)",
    );
    expect(paint.outcome).toBe("recorded");
    expect(paint.detail).toBe("evicted");
  } finally {
    windowPictures.forget(other);
    Object.defineProperty(windowPictures, "limit", { value: previousLimit });
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("a window that painted directly after an eviction records as a first one again", () => {
  const surface = requireFixture(kit.MakeSurface(WIDTH, HEIGHT), "expected eviction surface");
  const text = new SkiaText(kit, { ui: face, mono: face });
  const renderer = new SkiaWidgetRenderer();
  const root = new Window({ frame: { name: "Evicted", width: 200, height: 120 } }).child(
    new Box().child(new Text("Evicted")),
  );
  const mounted = root.mount(renderer, targetFor(1, surface, text));
  root.setVisibility(true);
  root.reveal(false);
  const tree = renderer.tree(windowSystem(root).frameId());
  try {
    tree.flush();
    renderer.draw(tree);
    // The budget takes the raster; caching goes off, so the next paint is
    // direct; caching comes back, so the one after records.
    tree.releasePicture("evicted");
    setPictureCaching(false);
    renderer.draw(tree);
    setPictureCaching(true);
    setPaintTraceEnabled(true);
    trace().reset();
    renderer.draw(tree);
    const frame = requireFixture(trace().frames().at(-1), "expected eviction trace frame");
    const paint = requireFixture(
      frame.paints.find((p) => p.root === tree.scene.rootId),
      "expected direct re-record paint",
    );
    expect(paint.outcome).toBe("recorded");
    expect(paint.detail ?? "").not.toContain("evicted");
  } finally {
    setPictureCaching(true);
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

/** Draw `trees` until two frames in a row reuse every root (masks load,
 *  the icon atlas publishes after a quiet spell); the last outcomes. */
async function drawUntilReused(
  trees: readonly SkiaTree[],
  draw: () => void,
): Promise<{ settled: number; last: string[] }> {
  const outcome = (paints: PaintTracePaint[], tree: SkiaTree) =>
    paints.find((paint) => paint.root === tree.scene.rootId)?.outcome ?? "none";
  setPaintTraceEnabled(true);
  let settled = 0;
  let last: string[] = [];
  try {
    for (let attempt = 0; attempt < 20 && settled < 2; attempt++) {
      trace().reset();
      draw();
      const paints = requireFixture(trace().frames().at(-1), "expected reuse trace frame").paints;
      last = trees.map((tree) => outcome(paints, tree));
      if (last.every((o) => o === "reused")) settled++;
      else {
        settled = 0;
        await settle(trees);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  } finally {
    setPaintTraceEnabled(false);
  }
  return { settled, last };
}

/** The trace's outcome and detail for each of `trees` in one drawn frame. */
function tracedFrame(trees: readonly SkiaTree[], draw: () => void): string[] {
  setPaintTraceEnabled(true);
  try {
    trace().reset();
    draw();
    const paints = requireFixture(trace().frames().at(-1), "expected traced frame").paints;
    return trees.map((tree) => {
      const own = paints.find((paint) => paint.root === tree.scene.rootId);
      return own ? `${own.outcome}${own.detail ? ` (${own.detail})` : ""}` : "none";
    });
  } finally {
    setPaintTraceEnabled(false);
  }
}

test("with the frame's rasters over the limit, a second window's new raster does not evict the first", async () => {
  const surface = requireFixture(kit.MakeSurface(WIDTH, HEIGHT), "expected first window surface");
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const target = targetFor(1, surface, text);
  const windowAt = (name: string, left: number, top: number) => {
    const root = new Window({ frame: { name, width: 200, height: 120 } }).child(
      new Box().child(new Text(name)),
    );
    const mounted = root.mount(renderer, target);
    root.setVisibility(true);
    root.setGeometry({ left, top });
    root.reveal(false);
    return { root, mounted, tree: renderer.tree(windowSystem(root).frameId()) };
  };
  const windows = [windowAt("One", 10, 10), windowAt("Two", 230, 10), windowAt("Three", 120, 150)];
  const trees = windows.map((w) => w.tree);
  const draw = () => {
    for (const tree of trees) tree.flush();
    renderer.drawSurface(target, trees);
  };
  const previousLimit = windowPictures.limit;
  try {
    expect(await drawUntilReused(trees, draw)).toEqual({
      settled: 2,
      last: Array.from({ length: 3 }, () => "reused"),
    });
    // The frame's own rasters are three times the limit.
    Object.defineProperty(windowPictures, "limit", { value: Math.floor(windowPictures.bytes / 3) });
    const evictions = windowPictures.evictions;
    // Two windows resize in one frame: each reserves a new raster, the
    // second after the first is already this frame's.
    requireFixture(windows[0], "expected first window").root.setGeometry({ width: 204 });
    requireFixture(windows[1], "expected second window").root.setGeometry({ width: 204 });
    for (const w of windows) w.mounted.flush();
    const resized = tracedFrame(trees, draw).map((o) => o.replace(/ \(.*/, ""));
    expect(resized).toEqual(["recorded", "recorded", "reused"]);
    // Two's reserve evicted neither One's new raster nor Three's, which the
    // frame had yet to draw: over the limit, only the ceiling decides.
    expect(windowPictures.evictions).toBe(evictions);
    for (const tree of trees) expect(tree.cachedPicture).not.toBeNull();
    // Nothing was evicted: the next frame reuses all three.
    expect(tracedFrame(trees, draw)).toEqual(Array.from({ length: 3 }, () => "reused"));
    expect(windowPictures.evictions).toBe(evictions);
  } finally {
    Object.defineProperty(windowPictures, "limit", { value: previousLimit });
    for (const w of windows) w.mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("a window whose raster passes the ceiling paints direct, and as a direct paint does", async () => {
  const surface = requireFixture(
    kit.MakeSurface(WIDTH, HEIGHT),
    "expected oversized window surface",
  );
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const target = targetFor(1, surface, text);
  const root = new Window({ frame: { name: "Huge", width: 240, height: 160 } }).child(
    new Box()
      .p(8)
      .child(new Text("Too big to keep"))
      .child(
        new Box()
          .w(60)
          .h(24)
          .background(Color.rgb(30, 120, 200)),
      ),
  );
  const mounted = root.mount(renderer, target);
  root.setVisibility(true);
  root.setGeometry({ left: 30, top: 20 });
  root.reveal(false);
  const tree = renderer.tree(windowSystem(root).frameId());
  const draw = () => {
    tree.flush();
    surface.getCanvas().clear(kit.WHITE);
    renderer.drawSurface(target, [tree]);
  };
  const pixels = () =>
    requireFixture(
      surface.getCanvas().readPixels(0, 0, {
        width: WIDTH,
        height: HEIGHT,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "expected oversized window pixels",
    );
  const previous = { limit: windowPictures.limit, ceiling: windowPictures.ceiling };
  try {
    // The reference: the same state painted directly, with caching off.
    setPictureCaching(false);
    draw();
    await settle([tree]);
    draw();
    const direct = pixels();
    setPictureCaching(true);
    // The raster (its frame and gutter, 8 bytes a pixel) passes the ceiling.
    Object.defineProperty(windowPictures, "limit", { value: 1024 });
    Object.defineProperty(windowPictures, "ceiling", { value: 2048 });
    const evictions = windowPictures.evictions;
    for (let frame = 0; frame < 2; frame++) {
      const [outcome] = tracedFrame([tree], draw);
      expect(outcome).toMatch(/^direct:budget \(\d+x\d+ raster refused\)$/);
      expect(tree.cachedPicture).toBeNull();
      const shown = pixels();
      expect(shown.some((value) => value !== 255)).toBe(true);
      let differing = 0;
      for (let i = 0; i < shown.length; i++) if (shown[i] !== direct[i]) differing++;
      expect(differing).toBe(0);
    }
    expect(windowPictures.evictions).toBe(evictions);
  } finally {
    setPictureCaching(true);
    Object.defineProperty(windowPictures, "limit", { value: previous.limit });
    Object.defineProperty(windowPictures, "ceiling", { value: previous.ceiling });
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("at scale 2, a replayed list keeps its icon masks through another mask's reserve in the frame", async () => {
  const scale = 2;
  const surface = requireFixture(
    kit.MakeSurface(WIDTH * scale, HEIGHT * scale),
    "expected scale-two mask surface",
  );
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const target = targetFor(scale, surface, text);
  // Only the list shows the icon: a replayed list draws its masks from the
  // picture, without the painter, so only its own touch marks them used.
  const list = new Box()
    .w(WIDTH)
    .h(HEIGHT)
    .child(new Icon("mail"))
    .child(new Text("Desktop").foreground(Color.rgb(30, 60, 90)));
  const mounted = list.mount(renderer, target);
  const tree = renderer.tree(list.id);
  const draw = () => {
    tree.flush();
    surface.getCanvas().clear(kit.WHITE);
    renderer.drawSurface(target, [tree]);
  };
  const other = { releasePicture: () => {} };
  const previousLimit = maskPictures.limit;
  const prepare = tree.prepare.bind(tree);
  try {
    expect(await drawUntilReused([tree], draw)).toEqual({ settled: 2, last: ["reused"] });
    expect(maskPictures.bytes).toBeGreaterThan(0);
    // The mask budget is full: any new mask must go over the limit, which
    // evicts what this frame has not used.
    Object.defineProperty(maskPictures, "limit", { value: maskPictures.bytes });
    const evictions = maskPictures.evictions;
    // Another root's new mask is reserved after the list has replayed.
    let reserved: boolean | null = null;
    tree.prepare = (s, canvas) => {
      const damage = prepare(s, canvas);
      reserved ??= maskPictures.reserve(other, 64);
      return damage;
    };
    expect(tracedFrame([tree], draw)).toEqual(["reused"]);
    expect(reserved).toBe(true);
    // The list's mask was this frame's: kept, not evicted for the new one.
    expect(maskPictures.evictions).toBe(evictions);
    tree.prepare = prepare;
    await settle([tree]);
    // Nothing restored, nothing invalidated: the list still replays.
    expect(tracedFrame([tree], draw)).toEqual(["reused"]);
    expect(maskPictures.evictions).toBe(evictions);
  } finally {
    tree.prepare = prepare;
    maskPictures.forget(other);
    Object.defineProperty(maskPictures, "limit", { value: previousLimit });
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
