import { taken } from "./skia-atlas-fixture.ts";
import { promiseFrom } from "../../std/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
// Output damage, Task 4: every root brings its own image up to date off
// screen (`prepare`), reporting what changed in desktop CSS px, and draws it
// later (`blit`) under whatever clip the compositor set. `paintCached` is the
// two in a row and paints exactly what it painted before the split.
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Button } from "../../gui/internal/widgets/button.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { VideoPlayer } from "../../gui/internal/widgets/video-player.ts";
import { Window, windowSystem } from "../../gui/internal/widgets/window.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer, type SkiaTree } from "./skia-renderer.ts";
import { windowPictures } from "./skia-picture-budget.ts";
import { SkiaWindowEffects } from "./skia-window-effects.ts";
import { holdWindowPresentation } from "../window-work.ts";
import { themePalette } from "../theme-palette.ts";
import { NO_DAMAGE, WINDOW_PICTURE_GUTTER, type OutputDamage } from "./output-damage.ts";
import {
  outputDamageTotals,
  resetOutputDamageDebug,
  setOutputDamageDebug,
} from "./output-damage-debug.ts";
import type { Rect } from "./types.ts";
import {
  BLIT_SKIPPED,
  beginPaintTraceFrame,
  endPaintTraceFrame,
  noteBlitSkipped,
  setPaintTraceEnabled,
  type PaintTraceFrame,
} from "./skia-paint-trace.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

const disposers: Array<() => void> = [];
afterEach(() => {
  for (const dispose of disposers.splice(0).reverse()) dispose();
});

function targetFor(width: number, height: number, extra: Record<string, unknown> = {}) {
  const surface = requireFixture(
    kit.MakeSurface(width, height),
    "skia-output-damage-roots.test.ts:46: expected kit.MakeSurface(width, height)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  disposers.push(() => {
    text.dispose();
    surface.dispose();
  });
  return {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui" as const, size: 14 },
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
    ...extra,
  };
}

type CpuSurface = NonNullable<ReturnType<typeof kit.MakeSurface>>;

function pixels(surface: CpuSurface): Uint8Array {
  const image = surface.makeImageSnapshot();
  try {
    return image.readPixels(0, 0, {
      width: surface.width(),
      height: surface.height(),
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Premul,
      colorSpace: kit.ColorSpace.SRGB,
    }) as Uint8Array;
  } finally {
    image.delete();
  }
}

function maxDelta(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length) return Infinity;
  let max = 0;
  for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i] - b[i]));
  return max;
}

function rectsOf(damage: OutputDamage): readonly Rect[] {
  if (damage.kind !== "rects") throw new Error("expected rects, got full damage");
  return damage.rects;
}

function contains(outer: Rect, inner: Rect): boolean {
  return (
    inner.left >= outer.left &&
    inner.top >= outer.top &&
    inner.right <= outer.right &&
    inner.bottom <= outer.bottom
  );
}

function mountWindow(left = 30, top = 20) {
  const buttons = [new Button("One").w(100).h(30), new Button("Two").w(100).h(30)];
  const content = new Box()
    .flow("column")
    .gap(8)
    .p(8)
    .items("start")
    .background(Color.rgb(255, 255, 255))
    .children(buttons);
  const root = new Window({ frame: { name: "Damage", width: 200, height: 140 } }).child(content);
  const target = targetFor(320, 240);
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, { ...target, left, top });
  disposers.push(() => {
    mounted.dispose();
  });
  const tree: SkiaTree = renderer.tree(windowSystem(root).frameId());
  tree.visible = true;
  root.reveal(false);
  return { root, buttons, target, renderer, mounted, tree };
}

/** Draw until the window's raster is recorded and indexed (the index is
 *  taken in the task after a record). */
async function settle(renderer: SkiaWidgetRenderer, tree: SkiaTree): Promise<void> {
  for (let i = 0; i < 3; i++) {
    renderer.draw(tree);
    await Bun.sleep(0);
  }
}

function windowBounds(tree: SkiaTree): Rect {
  const rect = tree.rect(tree.scene.rootId);
  const g = WINDOW_PICTURE_GUTTER;
  return {
    left: rect.left - g,
    top: rect.top - g,
    right: rect.right + g,
    bottom: rect.bottom + g,
    width: rect.width + g * 2,
    height: rect.height + g * 2,
  };
}

test("WINDOW_PICTURE_GUTTER is the 16px window shadow gutter", () => {
  expect(WINDOW_PICTURE_GUTTER).toBe(16);
});

test("prepare on hover reports bounded damage and draws nothing to the output", async () => {
  const { tree, renderer, target } = mountWindow();
  await settle(renderer, tree);
  // A settled picture; a second prepare reuses it.
  expect(tree.prepare(1)).toEqual(NO_DAMAGE);
  // The pointer enters the window (the frame's own hover state changes,
  // which repaints it whole), settles, then moves to another button.
  const box = tree.rect(tree.scene.rootId);
  renderer.pointer(tree, { type: "move", x: box.left + 50, y: box.top + 50 });
  await settle(renderer, tree);
  const first = tree.hover;
  renderer.pointer(tree, { type: "move", x: box.left + 50, y: box.top + 90 });
  expect(tree.hover).not.toBe(first);
  tree.flush();
  const before = pixels(target.surface);
  const damage = tree.prepare(1);
  // Nothing reached the output.
  expect(maxDelta(before, pixels(target.surface))).toBe(0);
  const rects = rectsOf(damage);
  expect(rects.length).toBeGreaterThan(0);
  const bounds = windowBounds(tree);
  const area = rects.reduce((sum, r) => sum + r.width * r.height, 0);
  expect(area).toBeLessThan(bounds.width * bounds.height);
  // Desktop px: inside the window, which sits at (30, 20).
  for (const rect of rects) expect(contains(bounds, rect)).toBe(true);
  expect(tree.presentation([1, 0]).content).toEqual(damage);
});

test("prepare after a full re-record reports bounds including the 16px gutter", async () => {
  const { tree, renderer } = mountWindow();
  await settle(renderer, tree);
  tree.invalidate();
  const damage = tree.prepare(1);
  expect(rectsOf(damage)).toEqual([windowBounds(tree)]);
  const presentation = tree.presentation([3, 7]);
  expect(presentation.bounds).toEqual(windowBounds(tree));
  expect(presentation.stack).toEqual([3, 7]);
  expect(presentation.id).toBe(tree.scene.rootId);
  expect(presentation.visible).toBe(true);
});

