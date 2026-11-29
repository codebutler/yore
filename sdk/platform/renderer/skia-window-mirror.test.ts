import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Window } from "../../gui/internal/widgets/window.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Canvas } from "../../gui/internal/widgets/canvas.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
import { rgbColor } from "../../gui/toolkit.ts";
import { mirrorWindowOnCanvas, stopCanvasMirror } from "../../gui/canvas-surface.ts";
import { windowSystem } from "../../gui/internal/window-system.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

test("window mirrors paint live minimized content and retire exact source/subtree ownership", () => {
  const surface = requireFixture(
    kit.MakeSurface(300, 220),
    "skia-window-mirror.test.ts:24: expected kit.MakeSurface(300, 220)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face });
  const renderer = new SkiaWidgetRenderer();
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
        viewportWidth: 300,
        viewportHeight: 220,
        containingWidth: 300,
        containingHeight: 220,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  };
  const color = new Box().grow().background(rgbColor(255, 0, 0));
  const win = new Window({
    frame: { name: "Mirror source", width: 160, height: 120, noResize: true },
  }).child(color);
  const mirror = new Canvas();
  const root = new Box().w(200).h(160).child(mirror);
  const sourceMount = widgetKernel(win).mount(renderer, target),
    previewMount = widgetKernel(root).mount(renderer, target);
  const source = renderer.tree(windowSystem(win).frameId()),
    preview = renderer.tree(root.id);
  const frame = () => {
    root.flush();
    renderer.draw(preview);
    return surface.getCanvas().readPixels(0, 0, {
      width: 300,
      height: 220,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    });
  };
  try {
    windowSystem(win).reveal(false);
    expect(mirrorWindowOnCanvas(mirror, windowSystem(win).frameId(), 80, 60)).toEqual({
      width: 80,
      height: 60,
    });
    expect(preview.windowMirrors.get(mirror.id)).toBe(source);
    const red = frame();
    source.visible = false;
    expect(frame()).toEqual(red);
    color.background(rgbColor(0, 255, 0));
    win.flush();
    const green = frame();
    expect(green).not.toEqual(red);
    expect(source.visible).toBe(false);
    stopCanvasMirror(mirror);
    expect(preview.windowMirrors.size).toBe(0);
    expect(frame()).not.toEqual(green);
    expect(() => mirrorWindowOnCanvas(mirror, windowSystem(win).frameId(), Infinity, 60)).toThrow(
      "finite and positive",
    );
    mirrorWindowOnCanvas(mirror, windowSystem(win).frameId(), 80, 60);
    sourceMount.dispose();
    expect(preview.windowMirrors.size).toBe(0);
    expect(mirrorWindowOnCanvas(mirror, windowSystem(win).frameId(), 80, 60)).toBeNull();
  } finally {
    previewMount.dispose();
    sourceMount.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("window mirrors reject feedback cycles and release removed mirror nodes", () => {
  const surface = requireFixture(
      kit.MakeSurface(300, 220),
      "skia-window-mirror.test.ts:102: expected kit.MakeSurface(300, 220)",
    ),
    text = new SkiaText(kit, { ui: face, mono: face }),
    renderer = new SkiaWidgetRenderer();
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
        viewportWidth: 300,
        viewportHeight: 220,
        containingWidth: 300,
        containingHeight: 220,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  };
  const aMirror = new Canvas(),
    bMirror = new Canvas();
  const a = new Window({ frame: { name: "A", width: 100, height: 100 } }).child(aMirror),
    b = new Window({ frame: { name: "B", width: 100, height: 100 } }).child(bMirror);
  const am = widgetKernel(a).mount(renderer, target),
    bm = widgetKernel(b).mount(renderer, target);
  try {
    windowSystem(a).reveal(false);
    windowSystem(b).reveal(false);
    expect(() => mirrorWindowOnCanvas(aMirror, windowSystem(a).frameId(), 40, 40)).toThrow("cycle");
    mirrorWindowOnCanvas(aMirror, windowSystem(b).frameId(), 40, 40);
    expect(() => mirrorWindowOnCanvas(bMirror, windowSystem(a).frameId(), 40, 40)).toThrow("cycle");
    a.clearChildren();
    a.flush();
    expect(renderer.tree(windowSystem(a).frameId()).windowMirrors.size).toBe(0);
    expect(mirrorWindowOnCanvas(bMirror, windowSystem(a).frameId(), 40, 40)).not.toBeNull();
  } finally {
    am.dispose();
    bm.dispose();
    text.dispose();
    surface.dispose();
  }
});
