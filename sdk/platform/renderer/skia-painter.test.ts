import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import type { Paint } from "../../../vendor/canvaskit/canvaskit.cjs";
import { Button } from "../../gui/internal/widgets/button.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Span } from "../../gui/internal/widgets/span.ts";
import { Column } from "../../gui/internal/widgets/column.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { WindowBody } from "../../gui/internal/widgets/window-body.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaPainter, resolveThemeColor, type ThemePalette } from "./skia-painter.ts";
import { SceneLayout, type SceneLayoutEnvironment } from "./scene-layout.ts";
import { RetainedScene } from "./retained-scene.ts";
import { windowFrameNode as frameOf } from "../../gui/internal/window-frame/frame-node.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;
const black = { rgb: [0, 0, 0], opacity: 1 } as const,
  white = { rgb: [255, 255, 255], opacity: 1 } as const;
const palette: ThemePalette = {
  accent: black,
  foreground: black,
  background: white,
  window: white,
  button: white,
  input: white,
  warning: black,
  success: black,
  danger: black,
  share: black,
};

test("retained ellipsis text keeps natural contribution and paints within its supplied clip", () => {
  const value = "LEFTmiddlemiddleRIGHT";
  const render = (ellipsis: boolean) => {
    const label = new Span(value).w(40).h(20);
    if (ellipsis) label.ellipsis();
    else label.nowrap();
    const scene = new RetainedScene(label.snapshot());
    const layout = new SceneLayout();
    const text = new SkiaText(kit, { ui: face });
    const painter = new SkiaPainter(kit, text, palette);
    const surface = kit.MakeSurface(100, 40)!;
    const typography = { family: "ui", size: 20, lineHeight: 1 } as const;
    try {
      layout.flush(scene, {
        typography,
        measureText: (content, style, width) => text.measure(content, style, width),
        metrics: {
          viewportWidth: 100,
          viewportHeight: 40,
          containingWidth: 100,
          containingHeight: 40,
          fontSize: 20,
          characterWidth: 10,
          safeArea: { top: 0, left: 0, bottom: 0, right: 0 },
        },
      });
      const item = layout.get(label.id);
      expect(text.intrinsic(value, item.paint.typography!)).toMatchObject({
        minWidth: 168,
        maxWidth: 168,
      });
      expect(item.text).toBe(value);
      expect(item.contentRect).toMatchObject({ left: 0, width: 40, height: 20 });
      surface.getCanvas().clear(kit.WHITE);
      painter.paint(surface.getCanvas(), scene, layout);
      surface.flush();
      const image = surface.makeImageSnapshot();
      try {
        return Uint8Array.from(
          image.readPixels(0, 0, {
            width: 100,
            height: 40,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          })!,
        );
      } finally {
        image.delete();
      }
    } finally {
      painter.dispose();
      surface.dispose();
      text.dispose();
      layout.dispose();
      scene.dispose();
    }
  };
  const ellipsis = render(true),
    clippedNowrap = render(false);
  expect(ellipsis).not.toEqual(clippedNowrap);
  let ink = 0,
    differences = 0;
  for (let y = 0; y < 40; y++)
    for (let x = 0; x < 100; x++) {
      const index = (y * 100 + x) * 4;
      if (ellipsis[index] < 255) {
        ink++;
        expect(x).toBeLessThan(40);
        expect(y).toBeLessThan(20);
      }
      if (ellipsis[index] !== clippedNowrap[index]) differences++;
    }
  expect(ink).toBeGreaterThan(0);
  expect(differences).toBeGreaterThan(10);
});

const faultFixture = (paintState: Parameters<Box["paint"]>[0]) => {
  const root = new Box().w(20).h(20).paint(paintState);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  const text = new SkiaText(kit, { ui: face });
  const painter = new SkiaPainter(kit, text, palette);
  const surface = kit.MakeSurface(20, 20)!;
  layout.flush(scene, {
    typography: { family: "ui", size: 14 },
    measureText: (value, style) => text.measure(value, style),
    metrics: {
      viewportWidth: 20,
      viewportHeight: 20,
      containingWidth: 20,
      containingHeight: 20,
      fontSize: 14,
      characterWidth: 7,
      safeArea: { top: 0, left: 0, bottom: 0, right: 0 },
    },
  });
  return {
    paint: () => painter.paint(surface.getCanvas(), scene, layout),
    dispose: () => {
      painter.dispose();
      surface.dispose();
      text.dispose();
      layout.dispose();
      scene.dispose();
    },
  };
};