test("move by 37px changes presentation bounds by 37px", async () => {
  const { tree, renderer, root } = mountWindow();
  await settle(renderer, tree);
  const before = requireFixture(
    tree.presentation([0, 0]).bounds,
    "skia-output-damage-roots.test.ts:203: expected tree.presentation([0, 0]).bounds",
  );
  root.setGeometry({ left: tree.left + 37, top: tree.top });
  tree.flush();
  tree.prepare(1);
  const after = requireFixture(
    tree.presentation([0, 0]).bounds,
    "skia-output-damage-roots.test.ts:207: expected tree.presentation([0, 0]).bounds",
  );
  expect(after.left - before.left).toBe(37);
  expect(after.right - before.right).toBe(37);
  expect(after.top).toBe(before.top);
  expect(after.bottom).toBe(before.bottom);
});

test("inactive window presents opacity 0.92", async () => {
  const { tree, renderer } = mountWindow();
  renderer.draw(tree);
  await Bun.sleep(0);
  const state = {
    visible: true,
    minimized: false,
    active: false,
    closed: false,
    collapsed: false,
    maximized: false,
    attention: false,
    notResponding: false,
    offDesktop: false,
    taskButtonHidden: false,
    pinned: false,
    unsaved: false,
  };
  for (const [active, opacity] of [
    [false, 0.92],
    [true, 1],
  ] as const) {
    const projection = renderer.prepareWindowFrameProjection(tree, {
      id: tree.scene.rootId,
      revision: tree.frameProjectionIssuedRevision + 1,
      expectedAcceptedRevision: tree.frameProjectionAcceptedRevision,
      state: { ...state, active },
    });
    projection.commit();
    projection.publish();
    renderer.draw(tree);
    expect(tree.presentation([0, 0]).opacity).toBeCloseTo(opacity, 5);
  }
});

test("display-list re-record reports old ∪ new extent; reuse reports none", () => {
  const child = new Box()
    .w(40)
    .h(20)
    .background(Color.rgb(200, 30, 30));
  const root = new Box().w(160).h(100).p(10).child(child);
  const target = targetFor(240, 160);
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, { ...target, left: 20, top: 10 });
  disposers.push(() => {
    mounted.dispose();
  });
  const tree = renderer.tree(root.id);
  tree.flush();
  renderer.draw(tree);
  expect(tree.prepare(1)).toEqual(NO_DAMAGE);
  const old = requireFixture(
    tree.presentation([0, 0]).bounds,
    "skia-output-damage-roots.test.ts:263: expected tree.presentation([0, 0]).bounds",
  );
  expect(old).not.toBeNull();
  // Desktop px: the root's own box at (20, 10), with the paint edge.
  expect(old.left).toBeLessThanOrEqual(20);
  expect(old.top).toBeLessThanOrEqual(10);
  root.w(200);
  mounted.flush();
  tree.flush();
  const damage = tree.prepare(1);
  const next = requireFixture(
    tree.presentation([0, 0]).bounds,
    "skia-output-damage-roots.test.ts:272: expected tree.presentation([0, 0]).bounds",
  );
  expect(next.right).toBeGreaterThan(old.right);
  const rects = rectsOf(damage);
  const union = rects.reduce(
    (box, r) => ({
      left: Math.min(box.left, r.left),
      top: Math.min(box.top, r.top),
      right: Math.max(box.right, r.right),
      bottom: Math.max(box.bottom, r.bottom),
    }),
    { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
  );
  expect(union.left).toBeLessThanOrEqual(Math.min(old.left, next.left));
  expect(union.top).toBeLessThanOrEqual(Math.min(old.top, next.top));
  expect(union.right).toBeGreaterThanOrEqual(Math.max(old.right, next.right));
  expect(union.bottom).toBeGreaterThanOrEqual(Math.max(old.bottom, next.bottom));
  renderer.draw(tree);
  expect(tree.prepare(1)).toEqual(NO_DAMAGE);
});

test("display-list root that sampled a video last frame reports null bounds", () => {
  const frame = requireFixture(
    kit.MakeImage(
      {
        width: 2,
        height: 2,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      },
      new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255, 0, 0, 255, 255, 255, 0, 0, 255]),
      8,
    ),
    "skia-output-damage-roots.test.ts:293: expected kit.MakeImage( { width: 2, height: 2, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, }, new U",
  );
  disposers.push(() => {
    frame.delete();
  });
  let source: string | undefined;
  const video = new VideoPlayer().w(120).h(80);
  const root = new Box().w(120).h(80).child(video);
  const target = targetFor(160, 120, {
    clock: { now: () => 0 },
    videoMedia: {
      available: () => true,
      create: () => ({
        sync(content: { mediaSource?: string }) {
          source = content.mediaSource;
        },
        command() {},
        image() {
          return source ? frame : null;
        },
        presented() {},
        dispose() {},
      }),
    },
  });
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, target);
  disposers.push(() => {
    mounted.dispose();
  });
  const tree = renderer.tree(root.id);
  const draw = () => {
    mounted.flush();
    tree.flush();
    renderer.draw(tree);
  };
  draw();
  expect(tree.presentation([0, 0]).bounds).not.toBeNull();
  video.source("clip.mp4");
  draw();
  // The last paint sampled the video: nothing bounds what the next one shows.
  expect(tree.presentation([0, 0]).bounds).toBeNull();
  expect(tree.prepare(1).kind).toBe("full");
});

test("reused list with an animating dot reports only the dot's extent", () => {
  const dot = new Box()
    .w(6)
    .h(6)
    .background(Color.rgb(200, 30, 30));
  widgetKernel(dot).paint({ animation: { kind: "pulse", durationMs: 1000 } });
  const root = new Box()
    .flow("column")
    .w(200)
    .h(80)
    .gap(6)
    .p(10)
    .background(Color.rgb(250, 250, 245))
    .child(new Text("Caption that stays put"))
    .child(dot);
  const clock = { time: 0 };
  const target = targetFor(260, 120, { reducedMotion: false, clock: { now: () => clock.time } });
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, { ...target, left: 30, top: 15 });
  disposers.push(() => {
    mounted.dispose();
  });
  const tree = renderer.tree(root.id);
  tree.flush();
  renderer.draw(tree);
  clock.time = 250;
  renderer.draw(tree);
  clock.time = 500;
  const damage = tree.prepare(1);
  const rects = rectsOf(damage);
  expect(rects.length).toBe(1);
  const dotRect = tree.rect(dot.id);
  const region = rects[0];
  // The dot's own extent (its box with the paint edge), in desktop px.
  expect(contains(region, dotRect)).toBe(true);
  expect(region.width).toBeLessThan(20);
  expect(region.height).toBeLessThan(20);
  // Bounds hold the whole root, the dot's motion included.
  const bounds = requireFixture(
    tree.presentation([0, 0]).bounds,
    "skia-output-damage-roots.test.ts:379: expected tree.presentation([0, 0]).bounds",
  );
  expect(bounds).not.toBeNull();
  expect(contains(bounds, region)).toBe(true);
  expect(contains(bounds, tree.rect(root.id))).toBe(true);
});

