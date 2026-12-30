import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Canvas } from "../../gui/internal/widgets/canvas.ts";
import {
  blitCanvasPixels,
  canvasPicture,
  commitCanvasWorkerFrame,
  onCanvasWorkerFrameDue,
  transferCanvasToWorker,
} from "../../gui/canvas-surface.ts";
import type { UiEnvironment } from "../ui-environment.ts";
import { themePalette } from "../theme-palette.ts";
import {
  SkiaWidgetRenderer,
  type SkiaPointerLockHost,
  type SkiaWorkerSurfaces,
} from "./skia-renderer.ts";
import { SkiaText } from "./skia-text.ts";
import type { SkiaImage } from "./skia-api.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

function solid(rgba: readonly number[]): SkiaImage {
  const pixels = new Uint8Array(4 * 3 * 4);
  for (let i = 0; i < pixels.length; i += 4) pixels.set(rgba, i);
  return requireFixture(
    kit.MakeImage(
      {
        width: 4,
        height: 3,
        alphaType: kit.AlphaType.Unpremul,
        colorType: kit.ColorType.RGBA_8888,
        colorSpace: kit.ColorSpace.SRGB,
      },
      pixels,
      16,
    ),
    "skia-worker-canvas.test.ts:30: expected kit.MakeImage( { width: 4, height: 3, alphaType: kit.AlphaType.Unpremul, colorType: kit.ColorType.RGBA_8888, colorSpace: kit.ColorSpace.SRGB, }, pixel",
  );
}

