import { required as requireFixture } from "../../std/testing/required.ts";
import { Color } from "../../std/color.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Canvas } from "../../gui/internal/widgets/canvas.ts";
import {
  canvasDrawing,
  claimCanvasDrawing,
  setCanvasTextInputArea,
} from "../../gui/canvas-surface.ts";
import { themePalette } from "../theme-palette.ts";
import { PROSE_TEXT_ENTRY } from "./text-entry.ts";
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
  claimCanvasDrawing(canvas);
  const root = new Box().flow("column").w(4).h(3).child(canvas);
  const surface = requireFixture(
    kit.MakeSurface(4, 3),
    "skia-canvas.test.ts:24: expected kit.MakeSurface(4, 3)",
  );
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
          requireFixture(
            image.readPixels(0, 0, {
              width: 4,
              height: 3,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "skia-canvas.test.ts:64: expected image.readPixels(0, 0, { width: 4, height: 3, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, ",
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

test("Skia paints Painter values and rejects operations after detach", async () => {
  const current = fixture();
  expect(current.tree.canvasSurfaces.size).toBe(0);
  const receipt = canvasDrawing(current.canvas);
  receipt.paint((p) => {
    p.clear(Color.hex("#cc2244"));
  });
  expect(current.tree.canvasSurfaces.size).toBe(1);
  expect(current.invalidations()).toBe(1);
  const frame = current.frame();
  for (let offset = 0; offset < frame.length; offset += 4)
    expect(frame.slice(offset, offset + 4)).toEqual([204, 34, 68, 255]);

  current.root.remove(current.canvas);
  await Promise.resolve();
  expect(current.tree.canvasSurfaces.size).toBe(0);
  expect(() => receipt.readPixels()).toThrow();
  current.dispose();
});

test("Skia Canvas drawing resolves the current backing after resize", () => {
  const current = fixture();
  const old = canvasDrawing(current.canvas);
  old.paint((p) => {
    p.clear(Color.hex("#123456"));
  });

  current.canvas.backing(8, 6);
  expect([old.width, old.height]).toEqual([8, 6]);
  const replacement = canvasDrawing(current.canvas);
  expect([replacement.readPixels().width, replacement.readPixels().height]).toEqual([8, 6]);
  current.dispose();
  expect(() => replacement.readPixels()).toThrow();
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

  expect(() => {
    owner.resize(8, 6);
  }).toThrow(CanvasBackingCommittedError);
  expect(() => {
    owner.resize(8, 6);
  }).not.toThrow();
  expect(surfaces).toHaveLength(0);
  owner.dispose();
});

test("pointer lock without a host fails without claiming a Skia Canvas surface", () => {
  const current = fixture();
  const owned = current.tree.canvasSurfaces.size;
  expect(() =>
    current.renderer.command(current.tree, {
      type: "canvas-surface",
      id: current.canvas.id,
      action: { type: "request-pointer-lock" },
    }),
  ).toThrow("pointer lock is unavailable on this host");
  expect(current.tree.canvasSurfaces.size).toBe(owned);
  current.dispose();
});

test("host image ingress paints directly and consumes images on replacement and retirement", async () => {
  const current = fixture();
  const source = requireFixture(
    kit.MakeSurface(8, 6),
    "skia-canvas.test.ts:159: expected kit.MakeSurface(8, 6)",
  );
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
  expect(() => {
    canvas.presentImage({
      delete() {
        rejectedReleases++;
      },
    } as never);
  }).toThrow("stale");
  expect(rejectedReleases).toBe(1);
  current.dispose();
});

test("persistent Painter resolves theme colors and rejects unavailable drawing before mutation", async () => {
  const { Paint, Path } = await import("../../gui/drawing.ts");
  const current = fixture();
  const drawing = canvasDrawing(current.canvas);
  try {
    drawing.paint((p) => {
      p.clear(Color.accent);
    });
    const accent = themePalette("light").accent;
    expect(Array.from(drawing.readPixels(0, 0, 1, 1).data)).toEqual([
      ...accent.rgb,
      Math.round(accent.opacity * 255),
    ]);
    const before = drawing.encodePng();
    expect(() => {
      drawing.paint((p) => {
        p.clear(Color.hex("#ffffff"));
        p.drawPath(new Path().moveTo(0, 0).lineTo(1, 1), new Paint());
      });
    }).toThrow("does not support drawPath");
    expect(drawing.encodePng()).toEqual(before);
    expect(() => drawing.readPixels(-1, 0, 1, 1)).toThrow("out of bounds");
    expect(() => {
      drawing.writePixels({ width: 2, height: 1, data: new Uint8ClampedArray(4) });
    }).toThrow("dimensions");
  } finally {
    current.dispose();
  }
});

test("text-input Canvas forwards IME caret rect and composing state to Skia editingTarget and editingHost", () => {
  const canvas = new Canvas().w(200).h(120).tabIndex(0);
  canvas.onTextInput(() => {});
  const root = new Box().flow("column").p(10).w(240).h(160).child(canvas);
  const surface = requireFixture(
    kit.MakeSurface(240, 160),
    "skia-canvas.test.ts: expected kit.MakeSurface(240, 160)",
  );
  const text = new SkiaText(kit, {
    ui: new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url))).buffer,
  });
  const textInputCalls: Array<{
    rect: { left: number; top: number; width: number; height: number } | null;
    active?: boolean;
  }> = [];
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    left: 30,
    top: 40,
    editingHost: {
      keyboardPlatform: "mac",
      readClipboard: () => null,
      writeClipboard: () => true,
      textInput(rect, active) {
        textInputCalls.push({
          rect: rect
            ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
            : null,
          active,
        });
      },
    },
    environment: {
      metrics: {
        viewportWidth: 240,
        viewportHeight: 160,
        containingWidth: 240,
        containingHeight: 160,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  try {
    root.flush();
    canvas.focus();
    expect(renderer.editingTarget()).toEqual({
      composing: false,
      caret: null,
      multiline: false,
      textEntry: PROSE_TEXT_ENTRY,
      sendsBoth: true,
    });
    expect(textInputCalls.at(-1)).toEqual({ rect: null, active: true });

    // Forward Gecko's CSS-logical caret rect (offset by root (30, 40) + padding (10, 10)).
    setCanvasTextInputArea(canvas, {
      editable: true,
      composing: true,
      caret: { left: 25, top: 35, width: 14, height: 20 },
    });
    expect(renderer.editingTarget()).toEqual({
      composing: true,
      caret: { left: 65, top: 85, right: 79, bottom: 105, width: 14, height: 20 },
      multiline: false,
      textEntry: PROSE_TEXT_ENTRY,
      sendsBoth: true,
    });
    expect(textInputCalls.at(-1)).toEqual({
      rect: { left: 65, top: 85, width: 14, height: 20 },
      active: true,
    });

    // Non-editable state clears caret and marks OS text input inactive.
    setCanvasTextInputArea(canvas, {
      editable: false,
      composing: false,
      caret: null,
    });
    expect(textInputCalls.at(-1)).toEqual({ rect: null, active: false });
    expect(renderer.editingTarget()).toEqual({
      composing: false,
      caret: null,
      multiline: false,
      textEntry: PROSE_TEXT_ENTRY,
      sendsBoth: true,
    });
  } finally {
    mounted.unmount();
    root.dispose();
    text.dispose();
    surface.dispose();
  }
});