test("an unblitted root's picture survives another root's reserve in the same frame", async () => {
  const a = mountWindow(10, 10);
  const b = mountWindow(60, 40);
  await settle(a.renderer, a.tree);
  await settle(b.renderer, b.tree);
  const previousLimit = windowPictures.limit;
  try {
    windowPictures.beginFrame();
    expect(a.tree.prepare(1)).toEqual(NO_DAMAGE);
    const picture = a.tree.cachedPicture;
    expect(picture).not.toBeNull();
    // b is resized, so its new raster reserves anew. The limit leaves room
    // for b's raster alone: only a, not yet blitted, could be evicted for it.
    b.root.setGeometry({ width: 180, height: 120 });
    b.tree.flush();
    const rect = b.tree.rect(b.tree.scene.rootId);
    const gutter = WINDOW_PICTURE_GUTTER * 2;
    const bBytes = Math.ceil(rect.width + gutter) * Math.ceil(rect.height + gutter) * 8;
    Object.defineProperty(windowPictures, "limit", { value: bBytes + 1 });
    b.tree.prepare(1);
    expect(b.tree.cachedPicture).not.toBeNull();
    expect(a.tree.cachedPicture).toBe(picture);
  } finally {
    Object.defineProperty(windowPictures, "limit", { value: previousLimit });
  }
});

test("paintCached and prepare + blit paint what a direct paint of the same state does", async () => {
  const { tree, renderer, target } = mountWindow();
  await settle(renderer, tree);
  const reference = requireFixture(
    kit.MakeSurface(320, 240),
    "skia-output-damage-roots.test.ts:415: expected kit.MakeSurface(320, 240)",
  );
  disposers.push(() => {
    reference.dispose();
  });
  const paintDirect = () => {
    const canvas = reference.getCanvas();
    canvas.clear(kit.TRANSPARENT);
    canvas.save();
    canvas.translate(tree.left, tree.top);
    tree.painter.paint(
      canvas,
      tree.scene,
      tree.layout,
      tree.pendingSliderProjections,
      tree.progressStarts,
    );
    canvas.restore();
    return pixels(reference);
  };
  const paintCached = () => {
    const canvas = target.surface.getCanvas();
    canvas.clear(kit.TRANSPARENT);
    canvas.save();
    canvas.translate(tree.left, tree.top);
    tree.paintCached(canvas);
    canvas.restore();
    return pixels(target.surface);
  };
  // Recorded, then reused, then repainted after a hover, then prepared and
  // blitted separately: each the same as a direct paint of the same state.
  tree.invalidate();
  expect(maxDelta(paintCached(), paintDirect())).toBeLessThanOrEqual(1);
  expect(maxDelta(paintCached(), paintDirect())).toBeLessThanOrEqual(1);
  const box = tree.rect(tree.scene.rootId);
  renderer.pointer(tree, { type: "move", x: box.left + 50, y: box.top + 50 });
  expect(maxDelta(paintCached(), paintDirect())).toBeLessThanOrEqual(1);
  renderer.pointer(tree, { type: "move", x: box.left + 50, y: box.top + 90 });
  tree.prepare(1);
  const canvas = target.surface.getCanvas();
  canvas.clear(kit.TRANSPARENT);
  canvas.save();
  canvas.translate(tree.left, tree.top);
  tree.blit(canvas, true);
  canvas.restore();
  expect(maxDelta(pixels(target.surface), paintDirect())).toBeLessThanOrEqual(1);
});

test("a compose records a root it left undrawn as blit:skipped outside damage", () => {
  setPaintTraceEnabled(true);
  try {
    beginPaintTraceFrame();
    noteBlitSkipped(7, "window");
    endPaintTraceFrame();
    const frames = requireFixture(
      (globalThis as { yoreSkiaPaint?: { frames(): PaintTraceFrame[] } }).yoreSkiaPaint,
      "skia-output-damage-roots.test.ts:466: expected ( globalThis as { yoreSkiaPaint?: { frames(): PaintTraceFrame[] } } ).yoreSkiaPaint",
    ).frames();
    expect(
      requireFixture(frames.at(-1), "skia-output-damage-roots.test.ts:469: expected frames.at(-1)")
        .paints,
    ).toContainEqual({
      root: 7,
      kind: "window",
      outcome: BLIT_SKIPPED,
    });
    expect(BLIT_SKIPPED).toBe("blit:skipped outside damage");
  } finally {
    setPaintTraceEnabled(false);
  }
});

/** The window's frame state, for frame projections. */
const FRAME_STATE = {
  visible: true,
  minimized: false,
  active: true,
  closed: false,
  collapsed: false,
  maximized: false,
  attention: false,
  notResponding: false,
  offDesktop: false,
  taskButtonHidden: false,
  pinned: false,
  unsaved: false,
};

function project(
  renderer: SkiaWidgetRenderer,
  tree: SkiaTree,
  state: Partial<typeof FRAME_STATE>,
): void {
  const projection = renderer.prepareWindowFrameProjection(tree, {
    id: tree.scene.rootId,
    revision: tree.frameProjectionIssuedRevision + 1,
    expectedAcceptedRevision: tree.frameProjectionAcceptedRevision,
    state: { ...FRAME_STATE, ...state },
  });
  projection.commit();
  projection.publish();
}

test("a held raster that is not the one presented last reports its bounds", async () => {
  const { tree, renderer } = mountWindow();
  await settle(renderer, tree);
  // Three consecutive input changes send the window direct; its last raster
  // is kept as a fallback.
  for (let i = 0; i < 3; i++) {
    tree.invalidate();
    renderer.draw(tree);
  }
  tree.invalidate();
  tree.prepare(1);
  expect(tree.cachedPicture).not.toBeNull();
  const release = holdWindowPresentation(tree.scene.rootId, performance.now() + 1000);
  try {
    // Held: the fallback raster shows, which is not what was presented.
    expect(rectsOf(tree.prepare(1))).toEqual([windowBounds(tree)]);
    // Held again, the same raster: nothing changed.
    expect(tree.prepare(1)).toEqual(NO_DAMAGE);
  } finally {
    release();
  }
});