test("dashed border paint is released when native path-effect acquisition fails", () => {
  const fixture = faultFixture({
    border: { width: 1, pattern: "dashed", color: black },
  });
  const sample = new kit.Paint();
  const prototype = Object.getPrototypeOf(sample) as Pick<Paint, "delete">;
  sample.delete();
  const originalDelete = prototype.delete;
  const originalMakeDash = kit.PathEffect.MakeDash;
  let deletes = 0;
  prototype.delete = function () {
    deletes += 1;
    originalDelete.call(this);
  };
  kit.PathEffect.MakeDash = function () {
    throw new Error("injected dash acquisition failure");
  };
  try {
    expect(fixture.paint).toThrow("injected dash acquisition failure");
    // The traversal Paint and the dashed-border Paint are both released.
    expect(deletes).toBe(2);
  } finally {
    kit.PathEffect.MakeDash = originalMakeDash;
    prototype.delete = originalDelete;
    fixture.dispose();
  }
});

for (const inset of [false, true])
  test(`${inset ? "inset" : "outer"} shadow paint is released when native blur acquisition fails`, () => {
    const fixture = faultFixture({
      shadow: { offsetX: 1, offsetY: 1, blur: 2, spread: 0, color: black, inset },
    });
    const sample = new kit.Paint();
    const prototype = Object.getPrototypeOf(sample) as Pick<Paint, "delete">;
    sample.delete();
    const originalDelete = prototype.delete;
    const originalMakeBlur = kit.MaskFilter.MakeBlur;
    let deletes = 0;
    prototype.delete = function () {
      deletes += 1;
      originalDelete.call(this);
    };
    kit.MaskFilter.MakeBlur = function () {
      throw new Error("injected blur acquisition failure");
    };
    try {
      expect(fixture.paint).toThrow("injected blur acquisition failure");
      // Inset shadows are reached after the traversal Paint is allocated.
      expect(deletes).toBe(inset ? 2 : 1);
    } finally {
      kit.MaskFilter.MakeBlur = originalMakeBlur;
      prototype.delete = originalDelete;
      fixture.dispose();
    }
  });

test("retained scene painting updates actual pixels without rebuilding the widget tree", () => {
  const button = new Button("1").w(100).h(36);
  const root = new Column().w(120).p(10).child(button);
  const scene = new RetainedScene(root.snapshot()),
    layout = new SceneLayout();
  const text = new SkiaText(kit, { ui: face });
  const surface = kit.MakeSurface(120, 60)!;
  const painter = new SkiaPainter(kit, text, palette);
  const environment: SceneLayoutEnvironment = {
    metrics: {
      viewportWidth: 120,
      viewportHeight: 60,
      containingWidth: 120,
      containingHeight: 60,
      fontSize: 14,
      characterWidth: 7,
      safeArea: { top: 0, left: 0, bottom: 0, right: 0 },
    },
    typography: { family: "ui", size: 14 },
    measureText: (value, style) => text.measure(value, style),
  };
  const render = () => {
    layout.flush(scene, environment);
    surface.getCanvas().clear(kit.WHITE);
    painter.paint(surface.getCanvas(), scene, layout);
    surface.flush();
    const image = surface.makeImageSnapshot();
    try {
      return image
        .readPixels(0, 0, {
          width: 120,
          height: 60,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        })!
        .slice();
    } finally {
      image.delete();
    }
  };
  try {
    const before = render(),
      bounds = layout.get(button.id).rect;
    expect(before[(10 * 120 + 10) * 4]).toBeLessThan(255); // Actual border pixel.
    scene.apply([{ type: "content", id: button.id, changes: { text: "999" } }]);
    const after = render();
    expect(layout.get(button.id).rect).toEqual(bounds);
    let changes = 0;
    for (let y = 0; y < 60; y++)
      for (let x = 0; x < 120; x++) {
        const index = (y * 120 + x) * 4;
        if (before[index] === after[index]) continue;
        changes++;
        expect(x).toBeGreaterThan(10);
        expect(x).toBeLessThan(110);
        expect(y).toBeGreaterThan(10);
        expect(y).toBeLessThan(46);
      }
    expect(changes).toBeGreaterThan(10);
    scene.apply([
      {
        type: "paint",
        id: button.id,
        changes: {
          background: { ...black, opacity: 0 },
          shadow: { offsetX: 2, offsetY: 2, blur: 0, spread: 0, color: black },
        },
      },
    ]);
    const shadow = render();
    expect(shadow[(47 * 120 + 111) * 4]).toBe(0);
    expect(after[(47 * 120 + 111) * 4]).toBe(255);
    expect(shadow[(48 * 120 + 112) * 4]).toBe(255);
    // An outer shadow must not tint the transparent interior of its own box.
    expect(shadow[(20 * 120 + 20) * 4]).toBe(after[(20 * 120 + 20) * 4]);
    scene.apply([
      {
        type: "paint",
        id: button.id,
        changes: { shadow: { offsetX: 2, offsetY: 2, blur: 4, spread: 0, color: black } },
      },
    ]);
    const blurred = render();
    expect(blurred[(47 * 120 + 111) * 4]).toBeGreaterThan(0);
    expect(blurred[(47 * 120 + 111) * 4]).toBeLessThan(255);
    expect(blurred[(20 * 120 + 20) * 4]).toBe(after[(20 * 120 + 20) * 4]);
  } finally {
    surface.dispose();
    text.dispose();
    layout.dispose();
    scene.dispose();
  }
});

