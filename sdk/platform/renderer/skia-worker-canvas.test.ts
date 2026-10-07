import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Canvas } from "../../gui/internal/widgets/canvas.ts";
import {
  commitCanvasWorkerFrame,
  onCanvasWorkerFrameDue,
  transferCanvasToWorker,
} from "../../gui/canvas-surface.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaWidgetRenderer, type SkiaWorkerSurfaces } from "./skia-renderer.ts";
import { SkiaText } from "./skia-text.ts";
import type { SkiaImage } from "./skia-api.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

function solid(rgba: readonly number[]): SkiaImage {
  const pixels = new Uint8Array(4 * 3 * 4);
  for (let i = 0; i < pixels.length; i += 4) pixels.set(rgba, i);
  return kit.MakeImage(
    {
      width: 4,
      height: 3,
      alphaType: kit.AlphaType.Unpremul,
      colorType: kit.ColorType.RGBA_8888,
      colorSpace: kit.ColorSpace.SRGB,
    },
    pixels,
    16,
  )!;
}

function fixture(host?: SkiaWorkerSurfaces) {
  const canvas = new Canvas().w(4).h(3);
  const due: number[] = [];
  onCanvasWorkerFrameDue(canvas, () => due.push(due.length));
  const root = new Box().flow("column").w(4).h(3).child(canvas);
  const surface = kit.MakeSurface(4, 3)!;
  const text = new SkiaText(kit, {
    ui: new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url))).buffer,
  });
  const renderer = new SkiaWidgetRenderer();
  let invalidations = 0;
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    invalidate: () => invalidations++,
    ...(host ? { workerSurfaces: host } : {}),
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
  });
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
          image.readPixels(1, 1, {
            width: 1,
            height: 1,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          })!,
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

function fakeHost() {
  const frames: SkiaImage[] = [];
  const log: string[] = [];
  const host: SkiaWorkerSurfaces = {
    open(width, height) {
      log.push(`open ${width}x${height}`);
      return {
        transfer: { type: "canvas-worker-transfer", width, height, displayPaced: true },
        take: () => frames.shift() ?? null,
        close: () => void log.push("close"),
      };
    },
  };
  return { host, frames, log };
}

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