test("a changed not-responding overlay reports the window's bounds", async () => {
  const { tree, renderer } = mountWindow();
  await settle(renderer, tree);
  project(renderer, tree, {});
  await settle(renderer, tree);
  expect(tree.prepare(1)).toEqual(NO_DAMAGE);
  project(renderer, tree, { notResponding: true });
  renderer.draw(tree);
  expect(tree.presentation([0, 0]).content).toEqual({
    kind: "rects",
    rects: [windowBounds(tree)],
  });
  expect(tree.prepare(1)).toEqual(NO_DAMAGE);
  project(renderer, tree, { notResponding: false });
  renderer.draw(tree);
  expect(tree.presentation([0, 0]).content).toEqual({
    kind: "rects",
    rects: [windowBounds(tree)],
  });
});

test("a root no longer laid out reports where it was", async () => {
  const { tree, renderer } = mountWindow();
  await settle(renderer, tree);
  const was = requireFixture(
    tree.presentation([0, 0]).bounds,
    "skia-output-damage-roots.test.ts:558: expected tree.presentation([0, 0]).bounds",
  );
  const has = tree.layout.has.bind(tree.layout);
  tree.layout.has = (id) => (id === tree.scene.rootId ? false : has(id));
  try {
    expect(rectsOf(tree.prepare(1))).toEqual([was]);
    expect(
      requireFixture(
        tree.presentation([0, 0]).bounds,
        "skia-output-damage-roots.test.ts:563: expected tree.presentation([0, 0]).bounds",
      ).width,
    ).toBe(0);
  } finally {
    tree.layout.has = has;
  }
});

test("a root moved between prepare and blit prepares again and reports late damage", async () => {
  const { tree, renderer, target, root } = mountWindow();
  await settle(renderer, tree);
  const before = windowBounds(tree);
  const prepare = tree.prepare.bind(tree);
  let moved = false;
  tree.prepare = (scale, canvas) => {
    const damage = prepare(scale, canvas);
    // Something (window effects, the frame-end drain) moves the root after
    // the composition prepared it and before its blit.
    if (!moved) {
      moved = true;
      root.setGeometry({ left: tree.left + 37, top: tree.top });
      tree.flush();
    }
    return damage;
  };
  // The composition takes the late damage after its blits; keep what it got.
  const take = tree.takeLateDamage.bind(tree);
  const taken: OutputDamage[] = [];
  tree.takeLateDamage = () => {
    const damage = take();
    if (damage.kind === "full" || damage.rects.length) taken.push(damage);
    return damage;
  };
  try {
    take();
    renderer.draw(tree);
  } finally {
    tree.prepare = prepare;
    tree.takeLateDamage = take;
  }
  const after = windowBounds(tree);
  expect(after.left - before.left).toBe(37);
  expect(taken.length).toBe(1);
  expect(rectsOf(taken[0])).toEqual([before, after]);
  // A whole-pixel move reuses the raster: nothing changed inside it, only
  // where it is.
  expect(tree.presentation([0, 0]).content).toEqual(NO_DAMAGE);
  expect(tree.presentation([0, 0]).bounds).toEqual(after);
  // Taking it empties it.
  expect(tree.takeLateDamage()).toEqual(NO_DAMAGE);
  // The blit drew the moved window: the same pixels as a fresh composition.
  const ours = pixels(target.surface);
  renderer.draw(tree);
  expect(maxDelta(ours, pixels(target.surface))).toBe(0);
});

test("a morph running more than three frames goes direct (records at most three times)", async () => {
  const { tree, renderer, target, root } = mountWindow();
  await settle(renderer, tree);
  let now = 0;
  const effects = new SkiaWindowEffects(
    kit,
    { program: () => ({ delete() {} }), buffer: () => ({ delete() {} }), draw() {} },
    () => [tree],
    () => {},
    () => now,
    () => false,
  );
  disposers.push(() => {
    effects.dispose();
  });
  renderer.drawSurface(target, [tree], effects);
  void effects.morphResize(tree.scene.rootId, () => root.setGeometry({ width: 280, height: 200 }));
  setPaintTraceEnabled(true);
  const trace = () =>
    requireFixture(
      (globalThis as { yoreSkiaPaint?: { frames(): PaintTraceFrame[]; reset(): void } })
        .yoreSkiaPaint,
      "skia-output-damage-roots.test.ts:634: expected (globalThis as { yoreSkiaPaint?: { frames(): PaintTraceFrame[]; reset(): void } }) .yoreSkiaPaint",
    );
  let recorded = 0;
  let direct = 0;
  try {
    // 230 ms of morph, a frame every 20 ms: stay inside it.
    for (let frame = 0; frame < 10; frame++) {
      trace().reset();
      renderer.drawSurface(target, [tree], effects);
      for (const paint of requireFixture(
        trace().frames().at(-1),
        "skia-output-damage-roots.test.ts:643: expected trace().frames().at(-1)",
      ).paints)
        if (paint.root === tree.scene.rootId) {
          if (paint.outcome === "recorded") recorded++;
          if (paint.outcome.startsWith("direct:")) direct++;
        }
      now += 20;
    }
  } finally {
    setPaintTraceEnabled(false);
  }
  expect(tree.effectGeometry).not.toBeNull();
  expect(recorded).toBeLessThanOrEqual(3);
  expect(direct).toBeGreaterThan(0);
});