test("frame bottom edge uses the private body viewport outside authored body paint", () => {
  const root = new Window({ frame: { name: "Edge", width: 100, height: 60 } });
  root.opacity(0).translate(30, -20).child(new WindowBody().h(8));
  const scene = new RetainedScene(frameOf(root).snapshot());
  const layout = new SceneLayout();
  const text = new SkiaText(kit, { ui: face, mono: face });
  const surface = kit.MakeSurface(120, 80)!;
  const painter = new SkiaPainter(kit, text, palette);
  const environment: SceneLayoutEnvironment = {
    metrics: {
      viewportWidth: 120,
      viewportHeight: 80,
      containingWidth: 120,
      containingHeight: 80,
      fontSize: 14,
      characterWidth: 7,
      safeArea: { top: 0, left: 0, bottom: 0, right: 0 },
    },
    typography: { family: "ui", size: 14 },
    measureText: (value, style) => text.measure(value, style),
  };
  const edgePixel = () => {
    layout.flush(scene, environment);
    const viewport = layout.windowBodyViewport(root.id);
    surface.getCanvas().clear(kit.WHITE);
    painter.paint(surface.getCanvas(), scene, layout);
    surface.flush();
    const image = surface.makeImageSnapshot();
    try {
      const x = Math.floor((viewport.left + viewport.right) / 2);
      const y = Math.floor(viewport.bottom - 1);
      return image.readPixels(x, y, {
        width: 1,
        height: 1,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      })![0];
    } finally {
      image.delete();
    }
  };
  try {
    expect(edgePixel()).toBeLessThan(255);
    scene.apply([
      {
        type: "paint",
        id: root.id,
        changes: { opacity: 1, background: black },
      },
    ]);
    layout.flush(scene, environment);
    const viewport = layout.windowBodyViewport(root.id);
    surface.getCanvas().clear(kit.WHITE);
    painter.paint(surface.getCanvas(), scene, layout);
    surface.flush();
    const clipped = surface.makeImageSnapshot();
    try {
      const aboveHost = clipped.readPixels(Math.floor((viewport.left + viewport.right) / 2), 18, {
        width: 1,
        height: 1,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      })!;
      expect(aboveHost[0]).toBeGreaterThan(0);
    } finally {
      clipped.delete();
    }
    scene.apply([{ type: "layout", id: root.id, changes: { hidden: true } }]);
    expect(edgePixel()).toBeLessThan(255);
  } finally {
    painter.dispose();
    surface.dispose();
    text.dispose();
    layout.dispose();
    scene.dispose();
  }
});

test("theme mixing preserves premultiplied alpha and inherited colors", () => {
  const inherited = { rgb: [10, 20, 30], opacity: 0.8 } as const;
  expect(resolveThemeColor({ token: "inherit" }, palette, inherited)).toEqual(inherited);
  expect(
    resolveThemeColor(
      { mix: [{ rgb: [255, 0, 0], opacity: 0 }, white], ratio: 0.5 },
      palette,
      inherited,
    ),
  ).toEqual({ rgb: [255, 255, 255], opacity: 0.5 });
});
