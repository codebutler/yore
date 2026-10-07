import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Canvas } from "../../gui/internal/widgets/canvas.ts";
import { canvasSkiaSurface, claimCanvasSkia } from "../../gui/canvas-surface.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaCanvasSurface } from "./skia-canvas-surface.ts";
import { CanvasBackingCommittedError } from "./canvas-surface-contract.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

function fixture() {
  const canvas = new Canvas().backing(4, 3).w(4).h(3).pixelated();
  claimCanvasSkia(canvas);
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
    renderer,
    tree,
    mounted,
    invalidations: () => invalidations,
    frame() {
      root.flush();
      renderer.draw(tree);
      const image = surface.makeImageSnapshot();
      try {
        return Array.from(
          image.readPixels(0, 0, {
            width: 4,
            height: 3,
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

test("Skia loans an actual host-owned CanvasKit Surface and paints its presentation", async () => {
  const current = fixture();
  expect(current.tree.canvasSurfaces.size).toBe(0);
  const receipt = canvasSkiaSurface(current.canvas);
  expect(receipt.kit).toBe(kit);
  expect(receipt.current()).toBe(true);
  receipt.surface.getCanvas().clear(kit.parseColorString("#cc2244"));
  receipt.present();
  expect(current.tree.canvasSurfaces.size).toBe(1);
  expect(current.invalidations()).toBe(1);
  const frame = current.frame();
  for (let offset = 0; offset < frame.length; offset += 4)
    expect(frame.slice(offset, offset + 4)).toEqual([204, 34, 68, 255]);

  current.root.remove(current.canvas);
  await Promise.resolve();
  expect(receipt.current()).toBe(false);
  expect(current.tree.canvasSurfaces.size).toBe(0);
  expect(() => receipt.present()).toThrow("stale");
  current.dispose();
});

test("Skia Canvas resize invalidates the old raw-surface receipt and preserves new ownership", () => {
  const current = fixture();
  const old = canvasSkiaSurface(current.canvas);
  old.surface.getCanvas().clear(kit.parseColorString("#123456"));
  old.present();

  current.canvas.backing(8, 6);
  expect(old.current()).toBe(false);
  expect(() => old.present()).toThrow("stale");
  const replacement = canvasSkiaSurface(current.canvas);
  expect(replacement.current()).toBe(true);
  expect([replacement.surface.width(), replacement.surface.height()]).toEqual([8, 6]);
  current.dispose();
  expect(replacement.current()).toBe(false);
});

test("Skia Canvas reports old-generation cleanup failure as an accepted resize", () => {
  const first = {
    width: () => 4,
    height: () => 3,
    dispose: () => {
      throw new Error("old surface cleanup failed");
    },
  };
  const second = {
    width: () => 8,
    height: () => 6,
    dispose: () => {},
  };
  const surfaces = [first, second];
  const owner = new SkiaCanvasSurface(
    { MakeSurface: () => surfaces.shift() } as never,
    4,
    3,
    () => true,
    () => {},
  );
  const old = owner.receipt();

  expect(() => owner.resize(8, 6)).toThrow(CanvasBackingCommittedError);
  expect(old.current()).toBe(false);
  const current = owner.receipt();
  expect(current.current()).toBe(true);
  expect([current.surface.width(), current.surface.height()]).toEqual([8, 6]);
  owner.dispose();
});

test("unsupported commands fail without claiming a Skia Canvas surface", () => {
  const current = fixture();
  const owned = current.tree.canvasSurfaces.size;
  expect(() =>
    current.renderer.command(current.tree, {
      type: "canvas-surface",
      id: current.canvas.id,
      action: { type: "request-pointer-lock" },
    }),
  ).toThrow("does not support request-pointer-lock");
  expect(current.tree.canvasSurfaces.size).toBe(owned);
  current.dispose();
});

test("host image ingress paints directly and consumes images on replacement and retirement", async () => {
  const current = fixture();
  const source = kit.MakeSurface(8, 6)!;
  source.getCanvas().clear(kit.parseColorString("#cc2244"));
  const image = source.makeImageSnapshot();
  source.dispose();
  const canvas = current.tree.canvasSurface(current.canvas.id);
  canvas.presentImage(image);
  expect(current.invalidations()).toBe(1);
  const frame = current.frame();
  for (let offset = 0; offset < frame.length; offset += 4)
    expect(frame.slice(offset, offset + 4)).toEqual([204, 34, 68, 255]);
  let releases = 0;
  const owned = image.delete.bind(image);
  image.delete = () => {
    releases++;
    owned();
  };
  current.root.remove(current.canvas);
  await Promise.resolve();
  expect(releases).toBe(1);
  let rejectedReleases = 0;
  expect(() =>
    canvas.presentImage({
      delete() {
        rejectedReleases++;
      },
    } as never),
  ).toThrow("stale");
  expect(rejectedReleases).toBe(1);
  current.dispose();
});