test("a root changed after every prepare keeps its miss streak and goes direct", async () => {
  const { tree, renderer } = mountWindow();
  await settle(renderer, tree);
  const prepare = tree.prepare.bind(tree);
  let blitPrepares = 0;
  tree.prepare = (scale, canvas) => {
    const damage = prepare(scale, canvas);
    // A patch lands after the composition's prepare (the frame-end drain's
    // case): the blit prepares again, with changed inputs.
    tree.invalidate();
    blitPrepares++;
    return damage;
  };
  setPaintTraceEnabled(true);
  const trace = () =>
    requireFixture(
      (globalThis as { yoreSkiaPaint?: { frames(): PaintTraceFrame[]; reset(): void } })
        .yoreSkiaPaint,
      "skia-output-damage-roots.test.ts:673: expected (globalThis as { yoreSkiaPaint?: { frames(): PaintTraceFrame[]; reset(): void } }) .yoreSkiaPaint",
    );
  const outcomes: string[] = [];
  try {
    for (let frame = 0; frame < 6; frame++) {
      trace().reset();
      renderer.draw(tree);
      outcomes.push(
        requireFixture(
          requireFixture(
            trace().frames().at(-1),
            "skia-output-damage-roots.test.ts:681: expected trace() .frames() .at(-1)",
          )
            .paints.filter((paint) => paint.root === tree.scene.rootId)
            .map((paint) => paint.outcome)
            .at(-1),
          "skia-output-damage-roots.test.ts:681: expected trace() .frames() .at(-1)! .paints.filter((paint) => paint.root === tree.scene.rootId) .map((paint) => paint.outcome) .at(-1)",
        ),
      );
    }
  } finally {
    setPaintTraceEnabled(false);
    tree.prepare = prepare;
  }
  expect(blitPrepares).toBe(6);
  // Each frame's last word is the blit's prepare: a superseded prepare does
  // not reset the streak, so the third consecutive change paints direct.
  expect(outcomes.slice(0, 2)).toEqual(["recorded", "recorded"]);
  expect(outcomes.slice(2).every((outcome) => outcome === "direct:misses")).toBe(true);
});

// Output damage, Task 11: a display list that re-records reports the changed
// nodes' extents (old and new), not its whole old ∪ new bounds, when the
// scene says what changed. Anything else it cannot bound reports bounds.

function unionOf(rects: readonly Rect[]): Rect {
  const box = rects.reduce(
    (box, r) => ({
      left: Math.min(box.left, r.left),
      top: Math.min(box.top, r.top),
      right: Math.max(box.right, r.right),
      bottom: Math.max(box.bottom, r.bottom),
    }),
    { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
  );
  return { ...box, width: box.right - box.left, height: box.bottom - box.top };
}

function meets(a: Rect, b: Rect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

function areaOf(rects: readonly Rect[]): number {
  return rects.reduce((sum, r) => sum + r.width * r.height, 0);
}

/** A taskbar-shaped strip: a start caption, a task button, and a tray whose
 *  clock text ticks. */
function taskbarLike(clockWidth: number | null = 60) {
  const start = new Text("Start");
  const task = new Button("Notes").w(120).h(24);
  const clock = new Text("12:34");
  if (clockWidth !== null) clock.w(clockWidth);
  const after = new Text("EN");
  const root = new Box()
    .flow("row")
    .w(480)
    .h(32)
    .gap(8)
    .p(4)
    .items("center")
    .background(Color.rgb(230, 230, 236))
    .children([start, task, clock, after]);
  const target = targetFor(560, 80);
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, { ...target, left: 20, top: 30 });
  disposers.push(() => {
    mounted.dispose();
  });
  const tree = renderer.tree(root.id);
  tree.visible = true;
  const draw = () => {
    mounted.flush();
    tree.flush();
    renderer.draw(tree);
  };
  draw();
  draw();
  return { root, start, task, clock, after, target, renderer, mounted, tree, draw };
}

test("taskbar-like root changing one text node reports only that node's extent", () => {
  const t = taskbarLike();
  expect(t.tree.prepare(1)).toEqual(NO_DAMAGE);
  const bounds = requireFixture(
    t.tree.presentation([0, 0]).bounds,
    "Expected benchmark fixture: t.tree.presentation([0, 0]).bounds",
  );
  const clockBox = t.tree.rect(t.clock.id);
  const startBox = t.tree.rect(t.start.id);
  const taskBox = t.tree.rect(t.task.id);
  t.clock.text("12:35");
  t.mounted.flush();
  t.tree.flush();
  const rects = rectsOf(t.tree.prepare(1));
  const union = unionOf(rects);
  // The clock's box is covered, with its paint edge.
  expect(contains(union, clockBox)).toBe(true);
  expect(union.left).toBeGreaterThanOrEqual(clockBox.left - 4);
  expect(union.right).toBeLessThanOrEqual(clockBox.right + 4);
  // Nothing else in the strip is damaged.
  expect(meets(union, startBox)).toBe(false);
  expect(meets(union, taskBox)).toBe(false);
  expect(areaOf(rects)).toBeLessThan((bounds.width * bounds.height) / 4);
});

test("a clock that widens damages the sibling it pushes, old and new", () => {
  const t = taskbarLike(null);
  t.tree.prepare(1);
  const oldAfter = t.tree.rect(t.after.id);
  const startBox = t.tree.rect(t.start.id);
  t.clock.text("12:34:56 PM");
  t.mounted.flush();
  t.tree.flush();
  const newAfter = t.tree.rect(t.after.id);
  expect(newAfter.left).toBeGreaterThan(oldAfter.left);
  const rects = rectsOf(t.tree.prepare(1));
  const union = unionOf(rects);
  expect(contains(union, oldAfter)).toBe(true);
  expect(contains(union, newAfter)).toBe(true);
  expect(meets(union, startBox)).toBe(false);
});

test("a display list whose paint input changed reports old ∪ new bounds", () => {
  const t = taskbarLike();
  t.tree.prepare(1);
  const bounds = requireFixture(
    t.tree.presentation([0, 0]).bounds,
    "Expected benchmark fixture: t.tree.presentation([0, 0]).bounds",
  );
  t.clock.text("12:35");
  t.mounted.flush();
  t.tree.flush();
  // An invalidation says nothing about where: the whole list.
  t.tree.invalidate();
  const union = unionOf(rectsOf(t.tree.prepare(1)));
  expect(contains(union, bounds)).toBe(true);
});

test("a display list moved and re-recorded reports old ∪ new bounds", () => {
  const t = taskbarLike();
  t.tree.prepare(1);
  const old = requireFixture(
    t.tree.presentation([0, 0]).bounds,
    "Expected benchmark fixture: t.tree.presentation([0, 0]).bounds",
  );
  t.clock.text("12:35");
  t.mounted.flush();
  t.tree.flush();
  t.tree.left += 13;
  const union = unionOf(rectsOf(t.tree.prepare(1)));
  const next = requireFixture(
    t.tree.presentation([0, 0]).bounds,
    "Expected benchmark fixture: t.tree.presentation([0, 0]).bounds",
  );
  expect(contains(union, old)).toBe(true);
  expect(contains(union, next)).toBe(true);
});

for (const scale of [1, 2])
  test(`a ticking clock composes at age 1 what a full compose does (scale ${String(scale)})`, () => {
    const start = new Text("Start");
    const clock = new Text("12:34").w(60);
    const root = new Box()
      .flow("row")
      .w(300)
      .h(32)
      .gap(8)
      .p(4)
      .items("center")
      .background(Color.rgb(230, 230, 236))
      .children([start, new Button("Notes").w(100).h(24), clock]);
    const surface = requireFixture(
      kit.MakeSurface(360 * scale, 80 * scale),
      "Expected benchmark fixture: kit.MakeSurface(360 * scale, 80 * scale)",
    );
    const target = { ...targetFor(360, 80), surface, scale };
    disposers.push(() => {
      surface.dispose();
    });
    const renderer = new SkiaWidgetRenderer();
    const mounted = root.mount(renderer, { ...target, left: 10, top: 20 });
    disposers.push(() => {
      mounted.dispose();
    });
    const tree = renderer.tree(root.id);
    tree.visible = true;
    const frame = (age?: number) => {
      mounted.flush();
      tree.flush();
      return renderer.drawSurface(target, [tree], undefined, age ? { bufferAge: age } : {});
    };
    frame();
    frame();
    for (const time of ["12:35", "12:36", "1:07", "12:40"]) {
      clock.text(time);
      const result = frame(1);
      expect(result.drawn).toBe(true);
      const rects = rectsOf(result.damage);
      expect(areaOf(rects)).toBeLessThan((360 * 80 * scale * scale) / 8);
      const ours = pixels(surface);
      frame();
      expect(maxDelta(ours, pixels(surface))).toBe(0);
    }
  });

// The Start menu's icon column (b6): a display list re-recorded for a hover
// sampled icons the atlas had snapshotted since the list it replaced was
// recorded (the atlas tells its owners only on a 200 ms timer), so every
// icon changed while the damage named only the hovered row.
test("a display list that re-records across an atlas snapshot damages the icons it drew", async () => {
  const asset = "img/icons/pixelarticons/display-list-atlas-generation.svg";
  const svg = new TextEncoder().encode(
    '<svg viewBox="0 0 24 24"><path d="M2 2h4v2h2v2h2v2h2v2h-2v2h-2v2H8v2H6v2H2z"/><path d="M14 4h8v4h-8z"/></svg>',
  );
  const icon = new Box().w(16).h(16).flexNone().mask(asset);
  const label = new Text("Accessories");
  const root = new Box()
    .flow("row")
    .w(240)
    .h(32)
    .gap(8)
    .p(4)
    .items("center")
    .background(Color.rgb(230, 230, 236))
    .children([icon, label]);
  const target = targetFor(300, 80, { assets: { read: () => promiseFrom(() => svg) } });
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, { ...target, left: 10, top: 20 });
  disposers.push(() => {
    mounted.dispose();
  });
  const tree = renderer.tree(root.id);
  tree.visible = true;
  const frame = (age?: number) => {
    mounted.flush();
    tree.flush();
    return renderer.drawSurface(target, [tree], undefined, age ? { bufferAge: age } : {});
  };
  const cache = tree.masks.cache;
  // The mask arrives and the list re-records with it, drawn from the mask
  // itself; that draw asks for an atlas sprite, filled by a job.
  for (let i = 0; i < 100 && !cache.atlas(asset, 16, 16, 1); i++) {
    frame();
    await Bun.sleep(2);
  }
  const atlas = cache.atlas(asset, 16, 16, 1);
  expect(atlas).not.toBeNull();
  // Held: no draw snapshots the page inline however long this takes.
  cache.withoutAtlasChanges(() => {
    frame();
    frame();
  });
  expect(tree.blitPlanKind()).toBe("list");
  expect(requireFixture(atlas, "Expected fixture value").dirty).toBe(true);
  // The page snapshots before its owners hear of it.
  const variant = cache.atlasVariant(asset, 16, 16, 1);
  const before = cache.atlasVersion(variant);
  expect(taken(requireFixture(atlas, "Expected fixture value")).sprite(asset)).not.toBeNull();
  // Not vacuous: the list presented now drew the icon from its mask.
  expect(cache.atlasVersion(variant)).toBeGreaterThan(before);
  const iconBox = tree.rect(icon.id);
  label.text("Accessories!");
  const result = frame(1);
  expect(result.drawn).toBe(true);
  const union = unionOf(rectsOf(result.damage));
  const ours = pixels(target.surface);
  frame();
  expect(maxDelta(ours, pixels(target.surface))).toBe(0);
  expect(contains(union, iconBox)).toBe(true);
});

