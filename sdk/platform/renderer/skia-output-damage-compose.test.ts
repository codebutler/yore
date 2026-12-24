import { required as requireFixture } from "../../std/testing/required.ts";
// Output damage, Task 6: `drawSurface` composites only inside the frame's
// output damage when the caller says the surface still holds the previous
// frame (`bufferAge: 1`). Every test draws at age 1, then composes the same
// state again in full (no `frame`) on the same surface and requires the two
// to be pixel-identical: a clipped frame may never present pixels a full
// recomposite would not.
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Button } from "../../gui/internal/widgets/button.ts";
import { Canvas } from "../../gui/internal/widgets/canvas.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import type { Widget } from "../../gui/internal/widgets/widget.ts";
import { Window, windowSystem } from "../../gui/internal/widgets/window.ts";
import { windowFrameNode } from "../../gui/internal/window-frame/frame-node.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import { commitCanvasWorkerFrame, onCanvasWorkerFrameDue } from "../../gui/canvas-surface.ts";
import { transferCanvasToWorker } from "../../gui/canvas-surface.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer, type SkiaTree, type SkiaWorkerSurfaces } from "./skia-renderer.ts";
import { SkiaWindowEffects } from "./skia-window-effects.ts";
import { holdWindowPresentation, ownFrameEndPatchDrain } from "../window-work.ts";
import { themePalette } from "../theme-palette.ts";
import { WINDOW_PICTURE_GUTTER, type OutputDamage } from "./output-damage.ts";
import {
  bindOpaqueRegionsSwitch,
  outputDamageTotals,
  pictureDelta,
  resetOutputDamageDebug,
  setOutputDamageDebug,
} from "./output-damage-debug.ts";
import {
  BLIT_OCCLUDED,
  BLIT_SKIPPED,
  setPaintTraceEnabled,
  type PaintTraceFrame,
} from "./skia-paint-trace.ts";
import type { SkiaImage } from "./skia-api.ts";
import type { EffectMeshResource, SkiaEffectMeshBackend } from "./skia-effect-mesh.ts";
import type { Rect } from "./types.ts";
import type { CanvasChange } from "../drawing/picture-change.ts";
import { canvasModes } from "../../gui/internal/widgets/canvas.ts";
import type { PaintSpec } from "../drawing/surfaces.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

const disposers: Array<() => void> = [];
afterEach(() => {
  resetOutputDamageDebug();
  for (const dispose of disposers.splice(0).reverse()) dispose();
});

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

