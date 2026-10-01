import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Column } from "../../gui/internal/widgets/column.ts";
import { Canvas } from "../../gui/internal/widgets/canvas.ts";
import {
  canvasClientBox,
  fitCanvasBacking,
  canvasMeasureText,
  canvasScene,
  canvasSkiaSurface,
  claimCanvasSkia,
} from "../../gui/canvas-surface.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaCanvasSurface } from "./skia-canvas-surface.ts";
import { CanvasBackingCommittedError } from "./canvas-surface-contract.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

function fixture(profile: "skia" | "scene" = "skia") {
  const canvas = new Canvas().backing(4, 3).w(4).h(3).pixelated();
  if (profile === "skia") claimCanvasSkia(canvas);
  else canvasScene(canvas, [], 4, 3);
  const root = new Column().w(4).h(3).child(canvas);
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

test("scene Canvas admission, presentation and measurement use the existing widget contract", () => {
  const current = fixture("scene");
  try {
    const empty = current.frame();
    canvasScene(
      current.canvas,
      [
        {
          type: "rectangle",
          origin: [0, 0],
          size: [4, 3],
          fill: { rgb: [204, 34, 68], opacity: 1 },
        },
      ],
      4,
      3,
    );
    const frame = current.frame();
    for (let offset = 0; offset < frame.length; offset += 4)
      expect(frame.slice(offset, offset + 4)).toEqual([204, 34, 68, 255]);
    expect(canvasClientBox(current.canvas)).toEqual({ width: 4, height: 3, dpr: 1 });
    expect(fitCanvasBacking(current.canvas)).toEqual({ width: 4, height: 3, dpr: 1 });
    expect(canvasMeasureText(current.canvas, "AB", 10)).toBe(8);
    expect(current.tree.canvasSurfaces.size).toBe(0);
    expect(() => canvasSkiaSurface(current.canvas)).toThrow("already claimed (scene, not skia)");
    canvasScene(current.canvas, [], 4, 3);
    expect(current.frame()).toEqual(empty);
  } finally {
    current.dispose();
  }
});

test("invalid scene updates reject before replacing accepted retained content", () => {
  const current = fixture("scene");
  try {
    canvasScene(
      current.canvas,
      [{ type: "rectangle", origin: [0, 0], size: [4, 3], fill: { rgb: [255, 0, 0], opacity: 1 } }],
      4,
      3,
    );
    const before = current.frame();
    expect(() =>
      current.renderer.apply(current.tree, [
        {
          type: "content",
          id: current.canvas.id,
          changes: { canvasScene: { width: 0, height: 3, primitives: [] } },
        },
      ]),
    ).toThrow("canvas-surface");
    expect(current.frame()).toEqual(before);
  } finally {
    current.dispose();
  }
});

test("scene measurement resolves inherited Canvas letter spacing at the element font size", () => {
  const f = fixture("scene");
  try {
    f.root.size(20).letterSpacing(0.1);
    f.root.flush();
    expect(canvasMeasureText(f.canvas, " A  B ", 10)).toBeCloseTo(36, 3);
    f.canvas.letterSpacing(0);
    f.root.flush();
    expect(canvasMeasureText(f.canvas, " A  B ", 10)).toBeCloseTo(24, 3);
  } finally {
    f.dispose();
  }
});