// The same race inside one record (b6 review): the first icon is drawn from
// its mask, the page snapshots during the second icon's draw, and that
// snapshot bumps the first icon's version too. Read after the record, the
// list would keep the first icon's new version though it drew the old
// pixels, and the next re-record would draw it from the sprite unnoticed.
test("an atlas snapshot between two icons' draws in one record damages the next re-record", async () => {
  const assets = [
    "img/icons/pixelarticons/display-list-mid-record-a.svg",
    "img/icons/pixelarticons/display-list-mid-record-b.svg",
  ];
  const svg = new TextEncoder().encode(
    '<svg viewBox="0 0 24 24"><path d="M2 2h4v2h2v2h2v2h2v2h-2v2h-2v2H8v2H6v2H2z"/><path d="M14 4h8v4h-8z"/></svg>',
  );
  const [first, second] = assets.map((asset) => new Box().w(16).h(16).flexNone().mask(asset));
  const label = new Text("Accessories");
  const root = new Box()
    .flow("row")
    .w(240)
    .h(32)
    .gap(8)
    .p(4)
    .items("center")
    .background(Color.rgb(230, 230, 236))
    .children([
      requireFixture(first, "Expected fixture value"),
      requireFixture(second, "Expected fixture value"),
      label,
    ]);
  const target = targetFor(300, 80, { assets: { read: () => promiseFrom(() => svg) } });
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, { ...target, left: 10, top: 20 });
  disposers.push(() => {
    mounted.dispose();
  });
  const tree = renderer.tree(root.id);
  tree.visible = true;
  const frame = (age?: number) => {
    mounted.flush();
    tree.flush();
    return renderer.drawSurface(target, [tree], undefined, age ? { bufferAge: age } : {});
  };
  const cache = tree.masks.cache;
  const filled = () => assets.every((asset) => cache.atlas(asset, 16, 16, 1));
  for (let i = 0; i < 100 && !filled(); i++) {
    frame();
    await Bun.sleep(2);
  }
  expect(filled()).toBe(true);
  const page = requireFixture(
    cache.atlas(requireFixture(assets[1], "Expected fixture value"), 16, 16, 1),
    "Expected fixture value",
  );
  // Both icons on one page, neither in its snapshot yet.
  expect(cache.atlas(requireFixture(assets[0], "Expected fixture value"), 16, 16, 1)).toBe(page);
  cache.withoutAtlasChanges(() => {
    frame();
    frame();
  });
  expect(tree.blitPlanKind()).toBe("list");
  expect(page.dirty).toBe(true);
  const variant = cache.atlasVariant(
    requireFixture(assets[0], "Expected fixture value"),
    16,
    16,
    1,
  );
  const before = cache.atlasVersion(variant);
  // Record N: the first icon draws from its mask (the page is held), then
  // the page snapshots before the second icon's draw, which samples it.
  let armed = true;
  const draw = tree.masks.draw.bind(tree.masks);
  tree.masks.draw = (id, canvas, rect, color) => {
    draw(id, canvas, rect, color);
    if (armed && id === requireFixture(first, "Expected fixture value").id) {
      armed = false;
      expect(
        taken(page).sprite(requireFixture(assets[1], "Expected fixture value")),
      ).not.toBeNull();
    }
  };
  const check = (text: string) => {
    label.text(text);
    const result = cache.withoutAtlasChanges(() => frame(1));
    expect(result.drawn).toBe(true);
    const ours = pixels(target.surface);
    frame();
    expect(maxDelta(ours, pixels(target.surface))).toBe(0);
    return result;
  };
  check("Accessories!");
  expect(armed).toBe(false);
  // Not vacuous: the snapshot bumped the first icon's version mid-record.
  expect(cache.atlasVersion(variant)).toBeGreaterThan(before);
  // Record N+1: the first icon now draws from the sprite.
  const result = check("Accessories?");
  expect(
    contains(
      unionOf(rectsOf(result.damage)),
      tree.rect(requireFixture(first, "Expected fixture value").id),
    ),
  ).toBe(true);
});