function pixelAt(surface: CpuSurface, x: number, y: number): number[] {
  const all = pixels(surface);
  const i = (y * surface.width() + x) * 4;
  return Array.from(all.slice(i, i + 4));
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

function area(rects: readonly Rect[]): number {
  return rects.reduce((sum, r) => sum + (r.right - r.left) * (r.bottom - r.top), 0);
}

function covers(rects: readonly Rect[], inner: Rect): boolean {
  // Every corner-ish sample of `inner` lies in some rect.
  const xs = [inner.left, (inner.left + inner.right) / 2, inner.right - 1];
  const ys = [inner.top, (inner.top + inner.bottom) / 2, inner.bottom - 1];
  return xs.every((x) =>
    ys.every((y) => rects.some((r) => x >= r.left && x < r.right && y >= r.top && y < r.bottom)),
  );
}

interface Clock {
  t: number;
  now(): number;
  frame?(callback: (time: number) => void): () => void;
}

/** A desktop: one surface, one renderer, roots composed in `trees` order. */
function desk(
  cssWidth: number,
  cssHeight: number,
  scale = 1,
  options: {
    surfaceWidth?: number;
    surfaceHeight?: number;
    clock?: Clock;
    workerSurfaces?: SkiaWorkerSurfaces;
  } = {},
) {
  const surface = requireFixture(
    kit.MakeSurface(
      options.surfaceWidth ?? Math.round(cssWidth * scale),
      options.surfaceHeight ?? Math.round(cssHeight * scale),
    ),
    "skia-output-damage-compose.test.ts:108: expected kit.MakeSurface( options.surfaceWidth ?? Math.round(cssWidth * scale), options.surfaceHeight ?? Math.round(cssHeight * scale), )",
  );
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  let invalidations = 0;
  const target = {
    kit,
    surface,
    text,
    scale,
    palette: themePalette("light"),
    reducedMotion: false,
    invalidate: () => void invalidations++,
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.workerSurfaces ? { workerSurfaces: options.workerSurfaces } : {}),
    environment: {
      typography: { family: "ui" as const, size: 14 },
      metrics: {
        viewportWidth: cssWidth,
        viewportHeight: cssHeight,
        containingWidth: cssWidth,
        containingHeight: cssHeight,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  };
  const renderer = new SkiaWidgetRenderer();
  const trees: SkiaTree[] = [];
  const mounts: Array<{ dispose(): void }> = [];
  disposers.push(() => {
    for (const mount of mounts.splice(0).reverse()) mount.dispose();
    text.dispose();
    surface.dispose();
  });
  let effects: SkiaWindowEffects | undefined;
  const d = {
    surface,
    target,
    renderer,
    trees,
    invalidations: () => invalidations,
    useEffects(e: SkiaWindowEffects) {
      effects = e;
    },
    window(
      left: number,
      top: number,
      name = "Window",
      body?: Box,
      size: { width: number; height: number } = { width: 200, height: 160 },
    ) {
      const buttons = [new Button("One").w(100).h(30), new Button("Two").w(100).h(30)];
      const swatch = new Box()
        .w(60)
        .h(24)
        .background(Color.rgb(30, 120, 200));
      const content =
        body ??
        new Box()
          .flow("column")
          .gap(8)
          .p(8)
          .items("start")
          .background(Color.rgb(255, 255, 255))
          .children([...buttons, swatch]);
      const root = new Window({ frame: { name, ...size } }).child(content);
      const mounted = root.mount(renderer, { ...target, left, top });
      mounts.push(mounted);
      const tree = renderer.tree(windowSystem(root).frameId());
      tree.visible = true;
      root.reveal(false);
      trees.push(tree);
      const close = () => {
        trees.splice(trees.indexOf(tree), 1);
        mounts.splice(mounts.indexOf(mounted), 1);
        mounted.dispose();
      };
      return { root, buttons, swatch, mounted, tree, close };
    },
    box(box: Box, left: number, top: number) {
      const mounted = box.mount(renderer, { ...target, left, top });
      mounts.push(mounted);
      const tree = renderer.tree(box.id);
      tree.visible = true;
      trees.push(tree);
      const close = () => {
        trees.splice(trees.indexOf(tree), 1);
        mounts.splice(mounts.indexOf(mounted), 1);
        mounted.dispose();
      };
      return { box, mounted, tree, close };
    },
    flush() {
      for (const tree of trees) tree.flush();
    },
    /** A frame at age 1 (the surface holds the last one). */
    age1() {
      d.flush();
      return renderer.drawSurface(target, trees, effects, { bufferAge: 1 });
    },
    /** A frame without a buffer age: a full compose. */
    full() {
      d.flush();
      return renderer.drawSurface(target, trees, effects);
    },
    /** Draw until every window's raster is recorded and indexed. */
    async settle() {
      for (let i = 0; i < 3; i++) {
        d.full();
        await Bun.sleep(0);
      }
    },
    /** An age-1 frame, then a full compose of the same state: identical. */
    check() {
      const result = d.age1();
      expect(result.drawn).toBe(true);
      const ours = pixels(surface);
      d.full();
      const theirs = pixels(surface);
      expect(maxDelta(ours, theirs)).toBe(0);
      return result;
    },
  };
  return d;
}

function deviceBounds(tree: SkiaTree, scale: number): Rect {
  const rect = tree.rect(tree.scene.rootId);
  const g = WINDOW_PICTURE_GUTTER;
  const left = Math.floor((rect.left - g) * scale) - 1;
  const top = Math.floor((rect.top - g) * scale) - 1;
  const right = Math.ceil((rect.right + g) * scale) + 1;
  const bottom = Math.ceil((rect.bottom + g) * scale) + 1;
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function inside(outer: Rect, inner: Rect): boolean {
  return (
    inner.left >= outer.left &&
    inner.top >= outer.top &&
    inner.right <= outer.right &&
    inner.bottom <= outer.bottom
  );
}

/** Hover the pointer over a window's first, then second, button. */
async function hoverBetween(d: ReturnType<typeof desk>, tree: SkiaTree): Promise<void> {
  const box = tree.rect(tree.scene.rootId);
  d.renderer.pointer(tree, { type: "move", x: box.left + 50, y: box.top + 50 });
  await d.settle();
  d.renderer.pointer(tree, { type: "move", x: box.left + 50, y: box.top + 90 });
}

function frameState(active: boolean, collapsed = false) {
  return {
    visible: true,
    minimized: false,
    active,
    closed: false,
    collapsed,
    maximized: false,
    attention: false,
    notResponding: false,
    offDesktop: false,
    taskButtonHidden: false,
    pinned: false,
    unsaved: false,
  };
}

function project(
  renderer: SkiaWidgetRenderer,
  tree: SkiaTree,
  state: ReturnType<typeof frameState>,
): void {
  const projection = renderer.prepareWindowFrameProjection(tree, {
    id: tree.scene.rootId,
    revision: tree.frameProjectionIssuedRevision + 1,
    expectedAcceptedRevision: tree.frameProjectionAcceptedRevision,
    state,
  });
  projection.commit();
  projection.publish();
}

// The frame-end drain is gated by a frame budget: freeze the clock so a busy
// test host still drains.
function withinFrameBudget<T>(run: () => T): T {
  // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
  // oxlint-disable-next-line typescript/unbound-method
  const now = performance.now;
  const instant = now.call(performance);
  performance.now = () => instant;
  try {
    return run();
  } finally {
    performance.now = now;
  }
}

for (const scale of [1, 1.5])
  test(`hover inside one window (scale ${String(scale)})`, async () => {
    const d = desk(640, 420, scale);
    const a = d.window(30, 20, "A");
    d.window(360, 40, "B");
    await d.settle();
    await hoverBetween(d, a.tree);
    const result = d.check();
    const rects = rectsOf(result.damage);
    expect(rects.length).toBeGreaterThan(0);
    const bounds = deviceBounds(a.tree, scale);
    for (const rect of rects) expect(inside(bounds, rect)).toBe(true);
    expect(area(rects)).toBeLessThan(bounds.width * bounds.height);
  });

test("translucent inactive window over a changing window beneath it", async () => {
  const d = desk(640, 420);
  const lower = d.window(30, 20, "Lower");
  const upper = d.window(110, 60, "Upper");
  await d.settle();
  project(d.renderer, upper.tree, frameState(false));
  d.check();
  expect(upper.tree.presentation([0, 0]).opacity).toBeCloseTo(0.92, 5);
  // The swatch sits under the inactive window's overlap.
  lower.swatch.background(Color.rgb(220, 30, 30));
  lower.mounted.flush();
  const result = d.check();
  expect(result.damage.kind).toBe("rects");
});

test("window moved 37px then closed leaves no shadow trail", async () => {
  const d = desk(640, 420);
  d.window(300, 200, "Below");
  const moving = d.window(40, 30, "Moving");
  await d.settle();
  moving.root.setGeometry({ left: moving.tree.left + 37, top: moving.tree.top });
  const moved = d.check();
  expect(moved.damage.kind).toBe("rects");
  moving.close();
  const closed = d.check();
  expect(closed.damage.kind).toBe("rects");
});

test("scale 1.5 hover leaves no seam", async () => {
  // Odd desktop offsets land damage edges on fractional device pixels.
  const d = desk(640, 420, 1.5);
  const a = d.window(33, 21, "A");
  await d.settle();
  await hoverBetween(d, a.tree);
  d.check();
  d.renderer.pointer(a.tree, { type: "move", x: a.tree.rect(a.tree.scene.rootId).left + 51, y: 0 });
  d.check();
});

test("popover opened and closed while hover changes elsewhere", async () => {
  const d = desk(640, 420);
  const a = d.window(30, 20, "A");
  d.window(360, 40, "B");
  await d.settle();
  const box = a.tree.rect(a.tree.scene.rootId);
  d.renderer.pointer(a.tree, { type: "move", x: box.left + 50, y: box.top + 50 });
  await d.settle();
  const popover = d.box(
    new Box()
      .w(120)
      .h(80)
      .background(Color.rgb(250, 240, 200)),
    400,
    260,
  );
  d.renderer.pointer(a.tree, { type: "move", x: box.left + 50, y: box.top + 90 });
  const opened = d.check();
  expect(opened.damage.kind).toBe("rects");
  d.renderer.pointer(a.tree, { type: "move", x: box.left + 50, y: box.top + 50 });
  popover.close();
  const closed = d.check();
  expect(closed.damage.kind).toBe("rects");
});

test("vignette above every window stays correct", async () => {
  const d = desk(640, 420);
  const a = d.window(30, 20, "A");
  d.box(
    new Box()
      .w(640)
      .h(420)
      .background(Color.rgb(0, 0, 0))
      .opacity(0.25),
    0,
    0,
  );
  await d.settle();
  await hoverBetween(d, a.tree);
  const result = d.check();
  expect(result.damage.kind).toBe("rects");
});

test("drained worker patch that moves its window repaints R1 ∪ R2", async () => {
  const d = desk(640, 420);
  const other = d.window(360, 40, "Other");
  const moving = d.window(40, 30, "Drained");
  await d.settle();
  const oldBounds = deviceBounds(moving.tree, 1);
  // R1: a hover in the other window.
  const box = other.tree.rect(other.tree.scene.rootId);
  d.renderer.pointer(other.tree, { type: "move", x: box.left + 50, y: box.top + 50 });
  const frameId = moving.tree.scene.rootId;
  const release = holdWindowPresentation(frameId, performance.now() + 1000);
  let calls = 0;
  const stop = ownFrameEndPatchDrain(frameId, () => {
    if (++calls === 1) return false; // the worker publishes during the composition
    moving.root.setGeometry({ left: moving.tree.left + 37, top: moving.tree.top });
    moving.root.flush();
    release();
    return true;
  });
  try {
    const result = withinFrameBudget(() => d.age1());
    expect(calls).toBe(2);
    expect(result.drawn).toBe(true);
    const ours = pixels(d.surface);
    const rects = rectsOf(result.damage);
    const newBounds = deviceBounds(moving.tree, 1);
    expect(covers(rects, oldBounds)).toBe(true);
    expect(covers(rects, newBounds)).toBe(true);
    d.full();
    expect(maxDelta(ours, pixels(d.surface))).toBe(0);
  } finally {
    stop();
    release();
  }
});

test("surface larger than geometry: full frame clears the slack strip", async () => {
  // The surface is 40 device px wider and taller than the desktop.
  const d = desk(300, 200, 1, { surfaceWidth: 340, surfaceHeight: 240 });
  const a = d.window(20, 10, "A");
  const canvas = d.surface.getCanvas();
  canvas.clear(kit.Color(255, 0, 255, 1));
  d.surface.flush();
  // No previous frame on this surface: age 1 is not trusted, the frame is full.
  d.flush();
  const first = d.renderer.drawSurface(d.target, d.trees, undefined, { bufferAge: 1 });
  expect(first.damage.kind).toBe("full");
  const background = [...d.target.palette.background.rgb, 255];
  expect(pixelAt(d.surface, 330, 230)).toEqual(background);
  expect(pixelAt(d.surface, 320, 5)).toEqual(background);
  await d.settle();
  await hoverBetween(d, a.tree);
  d.check();
  expect(pixelAt(d.surface, 330, 230)).toEqual(background);
});

test("empty damage presents nothing and still delivers worker frames", async () => {
  const frames: SkiaImage[] = [];
  const host: SkiaWorkerSurfaces = {
    open(width, height) {
      return {
        transfer: { type: "canvas-worker-transfer", width, height, displayPaced: true },
        take: () => frames.shift() ?? null,
        close: () => {},
      };
    },
  };
  const d = desk(640, 420, 1, { workerSurfaces: host });
  d.window(30, 20, "A");
  // A window entirely off the surface: what it changes damages no device px.
  const canvas = new Canvas().w(40).h(30);
  const due: number[] = [];
  onCanvasWorkerFrameDue(canvas, () => due.push(due.length));
  const off = d.window(-600, 20, "Off", new Box().w(120).h(80).child(canvas));
  await d.settle();
  transferCanvasToWorker(canvas, 40, 30, { context: "webgl" });
  off.mounted.flush();
  await d.settle();
  const flushes: unknown[][] = [];
  const flush = d.surface.flush.bind(d.surface);
  d.surface.flush = (...args: unknown[]) => {
    flushes.push(args);
    flush(...(args as []));
  };
  try {
    const before = pixels(d.surface);
    // Nothing changed: nothing is drawn or flushed.
    const quiet = d.age1();
    expect(quiet.drawn).toBe(true);
    expect(rectsOf(quiet.damage)).toEqual([]);
    expect(flushes).toEqual([]);
    expect(maxDelta(before, pixels(d.surface))).toBe(0);
    // The off-surface worker commits: still no device damage, but its
    // canvas was presented, so the worker is paced.
    const pixel = new Uint8Array(40 * 30 * 4).fill(200);
    frames.push(
      requireFixture(
        kit.MakeImage(
          {
            width: 40,
            height: 30,
            alphaType: kit.AlphaType.Unpremul,
            colorType: kit.ColorType.RGBA_8888,
            colorSpace: kit.ColorSpace.SRGB,
          },
          pixel,
          160,
        ),
        "skia-output-damage-compose.test.ts:496: expected kit.MakeImage( { width: 40, height: 30, alphaType: kit.AlphaType.Unpremul, colorType: kit.ColorType.RGBA_8888, colorSpace: kit.ColorSpace.SRGB, }, pix",
      ),
    );
    commitCanvasWorkerFrame(canvas);
    const invalidations = d.invalidations();
    const worker = d.age1();
    expect(rectsOf(worker.damage)).toEqual([]);
    expect(flushes).toEqual([]);
    await Promise.resolve();
    expect(due.length).toBeGreaterThan(0);
    // Counted as presented: no request for yet another frame.
    expect(d.invalidations()).toBe(invalidations);
    expect(maxDelta(before, pixels(d.surface))).toBe(0);
  } finally {
    d.surface.flush = flush;
  }
});

/** A worker's frame: black, with a white square 20 wide at `x`, 30. */
function squareAt(x: number, width: number, height: number): SkiaImage {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    const at = i / 4;
    const [across, down] = [at % width, Math.floor(at / width)];
    data.fill(across >= x && across < x + 20 && down >= 30 && down < 50 ? 255 : 0, i, i + 3);
    data[i + 3] = 255;
  }
  const info = {
    width,
    height,
    alphaType: kit.AlphaType.Unpremul,
    colorType: kit.ColorType.RGBA_8888,
    colorSpace: kit.ColorSpace.SRGB,
  };
  return requireFixture(kit.MakeImage(info, data, width * 4), "a worker's frame");
}

for (const scale of [1, 1.5])
  test(`a square that moves in a worker's canvas costs the square (scale ${String(scale)})`, async () => {
    const [width, height] = [Math.round(400 * scale), Math.round(300 * scale)];
    let next: SkiaImage | null = null;
    let change: CanvasChange | null = null;
    const host: SkiaWorkerSurfaces = {
      open: () => ({
        transfer: { type: "canvas-worker-transfer", width, height, displayPaced: true },
        take() {
          const image = next;
          next = null;
          return image;
        },
        changed: () => change,
        close: () => {},
      }),
    };
    const d = desk(400, 300, scale, { workerSurfaces: host });
    d.window(30, 20, "Under");
    const canvas = new Canvas().backing(width, height).pixelated().w(400).h(300).opaque();
    const layer = new Box()
      .w(400)
      .h(300)
      .background(Color.rgb(0, 0, 0))
      .child(canvas);
    const saver = d.box(layer, 0, 0);
    let shown = 0;
    onCanvasWorkerFrameDue(canvas, () => void shown++);
    transferCanvasToWorker(canvas, width, height);
    const move = (x: number, told: CanvasChange | null) => {
      next = squareAt(x, width, height);
      change = told;
      commitCanvasWorkerFrame(canvas);
      saver.mounted.flush();
    };
    move(40, null);
    await d.settle();
    for (let x = 40; x < 40 + 37 * 4; x += 37) {
      const box = { left: x, top: 30, right: x + 37 + 20, bottom: 50 };
      const before = shown;
      move(x + 37, { width, height, boxes: [box] });
      const { damage } = d.check();
      expect(area(rectsOf(damage))).toBeLessThan((width * height) / 20);
      expect(covers(rectsOf(damage), { ...box, width: 57, height: 20 })).toBe(true);
      await Promise.resolve();
      expect(shown).toBeGreaterThan(before);
    }
    // One whose program does not say what changed is drawn whole.
    const whole = ({ damage }: ReturnType<typeof d.check>) =>
      damage.kind === "full" || area(damage.rects) > width * height * 0.9;
    move(10, null);
    expect(whole(d.check())).toBe(true);
    // Something else changed as well: all of it is looked at again.
    layer.background(Color.rgb(20, 0, 0));
    move(20, { width, height, boxes: [{ left: 10, top: 30, right: 40, bottom: 50 }] });
    expect(whole(d.check())).toBe(true);
  });

test("a caret that blinks beside a canvas that draws every frame is shown", async () => {
  const d = desk(400, 300);
  const canvas = new Canvas().backing(100, 40).w(100).h(40);
  const field = new Box()
    .w(100)
    .h(30)
    .background(Color.rgb(200, 200, 200));
  const body = new Box().flow("column").gap(20).items("start").children([canvas, field]);
  const { tree } = d.window(30, 20, "Form", body);
  const mode = canvasModes(canvas);
  mode.beginDrawing(100, 40);
  const draw = (frame: number) => {
    mode.drawingPicture({
      frame,
      size: { width: 100, height: 40, density: 1 },
      appearance: { colorScheme: "light", palette: themePalette("light") },
      picture: [{ op: "clear", args: [frame % 2 ? "#101020" : "#201010"] }],
    });
    mode.workerFrameCommitted();
  };
  draw(1);
  await d.settle();
  // It is painted live by now, and only its canvas is shown again.
  for (let frame = 2; frame < 8; frame++) {
    draw(frame);
    d.age1();
  }
  draw(8);
  expect(covers(rectsOf(d.age1().damage), tree.rect(field.id))).toBe(false);
  // What an editor does when its caret, selection or text changes.
  draw(9);
  tree.invalidateNode(field.id);
  expect(covers(rectsOf(d.check().damage), tree.rect(field.id))).toBe(true);
});

test("a picture drawn over in its changed part is what it is when drawn whole", async () => {
  const paint: PaintSpec = {
    color: "#ffffff",
    alpha: 0.5,
    mode: "fill",
    strokeWidth: 1,
    cap: "butt",
    join: "miter",
    miter: 4,
    antialias: true,
    blend: "sourceOver",
    shader: null,
    pathEffect: null,
    maskFilter: null,
    imageFilter: { kind: "shadow", dx: 2, dy: 3, sigma: 4, color: "#ff8800", only: false },
  };
  const picture = (frame: number, x: number) => ({
    frame,
    size: { width: 400, height: 300, density: 1 },
    appearance: { colorScheme: "light" as const, palette: themePalette("light") },
    picture: [
      { op: "clear" as const, args: ["#101020"] as [string] },
      {
        op: "drawCircle" as const,
        args: [150, 120, 60, paint] as [number, number, number, PaintSpec],
      },
      {
        op: "drawRect" as const,
        args: [x, 100.4, 40, 30, paint] as [number, number, number, number, PaintSpec],
      },
      {
        op: "drawCircle" as const,
        args: [200, 130, 25, paint] as [number, number, number, PaintSpec],
      },
    ],
  });
  const play = async (xs: readonly number[], first: number) => {
    const d = desk(400, 300);
    const canvas = new Canvas().backing(400, 300).w(400).h(300);
    const { mounted } = d.box(new Box().w(400).h(300).child(canvas), 0, 0);
    const mode = canvasModes(canvas);
    mode.beginDrawing(400, 300);
    let smallest = Infinity;
    for (const [i, x] of xs.entries()) {
      mode.drawingPicture(picture(first + i, x));
      mode.workerFrameCommitted();
      mounted.flush();
      if (i === 0) await d.settle();
      else smallest = Math.min(smallest, area(rectsOf(d.check().damage)));
    }
    return { shown: pixels(d.surface), smallest };
  };
  // The oracle shows that same picture twice: this one looks at the picture.
  setOutputDamageDebug({ verify: true });
  const moved = await play([90, 110.5, 131, 170.3], 1);
  expect(outputDamageTotals().verified).toBeGreaterThanOrEqual(3);
  expect(outputDamageTotals().mismatches).toBe(0);
  const whole = await play([170.3], 9);
  // What the oracle allows: a clip cuts the circles, and rounds the shadows.
  expect(pictureDelta(moved.shown, whole.shown, 400)).toBeLessThanOrEqual(2);
  expect(moved.smallest).toBeLessThan((400 * 300) / 4);
});

test("tint rects are repainted away on the next frame", async () => {
  const d = desk(640, 420);
  const a = d.window(30, 20, "A");
  await d.settle();
  setOutputDamageDebug({ tint: true });
  const box = a.tree.rect(a.tree.scene.rootId);
  d.renderer.pointer(a.tree, { type: "move", x: box.left + 50, y: box.top + 50 });
  await d.settle();
  // A full frame tints the surface's edges; a quiet frame repaints them.
  expect(rectsOf(d.age1().damage).length).toBe(4);
  expect(rectsOf(d.age1().damage)).toEqual([]);
  d.renderer.pointer(a.tree, { type: "move", x: box.left + 50, y: box.top + 90 });
  const tinted = d.age1();
  const rects = rectsOf(tinted.damage);
  const withTint = pixels(d.surface);
  // Nothing changes: the frame repaints last frame's tint and adds none.
  const next = d.age1();
  for (const rect of rects) expect(covers(rectsOf(next.damage), rect)).toBe(true);
  const after = pixels(d.surface);
  setOutputDamageDebug({ tint: false });
  d.full();
  const clean = pixels(d.surface);
  expect(maxDelta(after, clean)).toBe(0);
  expect(maxDelta(withTint, clean)).toBeGreaterThan(0);
});

test("frame without a bufferAge is identical to today", async () => {
  const d = desk(640, 420);
  d.window(30, 20, "A");
  await d.settle();
  const canvas = d.surface.getCanvas();
  const paint = new kit.Paint();
  paint.setColor(kit.Color(255, 0, 255, 1));
  canvas.drawRect(kit.LTRBRect(500, 300, 520, 320), paint);
  paint.delete();
  const flushes: unknown[][] = [];
  const flush = d.surface.flush.bind(d.surface);
  d.surface.flush = (...args: unknown[]) => {
    flushes.push(args);
    flush(...(args as []));
  };
  try {
    const result = d.full();
    expect(result.drawn).toBe(true);
    expect(result.damage.kind).toBe("full");
    // One flush, without a dirty rect, as before.
    expect(flushes).toEqual([[]]);
    expect(pixelAt(d.surface, 510, 310)).toEqual([...d.target.palette.background.rgb, 255]);
    const ours = pixels(d.surface);
    d.renderer.drawSurface(d.target, d.trees, undefined, { bufferAge: 0 });
    expect(maxDelta(ours, pixels(d.surface))).toBe(0);
  } finally {
    d.surface.flush = flush;
  }
});

test("a frame unpresented after compose is full damage, and so is the next", async () => {
  const d = desk(640, 420);
  const a = d.window(30, 20, "A");
  const doomed = d.window(360, 40, "Doomed");
  await d.settle();
  const frameId = a.tree.scene.rootId;
  const release = holdWindowPresentation(frameId, performance.now() + 1000);
  let calls = 0;
  const stop = ownFrameEndPatchDrain(frameId, () => {
    if (++calls === 1) return false;
    // A drain callback retires another root of the composition.
    doomed.mounted.dispose();
    release();
    return true;
  });
  try {
    const result = withinFrameBudget(() => d.age1());
    expect(result.drawn).toBe(false);
    expect(result.damage.kind).toBe("full");
  } finally {
    stop();
    release();
  }
  d.trees.splice(d.trees.indexOf(doomed.tree), 1);
  const next = d.age1();
  expect(next.damage.kind).toBe("full");
});

test("a window rolling up repaints every frame of the roll", async () => {
  const callbacks: Array<(time: number) => void> = [];
  const clock: Clock = {
    t: 0,
    now() {
      return this.t;
    },
    frame(callback) {
      callbacks.push(callback);
      return () => {
        const i = callbacks.indexOf(callback);
        if (i >= 0) callbacks.splice(i, 1);
      };
    },
  };
  const d = desk(640, 420, 1, { clock });
  d.window(300, 220, "Below");
  const a = d.window(30, 20, "A");
  await d.settle();
  project(d.renderer, a.tree, frameState(true, true));
  for (let step = 0; step < 6; step++) {
    clock.t += 40;
    for (const callback of callbacks.splice(0)) callback(clock.t);
    d.check();
  }
});

/** A taskbar-like display-list root with one spinning node: the Mail dot's
 *  shape. It keeps its picture and repaints only the spinner's extent. */
function spinnerBar() {
  const spinner = new Box()
    .w(16)
    .h(6)
    .background(Color.rgb(200, 30, 30));
  widgetKernel(spinner).paint({ animation: { kind: "spin", durationMs: 1000 } });
  return new Box()
    .flow("row")
    .w(300)
    .h(28)
    .gap(6)
    .p(10)
    .items("center")
    .background(Color.rgb(250, 250, 245))
    .child(spinner);
}

test("a reused display list repaints its animating extent inside the compose clip", async () => {
  const clock: Clock = {
    t: 0,
    now() {
      return this.t;
    },
  };
  const d = desk(640, 420, 1, { clock });
  const a = d.window(30, 20, "A");
  d.box(spinnerBar(), 200, 380);
  await d.settle();
  for (let step = 0; step < 3; step++) {
    clock.t += 125;
    const result = d.check();
    expect(result.damage.kind).toBe("rects");
  }
  // The spinner and a hover elsewhere in one frame.
  await hoverBetween(d, a.tree);
  clock.t += 125;
  d.check();
});

test("the verify oracle pins the painter clock and passes an animating frame", async () => {
  const clock: Clock = {
    t: 1000,
    now() {
      // Time moves inside a frame too, far enough to turn the spinner.
      return (this.t += 37);
    },
  };
  const d = desk(640, 420, 1, { clock });
  d.window(30, 20, "A");
  d.box(spinnerBar(), 200, 380);
  await d.settle();
  setOutputDamageDebug({ verify: true });
  const logs: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void logs.push(String(args[0]));
  try {
    for (let step = 0; step < 3; step++) {
      const result = d.age1();
      expect(result.damage.kind).toBe("rects");
    }
    expect(logs.filter((line) => line.startsWith("[skia-output-damage] mismatch"))).toEqual([]);
  } finally {
    console.warn = warn;
  }
});

test("a root moved after its prepare is drawn where it went", async () => {
  const d = desk(640, 420);
  const a = d.window(30, 20, "A");
  const b = d.window(400, 240, "B");
  await d.settle();
  const box = a.tree.rect(a.tree.scene.rootId);
  d.renderer.pointer(a.tree, { type: "move", x: box.left + 50, y: box.top + 50 });
  await d.settle();
  d.renderer.pointer(a.tree, { type: "move", x: box.left + 50, y: box.top + 90 });
  const prepare = b.tree.prepare.bind(b.tree);
  let moved = false;
  b.tree.prepare = (scale, canvas) => {
    const damage = prepare(scale, canvas);
    // Something moves B between the composition's prepare and B's blit,
    // onto the hover's damage in A.
    if (!moved) {
      moved = true;
      b.root.setGeometry({ left: 40, top: 80 });
      b.tree.flush();
    }
    return damage;
  };
  try {
    d.check();
    expect(moved).toBe(true);
  } finally {
    b.tree.prepare = prepare;
  }
});

test("the verify oracle catches pixels outside the damage and presents a full frame", async () => {
  const d = desk(640, 420);
  d.window(30, 20, "A");
  await d.settle();
  setOutputDamageDebug({ verify: true });
  // Something wrote the surface behind the compositor's back.
  const canvas = d.surface.getCanvas();
  const paint = new kit.Paint();
  paint.setColor(kit.Color(255, 0, 255, 1));
  canvas.drawRect(kit.LTRBRect(500, 300, 520, 320), paint);
  paint.delete();
  const logs: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void logs.push(String(args[0]));
  try {
    const result = d.age1();
    expect(result.damage.kind).toBe("full");
    expect(logs.some((line) => line.startsWith("[skia-output-damage] mismatch"))).toBe(true);
    expect(pixelAt(d.surface, 510, 310)).toEqual([...d.target.palette.background.rgb, 255]);
  } finally {
    console.warn = warn;
  }
});

test("the oracle's per-root diagnosis names no root for corruption and leaves the full frame", async () => {
  const d = desk(640, 420);
  d.window(30, 20, "A");
  await d.settle();
  setOutputDamageDebug({ verify: true, detail: true });
  const canvas = d.surface.getCanvas();
  const paint = new kit.Paint();
  paint.setColor(kit.Color(255, 0, 255, 1));
  canvas.drawRect(kit.LTRBRect(500, 300, 520, 320), paint);
  paint.delete();
  const logs: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void logs.push(String(args[0]));
  try {
    const result = d.age1();
    expect(result.damage.kind).toBe("full");
    // Every root composes alike in full and under the clip: the difference
    // was not a root's, and the diagnosis says so.
    expect(logs).toContain("[skia-output-damage] no root differs alone");
    expect(logs).not.toContain("[skia-output-damage] first differing root");
    expect(pixelAt(d.surface, 510, 310)).toEqual([...d.target.palette.background.rgb, 255]);
  } finally {
    console.warn = warn;
    setOutputDamageDebug({ verify: false, detail: false });
  }
});

test("a nested drawSurface makes the outer frame full", async () => {
  const d = desk(640, 420);
  const a = d.window(30, 20, "A");
  await d.settle();
  const other = desk(100, 80);
  const box = other.box(new Box().w(40).h(40), 0, 0);
  const prepare = a.tree.prepare.bind(a.tree);
  let nested = false;
  a.tree.prepare = (scale, canvas) => {
    if (!nested) {
      nested = true;
      other.renderer.drawSurface(other.target, [box.tree]);
    }
    return prepare(scale, canvas);
  };
  try {
    const result = d.age1();
    expect(nested).toBe(true);
    expect(result.damage.kind).toBe("full");
  } finally {
    a.tree.prepare = prepare;
  }
});

test("running window effects compose a full frame", async () => {
  const d = desk(640, 420);
  const a = d.window(30, 20, "A");
  await d.settle();
  let now = 0;
  const effects = new SkiaWindowEffects(
    kit,
    { program: () => ({ delete() {} }), buffer: () => ({ delete() {} }), draw() {} },
    () => d.trees,
    () => {},
    () => now,
    () => false,
  );
  disposers.push(() => {
    effects.dispose();
  });
  d.useEffects(effects);
  d.full();
  expect(rectsOf(d.age1().damage)).toEqual([]);
  void effects.morphResize(a.tree.scene.rootId, () => a.root.setGeometry({ width: 280 }));
  // Running: the morph's frames are full (it starts inside `paint`).
  expect(d.age1().damage.kind).toBe("full");
  now += 1000;
  // The exact sequence from the frame the run ends: full, full, full, quiet.
  // 1. The run ends inside this frame's paint (its last frame plans full).
  expect(d.age1().damage.kind).toBe("full");
  // 2. The effects' settle frame. The window lays out at its own geometry
  //    again after the morph (`#finish` flushes it): its third input change
  //    in a row, so it re-prepares direct, and a direct window presents with
  //    null bounds.
  expect(d.age1().damage.kind).toBe("full");
  expect(a.tree.blitPlanKind()).toBe("direct");
  expect(a.tree.presentation([0, 0]).bounds).toBeNull();
  // 3. Full again: the last frame presented the window with null bounds,
  //    and null bounds diffed against a rect are the whole output. The
  //    window records again and has bounds.
  expect(d.age1().damage.kind).toBe("full");
  expect(a.tree.presentation([0, 0]).bounds).not.toBeNull();
  // 4. Quiet.
  expect(damageIsQuiet(d.age1().damage)).toBe(true);
});

function damageIsQuiet(damage: OutputDamage): boolean {
  return damage.kind === "rects" && damage.rects.length === 0;
}

test("an effect ending in the same frame as late damage leaves no stale mesh", async () => {
  const d = desk(640, 420);
  const a = d.window(30, 20, "A");
  const b = d.window(380, 220, "B");
  await d.settle();
  let now = 0;
  const effects = new SkiaWindowEffects(
    kit,
    { program: () => ({ delete() {} }), buffer: () => ({ delete() {} }), draw() {} },
    () => d.trees,
    () => {},
    () => now,
    () => false,
  );
  disposers.push(() => {
    effects.dispose();
  });
  d.useEffects(effects);
  d.full();
  expect(damageIsQuiet(d.age1().damage)).toBe(true);
  void effects.reveal([a.tree.scene.rootId], "fade");
  expect(d.age1().damage.kind).toBe("full");
  now += 10_000;
  // In the frame the run ends, something moves B after its prepare: its
  // blit prepares again and reports late damage.
  const prepare = b.tree.prepare.bind(b.tree);
  let moved = false;
  b.tree.prepare = (scale, canvas) => {
    const damage = prepare(scale, canvas);
    if (!moved) {
      moved = true;
      b.root.setGeometry({ left: 420, top: 240 });
      b.tree.flush();
    }
    return damage;
  };
  try {
    expect(d.age1().damage.kind).toBe("full");
  } finally {
    b.tree.prepare = prepare;
  }
  expect(moved).toBe(true);
  // The run's last frame is still on screen: the next frame replaces it
  // with the live window, over all of its place.
  expect(covers(rectsOf(effects.outputDamage()), deviceBounds(a.tree, 1))).toBe(true);
  d.check();
});

test("a full frame with a drained patch recomposes only the patch, not the desktop", async () => {
  const d = desk(640, 420);
  const far = d.window(380, 220, "Far");
  const patched = d.window(30, 20, "Patched");
  await d.settle();
  let blits = 0;
  const blit = far.tree.blit.bind(far.tree);
  far.tree.blit = (canvas, fullVisibility) => {
    blits++;
    {
      blit(canvas, fullVisibility);
      return;
    }
  };
  const frameId = patched.tree.scene.rootId;
  const release = holdWindowPresentation(frameId, performance.now() + 1000);
  let calls = 0;
  const stop = ownFrameEndPatchDrain(frameId, () => {
    if (++calls === 1) return false;
    patched.swatch.background(Color.rgb(220, 30, 30));
    patched.root.flush();
    release();
    return true;
  });
  try {
    // No buffer age: today's full frame, plus the drained patch.
    const result = withinFrameBudget(() => d.full());
    expect(calls).toBe(2);
    expect(result.damage.kind).toBe("full");
    // Drawn by the full compose, not again by the patch's.
    expect(blits).toBe(1);
    const ours = pixels(d.surface);
    far.tree.blit = blit;
    d.full();
    expect(maxDelta(ours, pixels(d.surface))).toBe(0);
  } finally {
    far.tree.blit = blit;
    stop();
    release();
  }
});

test("a drained tree whose re-prepare samples nothing still gets its worker frame callback", async () => {
  const frames: SkiaImage[] = [];
  const host: SkiaWorkerSurfaces = {
    open(width, height) {
      return {
        transfer: { type: "canvas-worker-transfer", width, height, displayPaced: true },
        take: () => frames.shift() ?? null,
        close: () => {},
      };
    },
  };
  const d = desk(640, 420, 1, { workerSurfaces: host });
  const canvas = new Canvas().w(40).h(30);
  const due: number[] = [];
  onCanvasWorkerFrameDue(canvas, () => due.push(due.length));
  const swatch = new Box()
    .w(40)
    .h(20)
    .background(Color.rgb(30, 120, 200));
  const win = d.window(
    30,
    20,
    "Worker",
    new Box().flow("column").gap(40).p(8).children([canvas, swatch]),
  );
  await d.settle();
  transferCanvasToWorker(canvas, 40, 30, { context: "webgl" });
  win.mounted.flush();
  await d.settle();
  await Promise.resolve();
  const delivered = due.length;
  frames.push(
    requireFixture(
      kit.MakeImage(
        {
          width: 40,
          height: 30,
          alphaType: kit.AlphaType.Unpremul,
          colorType: kit.ColorType.RGBA_8888,
          colorSpace: kit.ColorSpace.SRGB,
        },
        new Uint8Array(40 * 30 * 4).fill(200),
        160,
      ),
      "skia-output-damage-compose.test.ts:960: expected kit.MakeImage( { width: 40, height: 30, alphaType: kit.AlphaType.Unpremul, colorType: kit.ColorType.RGBA_8888, colorSpace: kit.ColorSpace.SRGB, }, new",
    ),
  );
  commitCanvasWorkerFrame(canvas);
  // A held window that has to record this frame: the first compose samples
  // the worker canvas. The drained patch then changes only the swatch.
  const frameId = win.tree.scene.rootId;
  const release = holdWindowPresentation(frameId, performance.now() + 1000);
  win.tree.releasePicture();
  let calls = 0;
  const stop = ownFrameEndPatchDrain(frameId, () => {
    if (++calls === 1) return false;
    swatch.background(Color.rgb(220, 30, 30));
    win.root.flush();
    release();
    return true;
  });
  // The drain's prepare of this window samples nothing (a bounded repaint
  // of the swatch, or a reuse): whatever it sampled is dropped here.
  const prepare = win.tree.prepare.bind(win.tree);
  let prepares = 0;
  win.tree.prepare = (scale, into) => {
    const damage = prepare(scale, into);
    if (++prepares === 2) win.tree.presentedCanvases.clear();
    return damage;
  };
  try {
    const result = withinFrameBudget(() => d.age1());
    expect(calls).toBe(2);
    expect(prepares).toBe(2);
    expect(result.drawn).toBe(true);
    await Promise.resolve();
    expect(due.length).toBe(delivered + 1);
  } finally {
    win.tree.prepare = prepare;
    stop();
    release();
  }
});

test("a compose that throws leaves the next frame full", async () => {
  const d = desk(640, 420);
  const a = d.window(30, 20, "A");
  await d.settle();
  await hoverBetween(d, a.tree);
  const blit = a.tree.blit.bind(a.tree);
  a.tree.blit = () => {
    throw new Error("blit failed");
  };
  try {
    expect(() => d.age1()).toThrow("blit failed");
  } finally {
    a.tree.blit = blit;
  }
  expect(d.age1().damage.kind).toBe("full");
});

/** A mesh backend the CPU raster can show: each textured mesh fills its
 *  vertices' bounding box, each dissolve quad its rect at (1 - progress)
 *  alpha. Enough for a stale mesh to leave pixels a full compose has not. */
function drawingBackend(): SkiaEffectMeshBackend {
  const programs = new WeakMap<EffectMeshResource, boolean>();
  const buffers = new WeakMap<EffectMeshResource, Float32Array>();
  return {
    program: (vertex) => {
      const program = { delete() {} };
      programs.set(program, vertex.includes("v.position = a.seed.xy"));
      return program;
    },
    buffer: (_canvas, data) => {
      const buffer = { delete() {} };
      buffers.set(buffer, data.slice());
      return buffer;
    },
    draw(canvas, program, buffer, params) {
      const paint = new kit.Paint();
      try {
        let rect;
        if (programs.get(program)) {
          const data = requireFixture(
            buffers.get(buffer),
            "Expected benchmark fixture: buffers.get(buffer)",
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
          rect = kit.LTRBRect(left, top, right, bottom);
          paint.setColor(kit.Color(200, 40, 160, 1));
        } else {
          rect = kit.XYWHRect(params[4], params[5], params[6], params[7]);
          paint.setColor(kit.Color(40, 160, 200, 1 - params[0]));
        }
        canvas.drawRect(rect, paint);
      } finally {
        paint.delete();
      }
    },
  };
}

/** Run `step` frames at age 1 with the verify oracle on; the oracle's
 *  mismatch warnings and how the frames went. */
function verifiedFrames(
  d: ReturnType<typeof desk>,
  frames: number,
  step: (frame: number) => void,
): { mismatches: string[]; bounded: number; full: number } {
  setOutputDamageDebug({ verify: true });
  const mismatches: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => {
    const line = String(args[0]);
    if (line.startsWith("[skia-output-damage]")) mismatches.push(`${line} ${String(args[2])}`);
  };
  let bounded = 0,
    full = 0;
  try {
    for (let frame = 0; frame < frames; frame++) {
      step(frame);
      const result = d.age1();
      expect(result.drawn).toBe(true);
      if (result.damage.kind === "full") full++;
      else bounded++;
    }
  } finally {
    console.warn = warn;
    setOutputDamageDebug({ verify: false });
  }
  return { mismatches, bounded, full };
}

function drawnEffects(d: ReturnType<typeof desk>, now: () => number) {
  const effects = new SkiaWindowEffects(
    kit,
    drawingBackend(),
    () => d.trees,
    () => {},
    now,
    () => false,
  );
  disposers.push(() => {
    effects.dispose();
  });
  d.useEffects(effects);
  return effects;
}

for (const scale of [1, 2]) {
  test(`genie minimize and restore compose bounded frames that match a full compose (scale ${String(scale)})`, async () => {
    const d = desk(1024, 640, scale);
    const a = d.window(30, 20, "A");
    d.window(700, 300, "B");
    await d.settle();
    let now = 0;
    const effects = drawnEffects(d, () => now);
    d.full();
    const target = { left: 300, top: 610, width: 60, height: 24 };
    void effects.genieMinimize(a.tree.scene.rootId, target, [a.tree.scene.rootId], () => {
      a.tree.visible = false;
    });
    const minimize = verifiedFrames(d, 16, () => (now += 40));
    expect(minimize.mismatches).toEqual([]);
    expect(minimize.bounded).toBeGreaterThan(8);
    expect(effects.animating).toBe(false);
    a.tree.visible = true;
    void effects.genieRestore(a.tree.scene.rootId, target, [a.tree.scene.rootId]);
    const restore = verifiedFrames(d, 16, () => (now += 40));
    expect(restore.mismatches).toEqual([]);
    expect(restore.bounded).toBeGreaterThan(8);
    expect(effects.animating).toBe(false);
    d.check();
  });
}

test("a flip, a close fade, a reveal and a morph compose bounded frames that match", async () => {
  const d = desk(640, 420);
  const a = d.window(30, 20, "A");
  const b = d.window(380, 220, "B");
  await d.settle();
  let now = 0;
  const effects = drawnEffects(d, () => now);
  d.full();
  effects.flip(
    [a.tree.scene.rootId],
    { left: 300, top: 400, width: 60, height: 20 },
    "minimize",
    () => {
      a.tree.visible = false;
    },
  );
  const flip = verifiedFrames(d, 12, () => (now += 40));
  expect(flip.mismatches).toEqual([]);
  expect(flip.bounded).toBeGreaterThan(4);
  a.tree.visible = true;
  void effects.reveal([a.tree.scene.rootId], "fade");
  const reveal = verifiedFrames(d, 16, () => (now += 40));
  expect(reveal.mismatches).toEqual([]);
  expect(reveal.bounded).toBeGreaterThan(4);
  void effects.morphResize(b.tree.scene.rootId, () =>
    b.root.setGeometry({ width: 240, height: 180 }),
  );
  // A window resized every frame soon paints direct, and a direct paint's
  // extent is unknown to the compositor: those frames are full whatever
  // the morph reports.
  const morph = verifiedFrames(d, 12, () => (now += 30));
  expect(morph.mismatches).toEqual([]);
  expect(morph.bounded).toBeGreaterThan(0);
  // Close: the window goes while its fade plays.
  effects.dissolve("fade", [b.tree.scene.rootId], null);
  const close = verifiedFrames(d, 16, (frame) => {
    now += 40;
    if (frame === 2) b.close();
  });
  expect(close.mismatches).toEqual([]);
  expect(close.bounded).toBeGreaterThan(4);
  expect(effects.animating).toBe(false);
  d.check();
});

test("a window that an effect's end hides beside its own leaves nothing behind", async () => {
  const d = desk(640, 420);
  const a = d.window(30, 20, "A");
  const palette = d.window(380, 220, "Palette");
  await d.settle();
  let now = 0;
  const effects = drawnEffects(d, () => now);
  d.full();
  effects.flip(
    [a.tree.scene.rootId],
    { left: 300, top: 400, width: 60, height: 20 },
    "minimize",
    () => {
      a.tree.visible = false;
      palette.tree.visible = false;
    },
  );
  const flip = verifiedFrames(d, 12, () => (now += 40));
  expect(palette.tree.visible).toBe(false);
  expect(flip.mismatches).toEqual([]);
  expect(flip.bounded).toBeGreaterThan(4);
  d.check();
});

test("a window on its way to another size reports the sizes it passes through, in order", async () => {
  const d = desk(640, 420);
  const a = d.window(30, 20, "A");
  await d.settle();
  let now = 0;
  const effects = drawnEffects(d, () => now);
  const widths: number[] = [];
  a.root.onResize((sample) => {
    if (sample.id === a.root.id) widths.push(sample.width);
  });
  d.full();
  await d.settle();
  const before = widths.at(-1) ?? 0;
  widths.length = 0;
  void effects.morphResize(a.tree.scene.rootId, () =>
    a.root.setGeometry({ width: 500, height: 300 }),
  );
  for (let frame = 0; frame < 12; frame++) {
    d.full();
    await Promise.resolve();
    now += 30;
  }
  expect(widths.length).toBeGreaterThan(4);
  // Never its destination first.
  expect(widths[0]).toBeLessThan(before + 50);
  expect(widths).toEqual([...widths].sort((x, y) => x - y));
  expect(effects.animating).toBe(false);
});

test("a sheet that slides its parent composes bounded frames that match", async () => {
  const d = desk(640, 420);
  const parent = d.window(60, 40, "Parent");
  const sheet = d.window(80, 70, "Sheet");
  await d.settle();
  let now = 0;
  const effects = drawnEffects(d, () => now);
  d.full();
  const neck = () => {
    const r = parent.tree.rect(parent.tree.scene.rootId);
    return { left: r.left + 40, top: r.top + 20, width: 120, height: 4 };
  };
  // The sheet leaves and its parent slides back, as the window system's
  // transient presentation does from `onFrame`.
  void effects.sheet(sheet.tree.scene.rootId, neck, "minimize", (progress) => {
    parent.root.setGeometry({ left: 60 + Math.round(progress * 50), top: 40 });
  });
  const run = verifiedFrames(d, 16, () => (now += 40));
  expect(run.mismatches).toEqual([]);
  expect(run.bounded).toBeGreaterThan(4);
  d.check();
});

test("a wobble drag composes bounded frames that match", async () => {
  const d = desk(640, 420);
  const a = d.window(30, 20, "A");
  d.window(380, 220, "B");
  await d.settle();
  let now = 0;
  const effects = drawnEffects(d, () => now);
  d.full();
  const box = a.tree.rect(a.tree.scene.rootId);
  const gesture = requireFixture(
    effects.wobble([a.tree.scene.rootId], { x: box.left + 20, y: box.top + 10 }),
    "Expected benchmark fixture: effects.wobble([a.tree.scene.rootId], { x: box.left + 20, y: box.top + 10 })",
  );
  const drag = verifiedFrames(d, 14, (frame) => {
    now += 16;
    a.root.setGeometry({ left: 30 + frame * 11, top: 20 + frame * 5 });
  });
  gesture.release();
  const settle = verifiedFrames(d, 240, () => (now += 16));
  expect(drag.mismatches).toEqual([]);
  expect(settle.mismatches).toEqual([]);
  expect(drag.bounded).toBeGreaterThan(10);
  expect(effects.animating).toBe(false);
  d.check();
});

test("a wobble cancelled mid-drag draws the window where it went", async () => {
  const d = desk(1024, 640);
  const a = d.window(30, 20, "A");
  await d.settle();
  let now = 0;
  const effects = drawnEffects(d, () => now);
  d.full();
  const box = a.tree.rect(a.tree.scene.rootId);
  const gesture = requireFixture(
    effects.wobble([a.tree.scene.rootId], { x: box.left + 20, y: box.top + 10 }),
    "Expected benchmark fixture: effects.wobble([a.tree.scene.rootId], { x: box.left + 20, y: box.top + 10 })",
  );
  // A fast drag: the springs trail the window, then it rests a frame
  // before the gesture is cancelled.
  const drag = verifiedFrames(d, 6, (frame) => {
    now += 16;
    a.root.setGeometry({ left: 30 + (frame + 1) * 60, top: 20 + (frame + 1) * 30 });
  });
  const rest = verifiedFrames(d, 1, () => (now += 16));
  gesture.cancel();
  const after = verifiedFrames(d, 3, () => (now += 16));
  expect([...drag.mismatches, ...rest.mismatches, ...after.mismatches]).toEqual([]);
  expect(after.bounded).toBe(3);
  d.check();
});

// Output damage follow-up (B1 review): the surface loses its meshes (a GPU
// context lost to the CPU fallback) while effects are mid-run. Each effect
// lands its end state (`#dropMeshEffects`), and every frame after it is
// what a full compose of the same state shows.

/** `drawingBackend`, whose meshes go away while `gpu.on` is false. */
function losableEffects(d: ReturnType<typeof desk>, now: () => number, gpu: { on: boolean }) {
  const effects = new SkiaWindowEffects(
    kit,
    { ...drawingBackend(), available: () => gpu.on },
    () => d.trees,
    () => {},
    now,
    () => false,
  );
  disposers.push(() => {
    effects.dispose();
  });
  d.useEffects(effects);
  return effects;
}

/** Every image the effects snapshot from an offscreen of their own (the
 *  surfaces they make while painting), until `restore`. */
function effectSnapshots(d: ReturnType<typeof desk>, effects: SkiaWindowEffects) {
  const snapshots: object[] = [];
  const offscreens = new WeakSet();
  const canvasProto = Object.getPrototypeOf(d.surface.getCanvas()) as {
    makeSurface(info: unknown): object | null;
  };
  const surfaceProto = Object.getPrototypeOf(d.surface) as { makeImageSnapshot(): SkiaImage };
  const makeSurfaceValue: unknown = Object.getOwnPropertyDescriptor(
    canvasProto,
    "makeSurface",
  )?.value;
  const makeImageSnapshotValue: unknown = Object.getOwnPropertyDescriptor(
    surfaceProto,
    "makeImageSnapshot",
  )?.value;
  if (typeof makeSurfaceValue !== "function" || typeof makeImageSnapshotValue !== "function")
    throw new Error("CanvasKit snapshot methods are unavailable.");
  const paint = effects.paint.bind(effects);
  let painting = false;
  effects.paint = (...args) => {
    painting = true;
    try {
      paint(...args);
    } finally {
      painting = false;
    }
  };
  canvasProto.makeSurface = function (this: unknown, info: unknown) {
    const made: unknown = Reflect.apply(makeSurfaceValue, this, [info]);
    if (painting && made) offscreens.add(made);
    return made;
  };
  surfaceProto.makeImageSnapshot = function (this: object) {
    const image: unknown = Reflect.apply(makeImageSnapshotValue, this, []);
    if (offscreens.has(this)) {
      if (typeof image !== "object" || image === null) throw new Error("Expected image snapshot.");
      snapshots.push(image);
    }
    return image;
  };
  return {
    snapshots,
    restore(this: void) {
      canvasProto.makeSurface = makeSurfaceValue as typeof canvasProto.makeSurface;
      surfaceProto.makeImageSnapshot =
        makeImageSnapshotValue as typeof surfaceProto.makeImageSnapshot;
      effects.paint = paint;
    },
  };
}

test("a wobble dropped mid-gesture leaves the window where the drag put it", async () => {
  const d = desk(640, 420);
  const a = d.window(30, 20, "A");
  d.window(380, 220, "B");
  await d.settle();
  let now = 0;
  const gpu = { on: true };
  const effects = losableEffects(d, () => now, gpu);
  d.full();
  const box = a.tree.rect(a.tree.scene.rootId);
  const gesture = requireFixture(
    effects.wobble([a.tree.scene.rootId], { x: box.left + 20, y: box.top + 10 }),
    "Expected wobble gesture",
  );
  const drag = verifiedFrames(d, 4, (frame) => {
    now += 16;
    a.root.setGeometry({ left: 30 + (frame + 1) * 20, top: 20 + (frame + 1) * 10 });
  });
  expect(drag.mismatches).toEqual([]);
  expect(effects.animating).toBe(true);
  gpu.on = false;
  now += 16;
  const lost = verifiedFrames(d, 3, () => (now += 16));
  expect(lost.mismatches).toEqual([]);
  expect(effects.animating).toBe(false);
  // The gesture's own end is harmless once the wobble is gone.
  expect(() => {
    gesture.release();
  }).not.toThrow();
  const rect = a.tree.rect(a.tree.scene.rootId);
  expect({ left: rect.left, top: rect.top }).toEqual({ left: 110, top: 60 });
  d.check();
});

test("a sheet dropped mid-flight lands its last step", async () => {
  const d = desk(640, 420);
  const parent = d.window(60, 40, "Parent");
  const sheet = d.window(80, 70, "Sheet");
  await d.settle();
  let now = 0;
  const gpu = { on: true };
  const effects = losableEffects(d, () => now, gpu);
  d.full();
  const neck = () => {
    const r = parent.tree.rect(parent.tree.scene.rootId);
    return { left: r.left + 40, top: r.top + 20, width: 120, height: 4 };
  };
  const steps: number[] = [];
  const slid = effects.sheet(sheet.tree.scene.rootId, neck, "minimize", (progress) => {
    steps.push(progress);
    parent.root.setGeometry({ left: 60 + Math.round(progress * 50), top: 40 });
  });
  const flight = verifiedFrames(d, 3, () => (now += 40));
  expect(flight.mismatches).toEqual([]);
  expect(steps.at(-1)).toBeLessThan(1);
  gpu.on = false;
  const lost = verifiedFrames(d, 3, () => (now += 40));
  expect(lost.mismatches).toEqual([]);
  expect(await slid).toBe(true);
  expect(effects.animating).toBe(false);
  expect(steps.at(-1)).toBe(1);
  expect(parent.tree.rect(parent.tree.scene.rootId).left).toBe(110);
  d.check();
});

test("a reveal dissolve dropped mid-flight ends shown", async () => {
  const d = desk(640, 420);
  const a = d.window(30, 20, "A");
  d.window(380, 220, "B");
  await d.settle();
  let now = 0;
  const gpu = { on: true };
  const effects = losableEffects(d, () => now, gpu);
  d.full();
  const revealed = effects.reveal([a.tree.scene.rootId], "fade");
  const flight = verifiedFrames(d, 3, () => (now += 40));
  expect(flight.mismatches).toEqual([]);
  expect(effects.animating).toBe(true);
  gpu.on = false;
  const lost = verifiedFrames(d, 3, () => (now += 40));
  expect(lost.mismatches).toEqual([]);
  expect(await revealed).toBe(true);
  expect(effects.animating).toBe(false);
  expect(a.tree.visible).toBe(true);
  d.check();
});

test("a pending close capture resolves when the surface loses its meshes", async () => {
  const d = desk(640, 420);
  d.window(30, 20, "A");
  const b = d.window(380, 220, "B");
  await d.settle();
  let now = 0;
  const gpu = { on: true };
  const effects = losableEffects(d, () => now, gpu);
  d.full(); // `hostsEnabled` needs a painted frame.
  const { snapshots, restore } = effectSnapshots(d, effects);
  disposers.push(() => {
    restore();
  });
  const captured = effects.prepareCloseCapture([b.tree.scene.rootId]);
  // Lost before the frame that would capture it: it resolves without one.
  gpu.on = false;
  const lost = verifiedFrames(d, 1, () => (now += 16));
  expect(lost.mismatches).toEqual([]);
  const release = await captured;
  expect(snapshots).toEqual([]);
  expect(() => {
    release();
  }).not.toThrow();
  // The close's dissolve then has no mesh to play: the window just goes.
  effects.dissolve("fade", [b.tree.scene.rootId], null);
  expect(effects.animating).toBe(false);
  b.close();
  const after = verifiedFrames(d, 2, () => (now += 16));
  expect(after.mismatches).toEqual([]);
  d.check();
});

test("held minimized and prepared-close snapshots are deleted when the meshes go", async () => {
  const d = desk(1024, 640);
  const a = d.window(30, 20, "A");
  const b = d.window(700, 300, "B");
  await d.settle();
  let now = 0;
  const gpu = { on: true };
  const effects = losableEffects(d, () => now, gpu);
  d.full();
  const { snapshots, restore } = effectSnapshots(d, effects);
  try {
    const target = { left: 300, top: 610, width: 60, height: 24 };
    const minimized = effects.genieMinimize(
      a.tree.scene.rootId,
      target,
      [a.tree.scene.rootId],
      () => {
        a.tree.visible = false;
      },
    );
    const genie = verifiedFrames(d, 16, () => (now += 40));
    expect(genie.mismatches).toEqual([]);
    expect(await minimized).toBe(true);
    const captured = effects.prepareCloseCapture([b.tree.scene.rootId]);
    verifiedFrames(d, 1, () => (now += 16));
    await captured;
    // Held: A's minimized snapshot (its later restore's source) and B's
    // prepared close snapshot.
    expect(snapshots.filter((image) => !snapshotDeleted(image))).toHaveLength(2);
    gpu.on = false;
    const lost = verifiedFrames(d, 2, () => (now += 16));
    expect(lost.mismatches).toEqual([]);
    expect(snapshots.every((image) => snapshotDeleted(image))).toBe(true);
    // A stays minimized, B shown.
    expect(a.tree.visible).toBe(false);
    expect(b.tree.visible).toBe(true);
    d.check();
    // Back on a GPU, a restore captures the live window, not the old snapshot.
    gpu.on = true;
    a.tree.visible = true;
    const restored = effects.genieRestore(a.tree.scene.rootId, target, [a.tree.scene.rootId]);
    const restore = verifiedFrames(d, 16, () => (now += 40));
    expect(restore.mismatches).toEqual([]);
    expect(await restored).toBe(true);
    d.check();
  } finally {
    restore();
  }
});

test("a run queued by a prepare-time callback after a bounded read composes the frame whole", async () => {
  const d = desk(1024, 640);
  const a = d.window(30, 20, "A");
  const b = d.window(700, 300, "B");
  await d.settle();
  let now = 0;
  const effects = drawnEffects(d, () => now);
  d.full();
  void effects.genieMinimize(a.tree.scene.rootId, { left: 300, top: 610, width: 60, height: 24 }, [
    a.tree.scene.rootId,
  ]);
  // Into the run: its frames are bounded.
  for (let i = 0; i < 3; i++) {
    now += 40;
    d.age1();
  }
  now += 40;
  d.flush();
  // B's prepare (after the renderer read the bounded plan) starts another
  // effect: it captures and replaces B inside `paint`, outside the plan.
  const prepare = b.tree.prepare.bind(b.tree);
  let queued = false;
  b.tree.prepare = (scale, canvas) => {
    if (!queued) {
      queued = true;
      expect(effects.outputDamage().kind).toBe("rects");
      void effects.genieMinimize(
        b.tree.scene.rootId,
        { left: 400, top: 610, width: 60, height: 24 },
        [b.tree.scene.rootId],
      );
    }
    return prepare(scale, canvas);
  };
  setOutputDamageDebug({ verify: true });
  const logs: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void logs.push(String(args[0]));
  try {
    const result = d.renderer.drawSurface(d.target, d.trees, effects, { bufferAge: 1 });
    expect(queued).toBe(true);
    expect(result.damage.kind).toBe("full");
    expect(logs.filter((line) => line.startsWith("[skia-output-damage] mismatch"))).toEqual([]);
    expect(logs.some((line) => line.startsWith("[skia-output-damage] window effects"))).toBe(true);
  } finally {
    console.warn = warn;
    b.tree.prepare = prepare;
  }
  d.check();
});

// Task 12: opaque regions. A root under an opaque window is not drawn there.

function workerHost(frames: SkiaImage[]): SkiaWorkerSurfaces {
  return {
    open(width, height) {
      return {
        transfer: { type: "canvas-worker-transfer", width, height, displayPaced: true },
        take: () => frames.shift() ?? null,
        close: () => {},
      };
    },
  };
}

function snapshotDeleted(image: object): boolean {
  const isDeleted: unknown = Reflect.get(image, "isDeleted");
  if (typeof isDeleted !== "function") throw new Error("Expected image deletion probe.");
  const deleted: unknown = Reflect.apply(isDeleted, image, []);
  if (typeof deleted !== "boolean") throw new Error("Image deletion probe returned a non-boolean.");
  return deleted;
}

function grey(width: number, height: number, level: number): SkiaImage {
  return requireFixture(
    kit.MakeImage(
      {
        width,
        height,
        alphaType: kit.AlphaType.Unpremul,
        colorType: kit.ColorType.RGBA_8888,
        colorSpace: kit.ColorSpace.SRGB,
      },
      new Uint8Array(width * height * 4).map((_, i) => (i % 4 === 3 ? 255 : level)),
      width * 4,
    ),
    "Expected benchmark fixture: kit.MakeImage(\n    {\n      width,\n      height,\n      alphaType: kit.AlphaType.Unpremul,\n      colorType: kit.ColorType.RGBA_8888,\n      colorSpace: kit.ColorSpace.SRGB,\n    },\n    new Uint8Array(width * height * 4).map((_, i) => (i % 4 === 3 ? 255 : level)),\n    width * 4,\n  )",
  );
}

/** The paint trace's outcomes for one root in the first frame `run` draws
 *  (the age-1 frame of a `d.check()`, not the full compose after it),
 *  selected by the trace's frame number, not by its place in the ring. */
function outcomesOf(tree: SkiaTree, run: () => void): string[] {
  setPaintTraceEnabled(true);
  const traced = () =>
    requireFixture(
      (globalThis as { yoreSkiaPaint?: { frames(): PaintTraceFrame[] } }).yoreSkiaPaint,
      "Expected paint trace global",
    ).frames();
  try {
    const before = traced().at(-1)?.frame ?? -1;
    run();
    const frame = traced().find((f) => f.frame > before);
    expect(frame).toBeDefined();
    return requireFixture(frame, "Expected a new paint trace frame")
      .paints.filter((paint) => paint.root === tree.scene.rootId)
      .map((paint) => paint.outcome);
  } finally {
    setPaintTraceEnabled(false);
  }
}

/** The output-damage frames (`yoreOutputDamage.frames()`) recorded while
 *  `run` draws, selected by their recorded frame number. */
function damageFramesOf(run: () => void): { verified?: string; age: 0 | 1 }[] {
  const recorded = () =>
    (
      globalThis as {
        yoreOutputDamage?: { frames(): { frame: number; verified?: string; age: 0 | 1 }[] };
      }
    ).yoreOutputDamage?.frames() ?? [];
  const before = recorded().at(-1)?.frame ?? -1;
  run();
  return recorded().filter((frame) => frame.frame > before);
}

for (const verify of [false, true])
  test(`root fully under an opaque active window is skipped and gets no worker callbacks${verify ? " (oracle on)" : ""}`, async () => {
    // The oracle's whole compose draws every root; on a match the frame still
    // presents only what its own compose drew.
    setOutputDamageDebug({ verify });
    const frames: SkiaImage[] = [];
    const d = desk(640, 420, 1, { workerSurfaces: workerHost(frames) });
    const canvas = new Canvas().w(40).h(30);
    const due: number[] = [];
    onCanvasWorkerFrameDue(canvas, () => due.push(due.length));
    const lower = d.window(60, 60, "Lower", new Box().w(120).h(80).p(8).child(canvas));
    const upper = d.window(20, 20, "Upper", undefined, { width: 300, height: 260 });
    project(d.renderer, lower.tree, frameState(true));
    project(d.renderer, upper.tree, frameState(true));
    await d.settle();
    transferCanvasToWorker(canvas, 40, 30, { context: "webgl" });
    lower.mounted.flush();
    await d.settle();
    await Promise.resolve();
    d.age1();
    // The upper window is active (opacity 1) and plain: its frame is opaque.
    const opaque = requireFixture(
      upper.tree.presentation([0, 0]).opaque,
      "Expected benchmark fixture: upper.tree.presentation([0, 0]).opaque",
    );
    expect(opaque).not.toBeNull();
    expect(opaque.left).toBeGreaterThanOrEqual(20);
    expect(opaque.right).toBeLessThanOrEqual(320);
    const delivered = due.length;
    const before = pixels(d.surface);
    // The covered worker commits a frame.
    frames.push(grey(40, 30, 200));
    commitCanvasWorkerFrame(canvas);
    const invalidations = d.invalidations();
    let result!: ReturnType<typeof d.age1>;
    const outcomes = outcomesOf(lower.tree, () => {
      result = d.age1();
    });
    expect(result.drawn).toBe(true);
    // Its change shows nowhere: nothing is damaged, nothing drawn.
    expect(rectsOf(result.damage)).toEqual([]);
    expect(outcomes).not.toContain("blit:skipped outside damage");
    await Promise.resolve();
    // Not presented, so the callback is withheld, and no frame is asked for.
    expect(due.length).toBe(delivered);
    expect(d.invalidations()).toBe(invalidations);
    expect(maxDelta(before, pixels(d.surface))).toBe(0);
    // Another quiet frame keeps it parked.
    d.age1();
    await Promise.resolve();
    expect(due.length).toBe(delivered);
    expect(d.invalidations()).toBe(invalidations);
    // A change of the upper window in the damage: the lower window under it
    // is occluded in that pass, not just outside the damage.
    upper.buttons[0].text("Uno");
    upper.mounted.flush();
    let covered: string[] = [];
    const coveredFrames = damageFramesOf(() => {
      covered = outcomesOf(lower.tree, () => {
        result = d.age1();
      });
    });
    expect(rectsOf(result.damage).length).toBeGreaterThan(0);
    expect(covered).toContain(BLIT_OCCLUDED);
    await Promise.resolve();
    expect(due.length).toBe(delivered);
    // The covered frame shows what a full compose of its state shows.
    const covering = pixels(d.surface);
    d.full();
    expect(maxDelta(covering, pixels(d.surface))).toBe(0);
    if (verify) expect(coveredFrames.map((frame) => frame.verified)).toEqual(["match"]);
    // Uncovered: the upper window closes; the lower one is presented with its
    // latest frame, and its worker gets the callback.
    upper.close();
    const uncovered = d.age1();
    expect(rectsOf(uncovered.damage).length).toBeGreaterThan(0);
    await Promise.resolve();
    expect(due.length).toBe(delivered + 1);
    const canvasBox = lower.tree.rect(canvas.id);
    expect(
      pixelAt(d.surface, Math.round(canvasBox.left + 20), Math.round(canvasBox.top + 15)),
    ).toEqual([200, 200, 200, 255]);
    const shown = pixels(d.surface);
    d.full();
    expect(maxDelta(shown, pixels(d.surface))).toBe(0);
  });

test("a 0.92 inactive window is never opaque", async () => {
  const d = desk(640, 420);
  const lower = d.window(60, 60, "Lower");
  const upper = d.window(20, 20, "Upper", undefined, { width: 300, height: 260 });
  project(d.renderer, lower.tree, frameState(true));
  project(d.renderer, upper.tree, frameState(true));
  await d.settle();
  d.age1();
  expect(upper.tree.presentation([0, 0]).opaque).not.toBeNull();
  project(d.renderer, upper.tree, frameState(false));
  d.check();
  expect(upper.tree.presentation([0, 0]).opacity).toBeCloseTo(0.92, 5);
  expect(upper.tree.presentation([0, 0]).opaque).toBeNull();
  // The lower window's change shows through the translucent one.
  lower.swatch.background(Color.rgb(220, 30, 30));
  lower.mounted.flush();
  let result!: ReturnType<typeof d.age1>;
  const outcomes = outcomesOf(lower.tree, () => {
    result = d.check();
  });
  expect(rectsOf(result.damage).length).toBeGreaterThan(0);
  expect(outcomes).not.toContain(BLIT_OCCLUDED);
  // Active again: opaque again, and a change under it damages nothing.
  project(d.renderer, upper.tree, frameState(true));
  d.check();
  expect(upper.tree.presentation([0, 0]).opaque).not.toBeNull();
  lower.swatch.background(Color.rgb(30, 220, 30));
  lower.mounted.flush();
  expect(rectsOf(d.check().damage)).toEqual([]);
  // The window beneath was never in the way: its own claim is unaffected.
  expect(lower.tree.presentation([0, 0]).opaque).not.toBeNull();
  // (The other ways a claim is withheld, one test each, follow below.)
});

// Output damage, cleanup of Task 12: each way a window's opaque claim is
// withheld. The covering window then proves nothing about the one beneath
// it: `opaque` is null, a change below shows through (damaged, not
// occluded), and the frame equals a full compose.

/** A lower window under a larger upper one, both active and settled. */
async function coveredPair(options: Parameters<typeof desk>[3] = {}, upperBody?: Box) {
  const d = desk(640, 420, 1, options);
  const lower = d.window(60, 60, "Lower");
  const upper = d.window(20, 20, "Upper", upperBody, { width: 300, height: 260 });
  project(d.renderer, lower.tree, frameState(true));
  project(d.renderer, upper.tree, frameState(true));
  await d.settle();
  d.age1();
  return { d, lower, upper };
}

/** The lower window changes under `upper`: the change shows, and the frame
 *  matches a full compose. */
function expectShowsThrough(
  d: ReturnType<typeof desk>,
  lower: ReturnType<ReturnType<typeof desk>["window"]>,
  upper: ReturnType<ReturnType<typeof desk>["window"]>,
): void {
  expect(upper.tree.presentation([0, 0]).opaque).toBeNull();
  lower.swatch.background(Color.rgb(220, 30, 30));
  lower.mounted.flush();
  let result!: ReturnType<typeof d.age1>;
  const outcomes = outcomesOf(lower.tree, () => {
    result = d.check();
  });
  expect(rectsOf(result.damage).length).toBeGreaterThan(0);
  expect(outcomes).not.toContain(BLIT_OCCLUDED);
  expect(upper.tree.presentation([0, 0]).opaque).toBeNull();
}

test("a window holding a canvas not declared opaque is not opaque", async () => {
  const canvas = new Canvas().w(40).h(30);
  const { d, lower, upper } = await coveredPair(
    { workerSurfaces: workerHost([]) },
    new Box()
      .p(8)
      .background(Color.rgb(255, 255, 255))
      .child(canvas),
  );
  transferCanvasToWorker(canvas, 40, 30, { context: "webgl" });
  upper.mounted.flush();
  await d.settle();
  d.age1();
  expectShowsThrough(d, lower, upper);
  // Declared opaque, the same window is.
  canvas.opaque();
  upper.mounted.flush();
  d.check();
  expect(upper.tree.presentation([0, 0]).opaque).not.toBeNull();
});

test("a window whose effect is running is not opaque", async () => {
  const { d, lower, upper } = await coveredPair();
  let now = 0;
  const effects = drawnEffects(d, () => now);
  d.full();
  void effects.morphResize(upper.tree.scene.rootId, () => upper.root.setGeometry({ width: 280 }));
  now += 100;
  d.age1();
  expect(effects.animating).toBe(true);
  expect(upper.tree.presentation([0, 0]).opaque).toBeNull();
  // The effect frames are full composes: the result is what one shows,
  // and the window beneath is drawn, not occluded.
  lower.swatch.background(Color.rgb(220, 30, 30));
  lower.mounted.flush();
  now += 100;
  const outcomes = outcomesOf(lower.tree, () => d.check());
  expect(outcomes.length).toBeGreaterThan(0);
  expect(outcomes).not.toContain(BLIT_OCCLUDED);
  now += 1000;
  d.check();
  d.check();
  expect(effects.animating).toBe(false);
  // Once it settles, the window is opaque again.
  d.check();
  expect(upper.tree.presentation([0, 0]).opaque).not.toBeNull();
});

test("a window with a corner radius is not opaque", async () => {
  const { d, lower, upper } = await coveredPair();
  expect(upper.tree.presentation([0, 0]).opaque).not.toBeNull();
  widgetKernel(windowFrameNode(upper.root)).paint({ radius: 8 });
  upper.mounted.flush();
  d.check();
  expectShowsThrough(d, lower, upper);
});

test("a window whose background is inset is not opaque", async () => {
  const { d, lower, upper } = await coveredPair();
  expect(upper.tree.presentation([0, 0]).opaque).not.toBeNull();
  widgetKernel(windowFrameNode(upper.root)).paint({
    backgroundInset: { left: 4, top: 0, right: 0, bottom: 0 },
  });
  upper.mounted.flush();
  d.check();
  expectShowsThrough(d, lower, upper);
});

test("a window whose raster is held is not opaque", async () => {
  const { d, lower, upper } = await coveredPair();
  expect(upper.tree.presentation([0, 0]).opaque).not.toBeNull();
  const release = holdWindowPresentation(upper.tree.scene.rootId, performance.now() + 5000);
  try {
    d.check();
    expectShowsThrough(d, lower, upper);
  } finally {
    release();
  }
  // Released, it is opaque again after its next prepare.
  d.check();
  expect(upper.tree.presentation([0, 0]).opaque).not.toBeNull();
});

test("a client-decorated window with no background is not opaque", async () => {
  const { d, lower, upper } = await coveredPair();
  expect(upper.tree.presentation([0, 0]).opaque).not.toBeNull();
  upper.root.appearance({ clientDecorated: true });
  d.check();
  expectShowsThrough(d, lower, upper);
});

test("a partly covered root that paints live is painted once per pass, pixels equal full compose", async () => {
  setOutputDamageDebug({ verify: true });
  const d = desk(1200, 800);
  const lower = d.window(40, 40, "Lower", undefined, { width: 300, height: 240 });
  // Two opaque windows over opposite corners: what shows of the lower window
  // is a diagonal band in two pieces, too far apart to merge into a box.
  const upper = d.window(20, 20, "Upper", undefined, { width: 150, height: 130 });
  const corner = d.window(190, 160, "Corner", undefined, { width: 150, height: 130 });
  project(d.renderer, lower.tree, frameState(true));
  project(d.renderer, upper.tree, frameState(true));
  project(d.renderer, corner.tree, frameState(true));
  await d.settle();
  const band = new Box()
    .w(330)
    .h(270)
    .background(Color.rgb(30, 120, 200));
  const over = d.box(band, 20, 20);
  await d.settle();
  // A window that changes every frame is drawn live (three misses in a row).
  for (let i = 0; i < 4; i++) {
    lower.tree.invalidate();
    d.age1();
  }
  expect(lower.tree.blitPlanKind()).toBe("direct");
  expect(upper.tree.presentation([0, 0]).opaque).not.toBeNull();
  expect(corner.tree.presentation([0, 0]).opaque).not.toBeNull();
  band.background(Color.rgb(220, 30, 30));
  over.mounted.flush();
  lower.tree.invalidate();
  let paints = 0;
  const blit = lower.tree.blit.bind(lower.tree);
  lower.tree.blit = (canvas, full) => {
    paints++;
    {
      blit(canvas, full);
      return;
    }
  };
  let result!: ReturnType<typeof d.age1>;
  let frames: { verified?: string; age: 0 | 1 }[] = [];
  try {
    frames = damageFramesOf(() => {
      result = d.age1();
    });
  } finally {
    lower.tree.blit = blit;
  }
  // The lower window is drawn live once in each pass, not once per piece
  // around the upper window.
  const rects = rectsOf(result.damage);
  expect(rects.length).toBe(1);
  // One live paint in the frame's one pass, and one in the oracle's whole
  // compose (several before: one per sub-clip of what shows).
  expect(paints).toBe(2);
  // The oracle composed the same state whole, in the same frame and with the
  // same live paint: a later full compose would draw the settled window from
  // its picture instead, which differs by rounding.
  expect(frames.map((frame) => frame.verified)).toEqual(["match"]);
});

for (const scale of [1, 1.5])
  test(`partially covered root paints only its visible part; pixels equal full compose (scale ${String(scale)})`, async () => {
    const d = desk(640, 420, scale);
    const stripe = new Box()
      .w(180)
      .h(20)
      .background(Color.rgb(30, 120, 200));
    const lower = d.window(
      40,
      40,
      "Lower",
      new Box()
        .p(8)
        .background(Color.rgb(255, 255, 255))
        .child(stripe),
    );
    // Covers the lower window's right half, at an odd offset.
    const upper = d.window(141.5, 21.5, "Upper", undefined, { width: 260, height: 240 });
    project(d.renderer, upper.tree, frameState(true));
    await d.settle();
    d.age1();
    const opaque = requireFixture(
      upper.tree.presentation([0, 0]).opaque,
      "Expected benchmark fixture: upper.tree.presentation([0, 0]).opaque",
    );
    expect(opaque).not.toBeNull();
    const edge = Math.round(opaque.left * scale);
    // A display-list root drawn above both windows changes. A display list
    // is never opaque, so it hides nothing, and its damage spans the lower
    // window's uncovered part and the part under the upper window.
    const band = new Box()
      .w(240)
      .h(20)
      .background(Color.rgb(30, 120, 200));
    const over = d.box(band, 60, 100);
    await d.settle();
    d.age1();
    band.background(Color.rgb(220, 30, 30));
    over.mounted.flush();
    const clips: number[][] = [];
    const blit = lower.tree.blit.bind(lower.tree);
    lower.tree.blit = (canvas, full) => {
      clips.push(
        Array.from(
          requireFixture(
            canvas.getDeviceClipBounds?.bind(canvas),
            "Expected benchmark fixture: canvas.getDeviceClipBounds",
          )(),
        ),
      );
      {
        blit(canvas, full);
        return;
      }
    };
    let result!: ReturnType<typeof d.age1>;
    try {
      result = d.age1();
    } finally {
      lower.tree.blit = blit;
    }
    const rects = rectsOf(result.damage);
    expect(rects.length).toBeGreaterThan(0);
    // The damage reaches under the upper window, but the lower one is drawn
    // only left of the upper one's opaque edge.
    expect(Math.max(...rects.map((r) => r.right))).toBeGreaterThan(edge + 10);
    expect(clips.length).toBeGreaterThan(0);
    // (getDeviceClipBounds reports the clip outset by one pixel.)
    for (const [, , right] of clips) expect(right).toBeLessThanOrEqual(edge + 1);
    const ours = pixels(d.surface);
    d.full();
    expect(maxDelta(ours, pixels(d.surface))).toBe(0);
    // With opaque regions off, the same kind of frame draws it whole, and
    // equals a full compose too.
    const off = bindOpaqueRegionsSwitch(() => true);
    try {
      band.background(Color.rgb(30, 220, 30));
      over.mounted.flush();
      clips.length = 0;
      lower.tree.blit = (canvas, full) => {
        clips.push(
          Array.from(
            requireFixture(
              canvas.getDeviceClipBounds?.bind(canvas),
              "Expected benchmark fixture: canvas.getDeviceClipBounds",
            )(),
          ),
        );
        {
          blit(canvas, full);
          return;
        }
      };
      try {
        result = d.age1();
      } finally {
        lower.tree.blit = blit;
      }
      expect(Math.max(...clips.map(([, , right]) => right))).toBeGreaterThan(edge + 10);
      const plain = pixels(d.surface);
      d.full();
      expect(maxDelta(plain, pixels(d.surface))).toBe(0);
    } finally {
      off();
    }
  });

// Output damage, cleanup of Task 11: a display list that re-records for an
// interaction change (hover, focus) or while a node animates composes only
// the nodes involved at age 1, and the pixels equal a full compose.

/** A taskbar-shaped display-list root of buttons and, optionally, a
 *  spinner, mounted at (10, 30) on a 400x200 desk. */
function buttonBar(spinner = false) {
  const buttons = [
    new Button("One").w(80).h(24),
    new Button("Two").w(80).h(24),
    new Button("Three").w(80).h(24),
  ];
  const caption = new Text("Idle");
  const children: Widget[] = [...buttons, caption];
  if (spinner) {
    const dot = new Box()
      .w(16)
      .h(6)
      .background(Color.rgb(200, 30, 30));
    widgetKernel(dot).paint({ animation: { kind: "spin", durationMs: 1000 } });
    children.push(dot);
  }
  const root = new Box()
    .flow("row")
    .w(380)
    .h(40)
    .gap(6)
    .p(8)
    .items("center")
    .background(Color.rgb(236, 236, 242))
    .children(children);
  return { root, buttons, caption };
}

test("a display list whose only change is hover composes just the two buttons", async () => {
  const d = desk(400, 200);
  const bar = buttonBar();
  const { tree } = d.box(bar.root, 10, 30);
  await d.settle();
  const centre = (button: Button) => {
    const rect = tree.rect(button.id);
    return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
  };
  d.renderer.pointer(tree, { type: "move", ...centre(bar.buttons[0]) });
  const first = tree.hover;
  d.check();
  d.renderer.pointer(tree, { type: "move", ...centre(bar.buttons[1]) });
  expect(tree.hover).not.toBe(first);
  const result = d.check();
  const rects = rectsOf(result.damage);
  expect(rects.length).toBeGreaterThan(0);
  // Not the bar: the third button and the caption are untouched.
  const third = tree.rect(bar.buttons[2].id);
  const caption = tree.rect(bar.caption.id);
  for (const rect of rects) {
    expect(rect.left < third.right && third.left < rect.right).toBe(false);
    expect(rect.left < caption.right && caption.left < rect.right).toBe(false);
  }
  expect(area(rects)).toBeLessThan(380 * 40);
});

test("a display list whose only change is focus composes just the focused buttons", async () => {
  const d = desk(400, 200);
  const bar = buttonBar();
  const { tree } = d.box(bar.root, 10, 30);
  await d.settle();
  bar.buttons[0].focus();
  d.check();
  d.renderer.key(tree, "Tab");
  expect(tree.focus).toBe(bar.buttons[1].id);
  const result = d.check();
  const rects = rectsOf(result.damage);
  expect(rects.length).toBeGreaterThan(0);
  const caption = tree.rect(bar.caption.id);
  const third = tree.rect(bar.buttons[2].id);
  for (const rect of rects) {
    expect(rect.left < third.right && third.left < rect.right).toBe(false);
    expect(rect.left < caption.right && caption.left < rect.right).toBe(false);
  }
  expect(area(rects)).toBeLessThan(380 * 40);
});

test("a display list that re-records while a node animates joins the animating regions", async () => {
  const clock: Clock = {
    t: 0,
    now() {
      return this.t;
    },
  };
  const d = desk(400, 200, 1, { clock });
  const bar = buttonBar(true);
  const { tree, mounted } = d.box(bar.root, 10, 30);
  await d.settle();
  clock.t += 125;
  d.check();
  // A scene change (the caption's text) while the spinner turns.
  bar.caption.text("Busy");
  mounted.flush();
  clock.t += 125;
  const result = d.check();
  const rects = rectsOf(result.damage);
  const caption = tree.rect(bar.caption.id);
  const spinner = tree.rect(bar.root.childNodes[4].id);
  const covered = (inner: Rect) =>
    rects.some(
      (r) =>
        r.left <= inner.left &&
        r.top <= inner.top &&
        r.right >= inner.right &&
        r.bottom >= inner.bottom,
    );
  expect(covered(caption)).toBe(true);
  expect(covered(spinner)).toBe(true);
  expect(area(rects)).toBeLessThan(380 * 40);
  // A hover change in the same record joins in too: with the pointer
  // already over the bar (on the second button), the caption changes again
  // and the pointer moves to the first button, in one frame.
  const one = tree.rect(requireFixture(bar.buttons[0], "Expected first button").id);
  const two = tree.rect(requireFixture(bar.buttons[1], "Expected second button").id);
  d.renderer.pointer(tree, { type: "move", x: two.left + 10, y: two.top + 10 });
  clock.t += 125;
  d.check();
  bar.caption.text("Done");
  mounted.flush();
  d.renderer.pointer(tree, { type: "move", x: one.left + 10, y: one.top + 10 });
  expect(tree.hover).toBe(requireFixture(bar.buttons[0], "Expected first bar button").id);
  clock.t += 125;
  const joined = rectsOf(d.check().damage);
  const joinedCovers = (inner: Rect) =>
    joined.some(
      (r) =>
        r.left <= inner.left &&
        r.top <= inner.top &&
        r.right >= inner.right &&
        r.bottom >= inner.bottom,
    );
  expect(joinedCovers(one)).toBe(true);
  expect(joinedCovers(tree.rect(bar.caption.id))).toBe(true);
  expect(joinedCovers(spinner)).toBe(true);
});

test("a display list's paint-only widget motion composes just the moving node", async () => {
  const clock: Clock = {
    t: 0,
    now() {
      return this.t;
    },
  };
  const d = desk(400, 200, 1, { clock });
  const bar = buttonBar();
  const icon = new Box()
    .w(16)
    .h(16)
    .background(Color.rgb(40, 90, 160))
    .brightness(1);
  bar.root.child(icon);
  const { tree, mounted } = d.box(bar.root, 10, 30);
  await d.settle();
  // A tray flash: the icon's brightness rises over 220 ms.
  icon.motion(["brightness"], 220, "linear").brightness(1.6);
  mounted.flush();
  d.check();
  expect(tree.widgetMotion.active).toBe(true);
  const box = tree.rect(icon.id);
  for (const t of [40, 80, 120, 160, 200]) {
    clock.t = t;
    const rects = rectsOf(d.check().damage);
    expect(tree.blitPlanKind()).toBe("around");
    expect(rects.length).toBeGreaterThan(0);
    // The icon (rounded out and outset for antialiasing), not the bar.
    for (const rect of rects) {
      expect(rect.left).toBeGreaterThanOrEqual(box.left - 4);
      expect(rect.right).toBeLessThanOrEqual(box.right + 4);
      expect(rect.top).toBeGreaterThanOrEqual(box.top - 4);
      expect(rect.bottom).toBeLessThanOrEqual(box.bottom + 4);
    }
  }
  clock.t = 260;
  d.check();
  clock.t = 300;
  d.check();
  expect(tree.widgetMotion.active).toBe(false);
  expect(damageIsQuiet(d.check().damage)).toBe(true);
});

test("the verify oracle leaves each root's presented canvases as the frame's own compose did", async () => {
  // The oracle's whole compose samples every root's canvases, ones the
  // clipped frame left on screen unchanged too; on a match the frame
  // presents what its own compose sampled, so worker callbacks and video
  // presentation do not change with the oracle on.
  const run = async (verify: boolean) => {
    resetOutputDamageDebug();
    setOutputDamageDebug({ verify });
    const frames: SkiaImage[] = [];
    const d = desk(640, 420, 1, { workerSurfaces: workerHost(frames) });
    const canvas = new Canvas().w(40).h(30);
    const a = d.window(20, 20, "A", new Box().w(120).h(80).p(8).child(canvas));
    const b = d.window(360, 40, "B");
    project(d.renderer, a.tree, frameState(false));
    project(d.renderer, b.tree, frameState(true));
    await d.settle();
    transferCanvasToWorker(canvas, 40, 30, { context: "webgl" });
    a.mounted.flush();
    await d.settle();
    await Promise.resolve();
    frames.push(grey(40, 30, 120));
    commitCanvasWorkerFrame(canvas);
    d.full();
    // A full frame samples it.
    expect([...a.tree.presentedCanvases]).toEqual([canvas.id]);
    d.age1();
    // A change in B alone: A is on screen unchanged, its canvas not sampled.
    requireFixture(b.buttons[0], "Expected first button in B").text("Uno");
    b.mounted.flush();
    const result = d.age1();
    expect(rectsOf(result.damage).length).toBeGreaterThan(0);
    const frame = (
      globalThis as { yoreOutputDamage?: { frames(): { verified?: string }[] } }
    ).yoreOutputDamage
      ?.frames()
      .at(-1);
    return { canvases: [...a.tree.presentedCanvases], verified: frame?.verified };
  };
  const off = await run(false);
  const on = await run(true);
  expect(on.verified).toBe("match");
  expect(off.canvases).toEqual([]);
  expect(on.canvases).toEqual(off.canvases);
});

test("a root drawn in one damage pass records no skip for the passes it misses", async () => {
  const d = desk(640, 420);
  const a = d.window(20, 20, "A");
  const b = d.window(400, 40, "B");
  const c = d.window(400, 240, "C");
  await d.settle();
  d.age1();
  // Two changes far apart: one pass over A, one over B; C meets neither.
  requireFixture(a.buttons[0], "Expected first button in A").text("Uno");
  requireFixture(b.buttons[0], "Expected first button in B").text("Uno");
  a.mounted.flush();
  b.mounted.flush();
  setPaintTraceEnabled(true);
  try {
    const result = d.age1();
    expect(rectsOf(result.damage).length).toBeGreaterThanOrEqual(2);
    const paints = requireFixture(
      requireFixture(
        (globalThis as { yoreSkiaPaint?: { frames(): PaintTraceFrame[] } }).yoreSkiaPaint,
        "Expected paint trace global",
      )
        .frames()
        .at(-1),
      "Expected paint trace frame",
    ).paints;
    const outcomes = (tree: SkiaTree) =>
      paints.filter((paint) => paint.root === tree.scene.rootId).map((paint) => paint.outcome);
    expect(outcomes(a.tree)).not.toContain(BLIT_SKIPPED);
    expect(outcomes(b.tree)).not.toContain(BLIT_SKIPPED);
    // Once, however many passes it missed.
    expect(outcomes(c.tree).filter((outcome) => outcome === BLIT_SKIPPED)).toHaveLength(1);
  } finally {
    setPaintTraceEnabled(false);
  }
});

test("the compose's background paint is deleted when the renderer releases its engine objects", async () => {
  const proto = kit.Paint.prototype as { setBlendMode(mode: unknown): void };
  const setBlendModeValue: unknown = Object.getOwnPropertyDescriptor(proto, "setBlendMode")?.value;
  if (typeof setBlendModeValue !== "function")
    throw new Error("Paint setBlendMode is unavailable.");
  const sources: Array<{ isDeleted(): boolean }> = [];
  proto.setBlendMode = function (this: { isDeleted(): boolean }, mode: unknown) {
    if (mode === kit.BlendMode.Src) sources.push(this);
    Reflect.apply(setBlendModeValue, this, [mode]);
  };
  try {
    const d = desk(320, 240);
    const a = d.window(20, 20, "A");
    await d.settle();
    requireFixture(a.buttons[0], "Expected first button in A").text("Uno");
    a.mounted.flush();
    d.age1();
    const alive = () => sources.filter((paint) => !paint.isDeleted());
    expect(alive().length).toBe(1);
    d.renderer.releaseEngineObjects();
    expect(alive()).toEqual([]);
    // A later frame makes it again.
    requireFixture(a.buttons[0], "Expected first button in A").text("One");
    a.mounted.flush();
    d.age1();
    expect(alive().length).toBe(1);
    d.renderer.releaseEngineObjects();
  } finally {
    proto.setBlendMode = setBlendModeValue as typeof proto.setBlendMode;
  }
});

for (const scale of [1, 1.5, 2]) {
  test(`shade redraws only the moving edge at scale ${String(scale)}`, async () => {
    const callbacks = new Set<(time: number) => void>();
    const clock: Clock = {
      t: 0,
      now() {
        return this.t;
      },
      frame(callback) {
        callbacks.add(callback);
        return () => {
          callbacks.delete(callback);
        };
      },
    };
    const d = desk(800, 600, scale, { clock });
    const stationary = d.box(
      new Box()
        .w(20)
        .h(20)
        .background(Color.rgb(50, 60, 70)),
      10,
      10,
    );
    const w = d.window(70, 60, "Shade", undefined, { width: 240, height: 280 });
    await d.settle();
    const advance = (time: number) => {
      clock.t = time;
      const pending = [...callbacks];
      callbacks.clear();
      for (const callback of pending) callback(time);
    };
    for (const collapsed of [true, false]) {
      const start = clock.t;
      w.root.applyFrameState({ collapsed });
      d.check();
      for (const elapsed of [25, 50, 75, 100, 125]) {
        advance(start + elapsed);
        const result = d.check();
        // Only the rolling tree was pinned; both clocks restore independently.
        expect(stationary.tree.pinClock(null)).toBeNull();
        expect(w.tree.pinClock(null)).toBeNull();
        const rects = rectsOf(result.damage);
        expect(area(rects)).toBeGreaterThan(0);
        expect(area(rects)).toBeLessThan(240 * 280 * scale * scale * 0.6);
        // The unchanged title bar must not be inside the moving band's damage.
        expect(rects.every((r) => r.top > 60 * scale)).toBe(true);
      }
      advance(start + 150);
      d.check();
      expect(w.tree.shade).toBeNull();
    }
    // A reversal midway through a roll still clears the old bottom shadow.
    w.root.applyFrameState({ collapsed: true });
    d.check();
    advance(clock.t + 60);
    d.check();
    w.root.applyFrameState({ collapsed: false });
    advance(clock.t + 30);
    d.check();
    // Content and position changes during shade still contribute their damage.
    w.swatch.background(Color.rgb(240, 30, 30));
    d.check();
    w.tree.left += 37;
    d.check();
  });
}