function fixture(
  host?: SkiaWorkerSurfaces,
  canvas = new Canvas().w(4).h(3),
  pointerLockHost?: SkiaPointerLockHost,
  services?: UiEnvironment,
) {
  const due: number[] = [];
  onCanvasWorkerFrameDue(canvas, () => due.push(due.length));
  const root = new Box().flow("column").w(4).h(3).child(canvas);
  const surface = requireFixture(
    kit.MakeSurface(4, 3),
    "skia-worker-canvas.test.ts:51: expected kit.MakeSurface(4, 3)",
  );
  const text = new SkiaText(kit, {
    ui: new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url))).buffer,
  });
  const renderer = new SkiaWidgetRenderer();
  let invalidations = 0;
  const mounted = root.mount(
    renderer,
    {
      kit,
      surface,
      text,
      palette: themePalette("light"),
      scale: 1,
      invalidate: () => invalidations++,
      ...(host ? { workerSurfaces: host } : {}),
      ...(pointerLockHost ? { pointerLockHost } : {}),
      environment: {
        metrics: {
          viewportWidth: 4,
          viewportHeight: 3,
          containingWidth: 4,
          containingHeight: 3,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
        },
        typography: { family: "ui", size: 14 },
      },
    },
    services,
  );
  const tree = renderer.tree(root.id);
  return {
    canvas,
    root,
    tree,
    due,
    invalidations: () => invalidations,
    pixel() {
      root.flush();
      renderer.draw(tree);
      const image = surface.makeImageSnapshot();
      try {
        return Array.from(
          requireFixture(
            image.readPixels(1, 1, {
              width: 1,
              height: 1,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "skia-worker-canvas.test.ts:92: expected image.readPixels(1, 1, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, ",
          ),
        );
      } finally {
        image.delete();
      }
    },
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("Skia Canvas pointer lock follows its host and releases on unmount", () => {
  let changed = (_locked: boolean) => {};
  const exits: number[] = [];
  const host: SkiaPointerLockHost = {
    request(_id, callback) {
      changed = callback;
    },
    exit(id) {
      exits.push(id);
      changed(false);
    },
  };
  const current = fixture(undefined, new Canvas().w(4).h(3), host);
  try {
    current.canvas.requestPointerLock();
    changed(true);
    expect(current.canvas.isPointerLocked()).toBe(true);
    current.canvas.exitPointerLock();
    expect(current.canvas.isPointerLocked()).toBe(false);
    current.canvas.requestPointerLock();
    changed(true);
    current.root.remove(current.canvas);
    current.root.flush();
    expect(exits).toEqual([current.canvas.id, current.canvas.id]);
  } finally {
    current.dispose();
  }
});

test("a fixed Canvas backing gives an auto-sized Skia canvas intrinsic dimensions", () => {
  const canvas = new Canvas().backing(4, 3).w("auto").h("auto").maxW("100%").maxH("100%");
  const current = fixture(undefined, canvas);
  try {
    const data = new Uint8ClampedArray(4 * 3 * 4);
    for (let i = 0; i < data.length; i += 4) data.set([230, 180, 20, 255], i);
    blitCanvasPixels(canvas, { width: 4, height: 3, data }, 0, 0);
    expect(current.pixel()).toEqual([230, 180, 20, 255]);
  } finally {
    current.dispose();
  }
});

function fakeHost() {
  const frames: SkiaImage[] = [];
  const log: string[] = [];
  const host: SkiaWorkerSurfaces = {
    open(width, height, context) {
      if (context !== "webgl")
        throw new Error("Native worker surfaces cannot provide an OffscreenCanvas");
      log.push(`open ${String(width)}x${String(height)}`);
      return {
        transfer: { type: "canvas-worker-transfer", width, height, displayPaced: true },
        take: () => frames.shift() ?? null,
        close: () => void log.push("close"),
      };
    },
  };
  return { host, frames, log };
}

test("a drawing's pixels follow the canvas: they never size it (dense displays)", async () => {
  // A painter draws at the canvas's size times the display's density, so its
  // target is twice the canvas on a 2x display. Taken as the canvas's own size
  // it laid the canvas out twice as big, and the picture drew zoomed in about
  // its corner (Disk Usage's sunburst on iPad and at dpr 2).
  const { canvasModes } = await import("../../gui/internal/widgets/canvas.ts");
  const canvas = new Canvas().widthSizing("fill").heightSizing("fill");
  const current = fixture(undefined, canvas);
  try {
    current.root.flush();
    expect(canvas.rect()).toMatchObject({ width: 4, height: 3 });
    canvasModes(canvas).beginDrawing(8, 6);
    current.root.flush();
    expect(canvas.rect()).toMatchObject({ width: 4, height: 3 });
  } finally {
    current.dispose();
  }
});

test("a renderer without a GPU host refuses a worker transfer visibly", () => {
  const current = fixture();
  expect(() => transferCanvasToWorker(current.canvas, 4, 3, { context: "webgl" })).toThrow(
    "cannot give a worker",
  );
  current.dispose();
});

test("a GPU host still refuses a worker that needs an OffscreenCanvas", () => {
  const { host, log } = fakeHost();
  const current = fixture(host);
  expect(() => transferCanvasToWorker(current.canvas, 4, 3)).toThrow("OffscreenCanvas");
  expect(log).toEqual([]);
  current.dispose();
});

test("an asynchronously delivered browser frame repaints after the worker commit", () => {
  const frames: SkiaImage[] = [];
  let notify = () => {};
  const host: SkiaWorkerSurfaces = {
    open(width, height, context, onFrame) {
      expect(context).toBe("offscreen");
      notify = onFrame;
      return {
        transfer: { type: "canvas-worker-transfer", width, height, displayPaced: true },
        take: () => frames.shift() ?? null,
        close: () => {},
      };
    },
  };
  const current = fixture(host);
  try {
    transferCanvasToWorker(current.canvas, 4, 3);
    commitCanvasWorkerFrame(current.canvas);
    current.pixel(); // The worker's commit can beat its image transfer.
    frames.push(solid([35, 140, 220, 255]));
    const before = current.invalidations();
    notify();
    expect(current.invalidations()).toBe(before + 1);
    expect(current.pixel()).toEqual([35, 140, 220, 255]);
  } finally {
    current.dispose();
  }
});

test("worker frames present on commit and the frame callback follows presentation", async () => {
  const { host, frames, log } = fakeHost();
  const current = fixture(host);
  const transfer = transferCanvasToWorker(current.canvas, 4, 3, { context: "webgl" });
  expect(transfer.displayPaced).toBe(true);
  expect(log).toEqual(["open 4x3"]);

  frames.push(solid([200, 20, 40, 255]));
  const before = current.invalidations();
  commitCanvasWorkerFrame(current.canvas);
  expect(current.invalidations()).toBe(before + 1);
  // The callback waits for a frame that actually draws the canvas.
  await Promise.resolve();
  expect(current.due).toEqual([]);
  expect(current.pixel()).toEqual([200, 20, 40, 255]);
  await Promise.resolve();
  expect(current.due).toEqual([0]);

  // One callback per presented frame, however many commits landed in it.
  frames.push(solid([0, 0, 255, 255]), solid([0, 255, 0, 255]));
  commitCanvasWorkerFrame(current.canvas);
  commitCanvasWorkerFrame(current.canvas);
  expect(current.pixel()).toEqual([0, 255, 0, 255]);
  await Promise.resolve();
  expect(current.due).toEqual([0, 1]);

  // A commit with nothing new keeps the picture and still paces the worker.
  commitCanvasWorkerFrame(current.canvas);
  expect(current.pixel()).toEqual([0, 255, 0, 255]);
  await Promise.resolve();
  expect(current.due).toEqual([0, 1, 2]);

  // Nobody shows the tree: the callback is owed, so the worker parks, and it
  // is delivered by the first frame that draws the tree again.
  current.tree.visible = false;
  commitCanvasWorkerFrame(current.canvas);
  current.pixel();
  await Promise.resolve();
  expect(current.due).toEqual([0, 1, 2]);
  current.tree.visible = true;
  current.pixel();
  await Promise.resolve();
  expect(current.due).toEqual([0, 1, 2, 3]);

  // Unmounting the canvas closes the lease and drops the frame on screen.
  current.root.remove(current.canvas);
  current.root.flush();
  await Promise.resolve();
  expect(log).toEqual(["open 4x3", "close"]);
  expect(current.tree.workerCanvases.size).toBe(0);
  current.dispose();
});

test("disposing the tree closes an open worker lease exactly once", () => {
  const { host, log } = fakeHost();
  const current = fixture(host);
  transferCanvasToWorker(current.canvas, 4, 3, { context: "webgl" });
  current.dispose();
  expect(log).toEqual(["open 4x3", "close"]);
});

test("the Skia renderer reports a watched widget's size when it first lays out and on change", async () => {
  const current = fixture();
  const sizes: Array<[number, number]> = [];
  current.canvas.onResize(({ width, height }) => void sizes.push([width, height]));
  current.root.flush();
  current.pixel();
  await Promise.resolve();
  expect(sizes).toEqual([[4, 3]]);
  // A flush that changes nothing reports nothing.
  current.pixel();
  await Promise.resolve();
  expect(sizes).toEqual([[4, 3]]);
  current.canvas.w(2).h(2);
  current.pixel();
  await Promise.resolve();
  expect(sizes).toEqual([
    [4, 3],
    [2, 2],
  ]);
  current.dispose();
});

test("command streams commit once and get a callback only after their tree is presented", async () => {
  const { canvasModes } = await import("../../gui/internal/widgets/canvas.ts");
  const current = fixture();
  const mode = canvasModes(current.canvas);
  const frameSurface = current.tree.target.surface;
  let painting = false;
  Object.defineProperty(current.tree.target, "surface", {
    get() {
      if (!painting) throw new Error("surface is only available during painting");
      return frameSurface;
    },
  });
  try {
    expect(mode.beginDrawing(4, 3)).toEqual({ type: "drawing-command-stream", displayPaced: true });
    mode.drawingPicture({
      frame: 1,
      size: { width: 4, height: 3, density: 1 },
      appearance: { colorScheme: "light", palette: themePalette("light") },
      picture: [{ op: "clear", args: ["#ff3300"] }],
    });
    mode.workerFrameCommitted();
    expect(current.due).toHaveLength(0);
    painting = true;
    expect(current.pixel()).toEqual([255, 51, 0, 255]);
    await Promise.resolve();
    expect(current.due).toHaveLength(1);
    current.pixel();
    await Promise.resolve();
    expect(current.due).toHaveLength(1);
    current.tree.visible = false;
    mode.workerFrameCommitted();
    current.pixel();
    await Promise.resolve();
    expect(current.due).toHaveLength(1);
    current.tree.visible = true;
    current.pixel();
    await Promise.resolve();
    expect(current.due).toHaveLength(2);
  } finally {
    current.dispose();
  }
});

test("command streams cache persistent layers across frames and replay queued layer chunks", async () => {
  const { canvasModes } = await import("../../gui/internal/widgets/canvas.ts");
  const current = fixture();
  const mode = canvasModes(current.canvas);
  const paintSpec = (color: string) => ({
    fill: true,
    color,
    width: 0,
    cap: "butt" as const,
    join: "miter" as const,
    miterLimit: 4,
    alpha: 1,
    blend: "sourceOver" as const,
    antialias: false,
    shader: null,
    effect: null,
    filter: null,
  });
  const pixelAt = (x: number, y: number) => {
    current.pixel();
    const image = current.tree.target.surface.makeImageSnapshot();
    try {
      return Array.from(
        requireFixture(
          image.readPixels(x, y, {
            width: 1,
            height: 1,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "expected pixel",
        ),
      );
    } finally {
      image.delete();
    }
  };
  const appearance = { colorScheme: "light" as const, palette: themePalette("light") };
  const size = { width: 4, height: 3, density: 1 };
  try {
    mode.beginDrawing(4, 3);
    // Frame 1 creates an offscreen green layer and blits it.
    mode.drawingPicture({
      frame: 1,
      size,
      appearance,
      picture: [
        { op: "clear", args: [null] },
        { op: "beginLayer", args: ["bg", 0, 0, 4, 3] },
        { op: "drawRect", args: [0, 0, 4, 3, paintSpec("#00ff00")] },
        { op: "endLayer", args: [] },
        { op: "drawLayer", args: ["bg", 0, 0] },
      ],
    });
    mode.workerFrameCommitted();
    expect(current.pixel()).toEqual([0, 255, 0, 255]);

    // Frame 2 blits only the cached layer across presentation.
    mode.drawingPicture({
      frame: 2,
      size,
      appearance,
      picture: [
        { op: "clear", args: [null] },
        { op: "drawLayer", args: ["bg", 0, 0] },
      ],
    });
    mode.workerFrameCommitted();
    expect(current.pixel()).toEqual([0, 255, 0, 255]);

    // Superseded frames with layer mutations queue in order before presentation:
    // frame 3 starts a new layer with a red left half, frame 4 appends a blue
    // right half, frame 5 blits the finished layer — all before presentation.
    mode.drawingPicture({
      frame: 3,
      size,
      appearance,
      picture: [
        { op: "clear", args: [null] },
        { op: "beginLayer", args: ["fg", 0, 0, 4, 3] },
        { op: "drawRect", args: [0, 0, 2, 3, paintSpec("#ff0000")] },
        { op: "endLayer", args: [] },
      ],
    });
    mode.drawingPicture({
      frame: 4,
      size,
      appearance,
      picture: [
        { op: "clear", args: [null] },
        { op: "beginLayer", args: ["fg", 0, 0, 4, 3] },
        { op: "drawRect", args: [2, 0, 2, 3, paintSpec("#0000ff")] },
        { op: "endLayer", args: [] },
      ],
    });
    mode.drawingPicture({
      frame: 5,
      size,
      appearance,
      picture: [
        { op: "clear", args: [null] },
        { op: "drawLayer", args: ["fg", 0, 0] },
      ],
    });
    mode.workerFrameCommitted();
    expect(pixelAt(0, 1)).toEqual([255, 0, 0, 255]);
    expect(pixelAt(3, 1)).toEqual([0, 0, 255, 255]);

    // Non-layer frames coalesce normally and size changes clear queued prior layers.
    mode.drawingPicture({
      frame: 6,
      size,
      appearance,
      picture: [{ op: "clear", args: ["#112233"] }],
    });
    mode.drawingPicture({
      frame: 7,
      size,
      appearance,
      picture: [{ op: "clear", args: ["#445566"] }],
    });
    expect(current.pixel()).toEqual([0x44, 0x55, 0x66, 255]);

    mode.drawingPicture({
      frame: 8,
      size: { width: 4, height: 3, density: 2 },
      appearance,
      picture: [
        { op: "clear", args: ["#778899"] },
        { op: "drawLayer", args: ["fg", 0, 0] },
      ],
    });
    // Old layer is gone after density change; clear color remains visible.
    expect(current.pixel()).toEqual([0x77, 0x88, 0x99, 255]);
  } finally {
    current.dispose();
  }
});

test("a painter-capable host leases the drawing thread a surface instead of a command stream", async () => {
  const { canvasModes } = await import("../../gui/internal/widgets/canvas.ts");
  const frames: SkiaImage[] = [];
  const log: string[] = [];
  let notify = () => {};
  const host: SkiaWorkerSurfaces = {
    painterSurfaces: true,
    open(width, height, context, onFrame) {
      log.push(`open ${String(width)}x${String(height)} ${context}`);
      notify = onFrame;
      return {
        transfer: { type: "canvas-worker-transfer", width, height, displayPaced: true },
        take: () => frames.shift() ?? null,
        close: () => void log.push("close"),
      };
    },
  };
  const current = fixture(host);
  const mode = canvasModes(current.canvas);
  try {
    expect(mode.beginDrawing(4, 3)).toEqual({
      type: "canvas-worker-transfer",
      width: 4,
      height: 3,
      displayPaced: true,
    });
    expect(log).toEqual(["open 4x3 offscreen"]);
    expect(current.tree.drawingCanvases.size).toBe(0);
    // The thread commits its frame; its snapshot can arrive after.
    mode.workerFrameCommitted();
    current.pixel();
    frames.push(solid([35, 140, 220, 255]));
    notify();
    expect(current.pixel()).toEqual([35, 140, 220, 255]);
    await Promise.resolve();
    expect(current.due.length).toBeGreaterThan(0);
    current.root.remove(current.canvas);
    current.root.flush();
    expect(log).toEqual(["open 4x3 offscreen", "close"]);
  } finally {
    current.dispose();
  }
});

for (const transport of ["stream", "lease"] as const) {
  test(`a picture is claimed anew when its canvas changes roots, whichever let go of it (${transport})`, async () => {
    const { canvasPainting } = await import("../../gui/internal/widgets/canvas.ts");
    const { providePictureThread } = await import("../../gui/internal/picture-thread.ts");
    const { pictureReplayThread } = await import("../drawing/picture-replay.ts");
    const { screenlessEnvironment } = await import("../../gui/internal/sandbox-environment.ts");
    const log: string[] = [];
    const host: SkiaWorkerSurfaces = {
      painterSurfaces: transport === "lease",
      open(width, height) {
        log.push(`open ${String(width)}x${String(height)}`);
        return {
          transfer: { type: "canvas-worker-transfer", width, height, displayPaced: true },
          take: () => null,
          close: () => void log.push("close"),
        };
      },
    };
    const { environment, scheduler } = screenlessEnvironment();
    const settle = async () => {
      for (let i = 0; i < 3; i++) {
        await Promise.resolve();
        scheduler.advance(0);
      }
    };
    const replay = pictureReplayThread();
    let next = 0;
    const shown: string[] = [];
    const release = providePictureThread(
      transport === "stream"
        ? replay
        : {
            attach: () => ++next,
            resize: () => {},
            appearance: () => {},
            picture: (surface) => shown.push(`picture ${String(surface)}`),
            detach: (surface) => shown.push(`detach ${String(surface)}`),
          },
    );
    const current = twoRoots(host, environment);
    const { canvas, a, b } = current;
    try {
      canvasPicture(canvas, [{ op: "clear", args: ["#ff3300"] }]);
      canvasPainting(canvas).resized(4, 3);
      if (transport === "stream") expect(a.pixel()).toEqual([255, 51, 0, 255]);

      // Taken out, the batch goes, and into another root, all in one turn.
      a.root.remove(canvas);
      a.root.flush();
      b.root.child(canvas);
      b.root.flush();
      await settle();
      if (transport === "stream") expect(b.pixel()).toEqual([255, 51, 0, 255]);
      else expect(shown.splice(0)).toEqual(["picture 1", "detach 1", "picture 2"]);

      // Its whole root unmounted and mounted again in one turn.
      b.mounted.unmount();
      const again = current.mount(b.root);
      again.root.flush();
      await settle();
      if (transport === "stream") expect(again.pixel()).toEqual([255, 51, 0, 255]);
      else {
        expect(shown.splice(0)).toEqual(["detach 2", "picture 3"]);
        // Every surface let go of is closed: none is left leased.
        expect(log.splice(0)).toEqual(["open 4x3", "close", "open 4x3", "close", "open 4x3"]);
      }

      // Unmounted, and put into another root in one turn: Skia holds an
      // unmounted root's canvases a moment for whoever takes them.
      again.mounted.unmount();
      a.root.child(b.root);
      a.root.flush();
      await settle();
      if (transport === "stream") expect(a.pixel()).toEqual([255, 51, 0, 255]);
      else {
        expect(shown.splice(0)).toEqual(["detach 3", "picture 4"]);
        expect(log).toEqual(["close", "open 4x3"]);
      }
    } finally {
      current.dispose();
      environment.dispose();
      release();
    }
  });
}

test("a picture on a command stream shows again when its canvas is put back", async () => {
  const { canvasPainting } = await import("../../gui/internal/widgets/canvas.ts");
  const { providePictureThread } = await import("../../gui/internal/picture-thread.ts");
  const { pictureReplayThread } = await import("../drawing/picture-replay.ts");
  const { screenlessEnvironment } = await import("../../gui/internal/sandbox-environment.ts");
  const release = providePictureThread(pictureReplayThread());
  const { environment, scheduler } = screenlessEnvironment();
  const current = fixture(undefined, undefined, undefined, environment);
  const settle = async () => {
    await Promise.resolve();
    scheduler.advance(0);
    await Promise.resolve();
  };
  const show = (color: string) => {
    canvasPicture(current.canvas, [{ op: "clear", args: [color] }]);
  };
  try {
    show("#ff3300");
    canvasPainting(current.canvas).resized(4, 3);
    expect(current.pixel()).toEqual([255, 51, 0, 255]);

    current.root.remove(current.canvas);
    await settle();
    expect(current.tree.drawingCanvases.size).toBe(0);
    current.root.child(current.canvas);
    await settle();
    expect(current.pixel()).toEqual([255, 51, 0, 255]);
    show("#00ff00");
    expect(current.pixel()).toEqual([0, 255, 0, 255]);
  } finally {
    current.dispose();
    environment.dispose();
    release();
  }
});

for (const transport of ["stream", "webgl"] as const) {
  test(`${transport} callbacks wait for the individual canvas to escape hiding and clipping`, async () => {
    const { canvasModes } = await import("../../gui/internal/widgets/canvas.ts");
    const { host, frames } = fakeHost();
    const current = fixture(transport === "webgl" ? host : undefined);
    const mode = canvasModes(current.canvas);
    try {
      if (transport === "stream") {
        mode.beginDrawing(4, 3);
        mode.drawingPicture({
          frame: 1,
          size: { width: 4, height: 3, density: 1 },
          appearance: { colorScheme: "light", palette: themePalette("light") },
          picture: [{ op: "clear", args: ["#ff3300"] }],
        });
      } else {
        transferCanvasToWorker(current.canvas, 4, 3, { context: "webgl" });
        frames.push(solid([255, 51, 0, 255]));
      }
      current.canvas.hidden();
      mode.workerFrameCommitted();
      for (let i = 0; i < 3; i++) {
        current.pixel();
        await Promise.resolve();
        expect(current.due).toHaveLength(0);
      }
      current.canvas.hidden(false);
      current.pixel();
      await Promise.resolve();
      expect(current.due).toHaveLength(1);

      current.root.w(2).clip();
      current.canvas.absolute().left(3).top(0);
      mode.workerFrameCommitted();
      current.pixel();
      await Promise.resolve();
      expect(current.due).toHaveLength(1);
      current.canvas.left(0);
      current.pixel();
      await Promise.resolve();
      expect(current.due).toHaveLength(2);

      current.canvas.visibility("hidden");
      mode.workerFrameCommitted();
      current.pixel();
      await Promise.resolve();
      expect(current.due).toHaveLength(2);
      current.canvas.visibility("visible");
      current.pixel();
      await Promise.resolve();
      expect(current.due).toHaveLength(3);
    } finally {
      current.dispose();
    }
  });
}

test("RGBA blits retain untouched pixels, replace transparent pixels and scale nearest", async () => {
  const { canvasBlitTarget } = await import("../../gui/canvas-surface.ts");
  const current = fixture();
  current.canvas.backing(4, 3).pixelated();
  const target = canvasBlitTarget(current.canvas);
  const imagePixel = (x: number, y: number) => {
    const image = requireFixture(
      current.tree.canvasSurfaces.get(current.canvas.id),
      "skia-worker-canvas.test.ts:450: expected current.tree.canvasSurfaces.get(current.canvas.id)",
    ).image() as ReturnType<typeof kit.MakeImage>;
    return Array.from(
      requireFixture(
        requireFixture(image, "skia-worker-canvas.test.ts:454: expected image").readPixels(x, y, {
          width: 1,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-worker-canvas.test.ts:454: expected image!.readPixels(x, y, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB,",
      ),
    );
  };
  try {
    const data = new Uint8ClampedArray(4 * 3 * 4);
    for (let i = 0; i < data.length; i += 4) data.set([255, 0, 0, 255], i);
    target.blitPixels({ width: 4, height: 3, data }, 0, 0);
    const update = new Uint8ClampedArray(data.length);
    update.set([0, 255, 0, 255], 4);
    target.blitPixels({ width: 4, height: 3, data: update }, 0, 0, [1, 0, 1, 2]);
    expect(imagePixel(0, 0)).toEqual([255, 0, 0, 255]);
    expect(imagePixel(1, 0)).toEqual([0, 255, 0, 255]);
    expect(imagePixel(1, 1)[3]).toBe(0);
    target.blitPixels({ width: 4, height: 3, data }, 0, 0, [2, 2, -1, -2]);
    expect(imagePixel(1, 0)).toEqual([255, 0, 0, 255]);
    expect(imagePixel(1, 1)).toEqual([255, 0, 0, 255]);
    target.blitPixels(
      { width: 1, height: 1, data: new Uint8ClampedArray([0, 0, 255, 255]) },
      0,
      0,
      undefined,
      { width: 4, height: 3 },
    );
    expect(current.pixel()).toEqual([0, 0, 255, 255]);
  } finally {
    current.dispose();
  }
});

/** Two roots on one renderer: a window and, say, a full-screen overlay. */
function twoRoots(host: SkiaWorkerSurfaces, services?: UiEnvironment) {
  const renderer = new SkiaWidgetRenderer();
  const text = new SkiaText(kit, {
    ui: new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url))).buffer,
  });
  const surfaces: ReturnType<typeof kit.MakeSurface>[] = [];
  const mount = (root: Box) => {
    const surface = requireFixture(
      kit.MakeSurface(4, 3),
      "skia-worker-canvas.test.ts:497: expected kit.MakeSurface(4, 3)",
    );
    surfaces.push(surface);
    const mounted = root.mount(
      renderer,
      {
        kit,
        surface,
        text,
        palette: themePalette("light"),
        scale: 1,
        invalidate: () => {},
        workerSurfaces: host,
        environment: {
          metrics: {
            viewportWidth: 4,
            viewportHeight: 3,
            containingWidth: 4,
            containingHeight: 3,
            fontSize: 14,
            characterWidth: 7,
            safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
          },
          typography: { family: "ui", size: 14 },
        },
      },
      services,
    );
    const tree = renderer.tree(root.id);
    return {
      root,
      tree,
      mounted,
      pixel() {
        root.flush();
        renderer.draw(tree);
        const image = surface.makeImageSnapshot();
        try {
          return Array.from(
            requireFixture(
              image.readPixels(1, 1, {
                width: 1,
                height: 1,
                colorType: kit.ColorType.RGBA_8888,
                alphaType: kit.AlphaType.Unpremul,
                colorSpace: kit.ColorSpace.SRGB,
              }),
              "skia-worker-canvas.test.ts:531: expected image.readPixels(1, 1, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, ",
            ),
          );
        } finally {
          image.delete();
        }
      },
    };
  };
  const canvas = new Canvas().w(4).h(3);
  const due: number[] = [];
  onCanvasWorkerFrameDue(canvas, () => due.push(due.length));
  const a = mount(new Box().flow("column").w(4).h(3).child(canvas));
  const b = mount(new Box().flow("column").w(4).h(3));
  return {
    canvas,
    due,
    a,
    b,
    renderer,
    mount,
    dispose() {
      // A test that unmounted a tree behind its kernel leaves it unflushable.
      for (const root of [a, b]) {
        try {
          root.mounted.dispose();
        } catch {
          // Its renderer tree is already gone.
        }
      }
      text.dispose();
      for (const surface of surfaces) surface?.dispose();
    },
  };
}

for (const order of ["new root first", "old root first"] as const) {
  test(`a worker canvas moved to another root keeps its lease (${order})`, async () => {
    const { host, frames, log } = fakeHost();
    const current = twoRoots(host);
    try {
      transferCanvasToWorker(current.canvas, 4, 3, { context: "webgl" });
      frames.push(solid([200, 20, 40, 255]));
      commitCanvasWorkerFrame(current.canvas);
      expect(current.a.pixel()).toEqual([200, 20, 40, 255]);
      await Promise.resolve();
      expect(current.due).toEqual([0]);

      current.b.root.child(current.canvas);
      if (order === "new root first") {
        current.b.root.flush();
        current.a.root.flush();
      } else {
        current.a.root.flush();
        current.b.root.flush();
      }
      await Promise.resolve();
      await Promise.resolve();
      expect(log).toEqual(["open 4x3"]);
      expect(current.a.tree.workerCanvases.size).toBe(0);
      expect(current.b.tree.workerCanvases.size).toBe(1);
      // The frame on screen came along, and new frames present in the new root.
      expect(current.b.pixel()).toEqual([200, 20, 40, 255]);
      frames.push(solid([0, 255, 0, 255]));
      commitCanvasWorkerFrame(current.canvas);
      expect(current.b.pixel()).toEqual([0, 255, 0, 255]);
      await Promise.resolve();
      expect(current.due).toEqual([0, 1]);

      // And back again.
      current.a.root.child(current.canvas);
      current.a.root.flush();
      current.b.root.flush();
      await Promise.resolve();
      frames.push(solid([0, 0, 255, 255]));
      commitCanvasWorkerFrame(current.canvas);
      expect(current.a.pixel()).toEqual([0, 0, 255, 255]);
      await Promise.resolve();
      expect(current.due).toEqual([0, 1, 2]);
      expect(log).toEqual(["open 4x3"]);

      // A canvas that is only released, not adopted, still closes its lease.
      current.a.root.remove(current.canvas);
      current.a.root.flush();
      await Promise.resolve();
      await Promise.resolve();
      expect(log).toEqual(["open 4x3", "close"]);
    } finally {
      current.dispose();
    }
  });
}

test("a command-stream canvas moved to another root keeps streaming there", async () => {
  const { canvasModes } = await import("../../gui/internal/widgets/canvas.ts");
  const { host } = fakeHost();
  const current = twoRoots(host);
  const mode = canvasModes(current.canvas);
  const picture = (color: string, frame: number) => {
    mode.drawingPicture({
      frame,
      size: { width: 4, height: 3, density: 1 },
      appearance: { colorScheme: "light", palette: themePalette("light") },
      picture: [{ op: "clear", args: [color] }],
    });
  };
  try {
    mode.beginDrawing(4, 3);
    picture("#ff3300", 1);
    mode.workerFrameCommitted();
    expect(current.a.pixel()).toEqual([255, 51, 0, 255]);
    await Promise.resolve();
    expect(current.due).toHaveLength(1);

    current.b.root.child(current.canvas);
    current.b.root.flush();
    current.a.root.flush();
    await Promise.resolve();
    expect(current.b.tree.drawingCanvases.size).toBe(1);
    expect(current.a.tree.drawingCanvases.size).toBe(0);
    picture("#00ff00", 2);
    mode.workerFrameCommitted();
    expect(current.b.pixel()).toEqual([0, 255, 0, 255]);
    await Promise.resolve();
    expect(current.due).toHaveLength(2);
  } finally {
    current.dispose();
  }
});

test("a command-stream canvas moved to another root shows a change of a part of it there", async () => {
  const { canvasModes } = await import("../../gui/internal/widgets/canvas.ts");
  const { host } = fakeHost();
  const current = twoRoots(host);
  const mode = canvasModes(current.canvas);
  const paint = (color: string) => ({
    color,
    alpha: 1,
    mode: "fill" as const,
    strokeWidth: 1,
    cap: "butt" as const,
    join: "miter" as const,
    miter: 4,
    antialias: false,
    blend: "sourceOver" as const,
    shader: null,
    pathEffect: null,
    maskFilter: null,
    imageFilter: null,
  });
  // The same background each time, and another rectangle on it.
  const picture = (color: string, frame: number) => {
    mode.drawingPicture({
      frame,
      size: { width: 4, height: 3, density: 1 },
      appearance: { colorScheme: "light", palette: themePalette("light") },
      picture: [
        { op: "clear", args: ["#ff3300"] },
        { op: "drawRect", args: [0, 0, 4, 3, paint(color)] },
      ],
    });
    mode.workerFrameCommitted();
  };
  try {
    mode.beginDrawing(4, 3);
    picture("#0000ff", 1);
    expect(current.a.pixel()).toEqual([0, 0, 255, 255]);
    current.b.root.child(current.canvas);
    current.b.root.flush();
    current.a.root.flush();
    await Promise.resolve();
    // What it showed goes with it.
    expect(current.b.pixel()).toEqual([0, 0, 255, 255]);
    picture("#00ff00", 2);
    expect(current.b.pixel()).toEqual([0, 255, 0, 255]);
    picture("#0000ff", 3);
    expect(current.b.pixel()).toEqual([0, 0, 255, 255]);
  } finally {
    current.dispose();
  }
});

test("a worker canvas taken back by its first root survives the second root's disposal", async () => {
  // A full-screen overlay closing: the canvas returns to the window's root,
  // which flushes, and then the overlay's root is disposed.
  const { host, frames, log } = fakeHost();
  const current = twoRoots(host);
  try {
    transferCanvasToWorker(current.canvas, 4, 3, { context: "webgl" });
    current.b.root.child(current.canvas);
    current.b.root.flush();
    current.a.root.flush();
    current.a.root.child(current.canvas);
    current.a.root.flush();
    current.b.mounted.dispose();
    await Promise.resolve();
    await Promise.resolve();
    expect(log).toEqual(["open 4x3"]);
    frames.push(solid([0, 0, 255, 255]));
    commitCanvasWorkerFrame(current.canvas);
    expect(current.a.pixel()).toEqual([0, 0, 255, 255]);
    await Promise.resolve();
    expect(current.due).toEqual([0]);
  } finally {
    current.dispose();
  }
});

test("a worker canvas taken back by its first root survives the second root's disposal before the first flushes", async () => {
  const { host, frames, log } = fakeHost();
  const current = twoRoots(host);
  try {
    transferCanvasToWorker(current.canvas, 4, 3, { context: "webgl" });
    current.b.root.child(current.canvas);
    current.b.root.flush();
    current.a.root.flush();
    // Back to A, but B goes away before A has flushed the move.
    // (The kernel flushes a root before unmounting it, which hands the canvas
    // off through its release; a host may also unmount the tree directly.)
    current.a.root.child(current.canvas);
    current.renderer.unmount(current.b.tree);
    current.a.root.flush();
    // b's kernel still holds the release it never got to apply.
    try {
      current.b.mounted.dispose();
    } catch {
      // Its renderer tree is already gone.
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(log).toEqual(["open 4x3"]);
    expect(current.a.tree.workerCanvases.size).toBe(1);
    frames.push(solid([0, 0, 255, 255]));
    commitCanvasWorkerFrame(current.canvas);
    expect(current.a.pixel()).toEqual([0, 0, 255, 255]);
    await Promise.resolve();
    expect(current.due).toEqual([0]);
  } finally {
    current.dispose();
  }
});

test("a worker canvas nobody adopts from an unmounted root is still closed", async () => {
  const { host, log } = fakeHost();
  const current = twoRoots(host);
  try {
    transferCanvasToWorker(current.canvas, 4, 3, { context: "webgl" });
    // The tree goes with the canvas still in it: parked, then closed.
    current.renderer.unmount(current.a.tree);
    expect(log).toEqual(["open 4x3"]);
    await Promise.resolve();
    expect(log).toEqual(["open 4x3", "close"]);
    expect(current.b.tree.workerCanvases.size).toBe(0);
    current.b.root.flush();
    await Promise.resolve();
    expect(log).toEqual(["open 4x3", "close"]);
  } finally {
    current.dispose();
  }
});

for (const scale of [1.25, 1.5])
  test(`a picture as large as its box is shown pixel for pixel at ${String(scale * 100)} %`, () => {
    // One the size a program draws for a box of 18 by 13, each pixel its own.
    const width = Math.round(18 * scale),
      height = Math.round(13 * scale);
    const pixels = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++)
      pixels.set([(i % width) * 8, Math.floor(i / width) * 8, 77, 255], i * 4);
    const info = {
      width,
      height,
      alphaType: kit.AlphaType.Unpremul,
      colorType: kit.ColorType.RGBA_8888,
      colorSpace: kit.ColorSpace.SRGB,
    };
    const size = 60;
    for (const at of [0, 1, 2, 3, 5, 10]) {
      const frames = [requireFixture(kit.MakeImage(info, pixels, width * 4), "a picture")];
      const canvas = new Canvas().w(18).h(13);
      const inner = new Box().absolute().left(at).top(at).w(18).h(13).child(canvas);
      const root = new Box().w(48).h(48).child(inner);
      const surface = requireFixture(kit.MakeSurface(size, size), "a surface");
      const text = new SkiaText(kit, {});
      const renderer = new SkiaWidgetRenderer();
      const mounted = root.mount(renderer, {
        kit,
        surface,
        text,
        palette: themePalette("light"),
        scale,
        workerSurfaces: {
          open: (w, h) => ({
            transfer: {
              type: "canvas-worker-transfer",
              width: w,
              height: h,
              displayPaced: true,
            },
            take: () => frames.shift() ?? null,
            close() {},
          }),
        },
        environment: {
          metrics: {
            viewportWidth: 48,
            viewportHeight: 48,
            containingWidth: 48,
            containingHeight: 48,
            fontSize: 14,
            characterWidth: 7,
            safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
          },
          typography: { family: "ui", size: 14 },
        },
      });
      try {
        transferCanvasToWorker(canvas, 18, 13);
        commitCanvasWorkerFrame(canvas);
        renderer.draw(renderer.tree(root.id));
        const shown = surface.makeImageSnapshot();
        const corner = Math.round(at * scale + 1e-3);
        const read = requireFixture(shown.readPixels(corner, corner, info), "pixels");
        shown.delete();
        expect(Buffer.from(read.buffer, read.byteOffset, read.byteLength).equals(pixels)).toBe(
          true,
        );
      } finally {
        mounted.dispose();
        text.dispose();
        surface.dispose();
      }
    }
  });