// The window raster's twin: it re-records whole when a sprite it drew has
// changed (a partial repaint would mix generations against a fresh paint).
// The record's snapshot of the first icon's sprite came after its draw, so
// the next prepare must still find it, though the revision was read after.
test("an atlas snapshot between two icons' draws in one window record re-records it next", async () => {
  const assets = [
    "img/icons/pixelarticons/window-mid-record-a.svg",
    "img/icons/pixelarticons/window-mid-record-b.svg",
  ];
  const svg = new TextEncoder().encode(
    '<svg viewBox="0 0 24 24"><path d="M2 2h4v2h2v2h2v2h2v2h-2v2h-2v2H8v2H6v2H2z"/><path d="M14 4h8v4h-8z"/></svg>',
  );
  const [first, second] = assets.map((asset) => new Box().w(16).h(16).flexNone().mask(asset));
  const label = new Text("Accessories");
  const content = new Box()
    .flow("row")
    .gap(8)
    .p(4)
    .items("center")
    .background(Color.rgb(230, 230, 236))
    .children([
      requireFixture(first, "Expected fixture value"),
      requireFixture(second, "Expected fixture value"),
      label,
    ]);
  const root = new Window({ frame: { name: "Atlas", width: 240, height: 90 } }).child(content);
  const target = targetFor(320, 160, { assets: { read: () => promiseFrom(() => svg) } });
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, { ...target, left: 30, top: 20 });
  disposers.push(() => {
    mounted.dispose();
  });
  const tree = renderer.tree(windowSystem(root).frameId());
  tree.visible = true;
  root.reveal(false);
  const frame = () => {
    mounted.flush();
    tree.flush();
    return cache.withoutAtlasChanges(() =>
      renderer.drawSurface(target, [tree], undefined, { bufferAge: 1 }),
    );
  };
  const cache = tree.masks.cache;
  const filled = () => assets.every((asset) => cache.atlas(asset, 16, 16, 1));
  for (let i = 0; i < 100 && !filled(); i++) {
    frame();
    await Bun.sleep(2);
  }
  expect(filled()).toBe(true);
  const page = requireFixture(
    cache.atlas(requireFixture(assets[1], "Expected fixture value"), 16, 16, 1),
    "Expected fixture value",
  );
  expect(cache.atlas(requireFixture(assets[0], "Expected fixture value"), 16, 16, 1)).toBe(page);
  // Recorded and indexed (the index is taken in the task after a record).
  for (let i = 0; i < 3; i++) {
    frame();
    await Bun.sleep(0);
  }
  expect(page.dirty).toBe(true);
  const variant = cache.atlasVariant(
    requireFixture(assets[0], "Expected fixture value"),
    16,
    16,
    1,
  );
  const before = cache.atlasVersion(variant);
  let armed = true;
  const draw = tree.masks.draw.bind(tree.masks);
  tree.masks.draw = (id, canvas, rect, color) => {
    draw(id, canvas, rect, color);
    if (armed && id === requireFixture(first, "Expected fixture value").id) {
      armed = false;
      expect(
        taken(page).sprite(requireFixture(assets[1], "Expected fixture value")),
      ).not.toBeNull();
    }
  };
  // Whole records (no cull) the painter makes.
  let records = 0;
  const paint = tree.painter.paint.bind(tree.painter);
  tree.painter.paint = (...args) => {
    if (!args[5]) records++;
    paint(...args);
  };
  // A whole record: the first icon from its mask, a snapshot, the second
  // icon from the sprite.
  tree.invalidate();
  frame();
  expect(armed).toBe(false);
  expect(records).toBe(1);
  expect(cache.atlasVersion(variant)).toBeGreaterThan(before);
  // Indexed in the next task, so a label change could repaint alone. The
  // page's quiet timer must not fire here: its notice would invalidate the
  // window on its own and the version check would go unproven.
  let notices = 0;
  const atlasReady = tree.masks.atlasReady.bind(tree.masks);
  tree.masks.atlasReady = (variants) => {
    notices++;
    atlasReady(variants);
  };
  await Bun.sleep(0);
  // The label alone changes, but the first icon's sprite is newer than its
  // draw: the raster is recorded whole again, not repainted around it.
  label.text("Accessories!");
  frame();
  expect(notices).toBe(0);
  expect(records).toBe(2);
});

test("an atlas snapshot during a partial window repaint re-records the whole window", async () => {
  const assets = [
    "img/icons/pixelarticons/window-partial-record-a.svg",
    "img/icons/pixelarticons/window-partial-record-b.svg",
  ];
  const svg = new TextEncoder().encode(
    '<svg viewBox="0 0 24 24"><path d="M2 2h4v2h2v2h2v2h2v2h-2v2h-2v2H8v2H6v2H2z"/><path d="M14 4h8v4h-8z"/></svg>',
  );
  const [first, second] = assets.map((asset) => new Box().w(16).h(16).flexNone().mask(asset));
  const label = new Text("Accessories");
  const content = new Box()
    .flow("row")
    .gap(8)
    .p(4)
    .items("center")
    .background(Color.rgb(230, 230, 236))
    .children([
      requireFixture(first, "Expected fixture value"),
      requireFixture(second, "Expected fixture value"),
      label,
    ]);
  const root = new Window({ frame: { name: "Atlas", width: 240, height: 90 } }).child(content);
  const target = targetFor(640, 320, { assets: { read: () => promiseFrom(() => svg) } });
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, { ...target, left: 30, top: 20 });
  disposers.push(() => {
    mounted.dispose();
  });
  const tree = renderer.tree(windowSystem(root).frameId());
  tree.visible = true;
  root.reveal(false);
  const frame = () => {
    mounted.flush();
    tree.flush();
    return cache.withoutAtlasChanges(() =>
      renderer.drawSurface(target, [tree], undefined, { bufferAge: 1 }),
    );
  };
  const cache = tree.masks.cache;
  const filled = () => assets.every((asset) => cache.atlas(asset, 16, 16, 1));
  for (let i = 0; i < 100 && !filled(); i++) {
    frame();
    await Bun.sleep(2);
  }
  expect(filled()).toBe(true);
  const page = requireFixture(
    cache.atlas(requireFixture(assets[1], "Expected fixture value"), 16, 16, 1),
    "Expected fixture value",
  );
  expect(cache.atlas(requireFixture(assets[0], "Expected fixture value"), 16, 16, 1)).toBe(page);
  // Recorded and indexed (the index is taken in the task after a record).
  for (let i = 0; i < 3; i++) {
    frame();
    await Bun.sleep(0);
  }
  expect(page.dirty).toBe(true);
  const variant = cache.atlasVariant(
    requireFixture(assets[0], "Expected fixture value"),
    16,
    16,
    1,
  );
  const before = cache.atlasVersion(variant);
  let armed = true;
  const draw = tree.masks.draw.bind(tree.masks);
  tree.masks.draw = (id, canvas, rect, color) => {
    draw(id, canvas, rect, color);
    if (armed && id === requireFixture(first, "Expected fixture value").id) {
      armed = false;
      expect(
        taken(page).sprite(requireFixture(assets[1], "Expected fixture value")),
      ).not.toBeNull();
    }
  };
  // Whole records (no cull) the painter makes.
  let records = 0;
  let partials = 0;
  const paint = tree.painter.paint.bind(tree.painter);
  tree.painter.paint = (...args) => {
    if (!args[5]) records++;
    else partials++;
    paint(...args);
  };
  // Repaint only the first icon. A snapshot inside that repaint also changes
  // the second icon outside its damage; the same frame must repair it whole.
  requireFixture(first, "Expected fixture value").opacity(0.8);
  const result = frame();
  expect(armed).toBe(false);
  expect(partials).toBeGreaterThan(0);
  expect(records).toBe(1);
  expect(cache.atlasVersion(variant)).toBeGreaterThan(before);
  expect(
    contains(
      unionOf(rectsOf(result.damage)),
      tree.rect(requireFixture(second, "Expected fixture value").id),
    ),
  ).toBe(true);
  const ours = pixels(target.surface);
  tree.invalidate();
  frame();
  expect(maxDelta(ours, pixels(target.surface))).toBe(0);
});

// Icons that arrive are drawn from their masks until the atlas has them. A
// frame that took its time used to take the atlas between two of a bar's
// icons: the ones before stayed as they were, and a whole picture of the same
// moment had them all from the atlas.
test("every icon of a frame is drawn from the atlas the frame began with", async () => {
  const assets = ["a", "b"].map((name) => `img/icons/pixelarticons/one-atlas-${name}.svg`);
  const svg = new TextEncoder().encode(
    '<svg viewBox="0 0 24 24"><path d="M2 2h4v2h2v2h2v2h2v2h-2v2h-2v2H8v2H6v2H2z"/><path d="M14 4h8v4h-8z"/></svg>',
  );
  const target = targetFor(300, 80, {
    assets: { read: () => promiseFrom(() => svg) },
    reducedMotion: false,
    clock: { now: () => performance.now() },
  });
  const renderer = new SkiaWidgetRenderer();
  const button = new Text("Accessories").w(80);
  const root = new Box()
    .flow("row")
    .w(300)
    .h(32)
    .background(Color.rgb(230, 230, 236))
    .children([...assets.map((asset) => new Box().w(16).h(16).flexNone().mask(asset)), button]);
  const mounted = root.mount(renderer, { ...target, left: 0, top: 20 });
  disposers.push(() => {
    mounted.dispose();
  });
  const tree = renderer.tree(root.id);
  tree.visible = true;
  const frame = (age?: number) => {
    mounted.flush();
    tree.flush();
    return renderer.drawSurface(target, [tree], undefined, age ? { bufferAge: age } : {});
  };
  const pages = () => assets.map((asset) => tree.masks.cache.atlas(asset, 16, 16, 1));
  for (let i = 0; i < 100 && !pages().every(Boolean); i++) {
    frame();
    await Bun.sleep(2);
  }
  const page = requireFixture(pages()[0], "the icons' atlas");
  expect(page).toBe(requireFixture(pages()[1], "the icons' atlas"));
  frame();
  // As the taskbar's while one of its buttons slides in: drawn anew each time.
  button.motion(["width"], 5000, "linear").w(140);
  frame();
  expect(tree.blitPlanKind()).toBe("direct");
  expect(page.dirty).toBe(true);
  // The frame takes its time: the atlas is due before the second icon is drawn.
  const draw = tree.masks.draw.bind(tree.masks);
  tree.masks.draw = (id, canvas, rect, color) => {
    draw(id, canvas, rect, color);
    const due = performance.now() + 220;
    while (performance.now() < due);
    tree.masks.draw = draw;
  };
  setOutputDamageDebug({ verify: true });
  try {
    button.text("Accessories!");
    frame(1);
    expect(outputDamageTotals()).toEqual({ verified: 1, mismatches: 0 });
  } finally {
    resetOutputDamageDebug();
  }
});
