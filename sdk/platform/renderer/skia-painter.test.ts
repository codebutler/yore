import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import type { Paint } from "../../../vendor/canvaskit/canvaskit.cjs";
import { Button } from "../../gui/internal/widgets/button.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { WindowBody } from "../../gui/internal/widgets/window-body.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaPainter, type ThemePalette } from "./skia-painter.ts";
import { resolveThemeColor } from "../theme-palette.ts";
import { SceneLayout, type SceneLayoutEnvironment } from "./scene-layout.ts";
import { RetainedScene } from "./retained-scene.ts";
import { windowFrameNode as frameOf } from "../../gui/internal/window-frame/frame-node.ts";
import { makeWindowFramePreview } from "../../gui/internal/widgets/window-frame-preview.ts";
import { signal } from "../../std/signal.ts";
import { FRAME_RESIZE_GRIP_MARKS } from "./frame-defaults.ts";
import type { RenderSnapshot, WidgetId } from "./types.ts";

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
  start: white,
  warning: black,
  success: black,
  danger: black,
  share: black,
};

test("retained ellipsis text keeps natural contribution and paints within its supplied clip", () => {
  const value = "LEFTmiddlemiddleRIGHT";
  const render = (ellipsis: boolean) => {
    const label = new Text(value).style("inline").w(40).h(20);
    if (ellipsis) label.ellipsis();
    else label.nowrap();
    const scene = new RetainedScene(label.snapshot());
    const layout = new SceneLayout();
    const text = new SkiaText(kit, { ui: face });
    const painter = new SkiaPainter(kit, text, palette);
    const surface = requireFixture(
      kit.MakeSurface(100, 40),
      "skia-painter.test.ts:54: expected kit.MakeSurface(100, 40)",
    );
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
      expect(
        text.intrinsic(
          value,
          requireFixture(
            item.paint.typography,
            "skia-painter.test.ts:71: expected item.paint.typography",
          ),
        ),
      ).toMatchObject({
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
          requireFixture(
            image.readPixels(0, 0, {
              width: 100,
              height: 40,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "skia-painter.test.ts:83: expected image.readPixels(0, 0, { width: 100, height: 40, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRG",
          ),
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
  const surface = requireFixture(
    kit.MakeSurface(20, 20),
    "skia-painter.test.ts:127: expected kit.MakeSurface(20, 20)",
  );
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
    contentRect: layout.get(root.id).contentRect,
    paint: () => {
      painter.paint(surface.getCanvas(), scene, layout);
    },
    pixels: () =>
      surface.getCanvas().readPixels(0, 0, {
        width: 20,
        height: 20,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }) as Uint8Array,
    dispose: () => {
      painter.dispose();
      surface.dispose();
      text.dispose();
      layout.dispose();
      scene.dispose();
    },
  };
};

test("an overlay composites over the background", () => {
  const fixture = faultFixture({
    background: white,
    overlay: { rgb: [0, 0, 0], opacity: 0.5 },
  });
  try {
    fixture.paint();
    const pixels = fixture.pixels();
    const at = (10 * 20 + 10) * 4;
    for (const channel of [0, 1, 2])
      expect(Math.abs(pixels[at + channel] - 127)).toBeLessThanOrEqual(2);
    expect(pixels[at + 3]).toBe(255);
  } finally {
    fixture.dispose();
  }
});

test("an overlay with no background paints over the clear canvas", () => {
  const fixture = faultFixture({ overlay: { rgb: [0, 0, 0], opacity: 0.5 } });
  try {
    fixture.paint();
    const pixels = fixture.pixels();
    const at = (10 * 20 + 10) * 4;
    expect([pixels[at], pixels[at + 1], pixels[at + 2]]).toEqual([0, 0, 0]);
    expect(Math.abs(pixels[at + 3] - 128)).toBeLessThanOrEqual(2);
  } finally {
    fixture.dispose();
  }
});

test("an overlay washes only the inset fill box", () => {
  const fixture = faultFixture({
    background: white,
    overlay: { rgb: [0, 0, 0], opacity: 0.5 },
    backgroundInset: { top: 5, right: 5, bottom: 5, left: 5 },
  });
  try {
    fixture.paint();
    const pixels = fixture.pixels();
    const inside = (10 * 20 + 10) * 4;
    expect(Math.abs(pixels[inside] - 127)).toBeLessThanOrEqual(2);
    // The margin outside the inset box is neither filled nor washed.
    const margin = (2 * 20 + 2) * 4;
    expect(pixels[margin + 3]).toBe(0);
  } finally {
    fixture.dispose();
  }
});

test("an overlay composites over a linear gradient", () => {
  const gradient = {
    angleDegrees: 90,
    stops: [
      { color: { rgb: [255, 0, 0], opacity: 1 }, position: 0 },
      { color: { rgb: [255, 0, 0], opacity: 1 }, position: 1 },
    ],
  } as const;
  const centre = (10 * 20 + 10) * 4;
  const plain = faultFixture({ linearGradient: gradient });
  const washed = faultFixture({
    linearGradient: gradient,
    overlay: { rgb: [0, 0, 0], opacity: 0.5 },
  });
  try {
    plain.paint();
    washed.paint();
    const before = plain.pixels(),
      after = washed.pixels();
    expect(before[centre]).toBe(255);
    // Black at half opacity over opaque red halves the red channel.
    expect(Math.abs(after[centre] - 127)).toBeLessThanOrEqual(2);
    expect(after[centre + 1]).toBe(0);
    expect(after[centre + 3]).toBe(255);
  } finally {
    plain.dispose();
    washed.dispose();
  }
});

test("an overlay is not painted over a ruled-lines fill, as in the DOM", () => {
  const ruled = {
    ruledLines: { color: black, offset: 0 },
    typography: { lineHeight: { unit: "px", value: 5 } },
  } as const;
  const plain = faultFixture({ background: white, ...ruled });
  const washed = faultFixture({
    background: white,
    ...ruled,
    overlay: { rgb: [0, 0, 0], opacity: 0.5 },
  });
  try {
    plain.paint();
    washed.paint();
    expect(washed.pixels()).toEqual(plain.pixels());
  } finally {
    plain.dispose();
    washed.dispose();
  }
});

test("transparent borders keep layout but allocate no border paint", () => {
  const clear = { rgb: [90, 140, 210], opacity: 0 } as const;
  const sample = new kit.Paint();
  const prototype = Object.getPrototypeOf(sample) as Pick<Paint, "delete">;
  sample.delete();
  const originalDelete = prototype.delete;
  const reference = faultFixture({ background: white, radius: 3 });
  try {
    reference.paint();
    const expected = reference.pixels();
    for (const pattern of ["solid", "dashed", "dotted"] as const)
      for (const color of [
        clear,
        { token: "accent", opacity: 0 } as const,
        { token: "inherit" } as const,
        { light: clear, dark: black },
        { mix: [clear, clear], ratio: 0.4 } as const,
      ]) {
        const border = { width: 3, pattern, color };
        for (const explicit of [false, true]) {
          const fixture = faultFixture({
            foreground: clear,
            background: white,
            radius: 3,
            // Explicit transparent sides must also suppress an opaque base.
            border: explicit ? { ...border, color: black } : border,
            ...(explicit
              ? { borderTop: border, borderRight: border, borderBottom: border, borderLeft: border }
              : {}),
          });
          let deletes = 0;
          prototype.delete = function () {
            deletes++;
            originalDelete.call(this);
          };
          try {
            fixture.paint();
            expect(deletes).toBe(1); // Only the traversal paint.
            expect(fixture.contentRect).toMatchObject({ left: 3, top: 3, width: 14, height: 14 });
            expect(fixture.pixels()).toEqual(expected);
          } finally {
            prototype.delete = originalDelete;
            fixture.dispose();
          }
        }
      }
  } finally {
    prototype.delete = originalDelete;
    reference.dispose();
  }
});

test("an opaque border side still paints over a transparent base", () => {
  const fixture = faultFixture({
    background: white,
    border: { width: 3, pattern: "solid", color: { ...black, opacity: 0 } },
    borderTop: { width: 3, pattern: "solid", color: black },
  });
  try {
    fixture.paint();
    const pixels = fixture.pixels();
    expect(pixels[(1 * 20 + 10) * 4]).toBe(0);
    expect(pixels[(18 * 20 + 10) * 4]).toBe(255);
    expect(fixture.contentRect).toMatchObject({ left: 3, top: 3, width: 14, height: 14 });
  } finally {
    fixture.dispose();
  }
});

test("dashed border paint is released when native path-effect acquisition fails", () => {
  // A rounded border strokes with a dash effect; a square one fills its dashes.
  const fixture = faultFixture({
    border: { width: 1, pattern: "dashed", color: black },
    radius: 4,
  });
  const sample = new kit.Paint();
  const prototype = Object.getPrototypeOf(sample) as Pick<Paint, "delete">;
  sample.delete();
  const originalDelete = prototype.delete;
  // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
  // oxlint-disable-next-line typescript/unbound-method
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
    // The dashed-border Paint is released; traversal Paint is lazy and unallocated.
    expect(deletes).toBe(1);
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
    // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
    // oxlint-disable-next-line typescript/unbound-method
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
      // Only the shadow Paint is allocated; traversal Paint is lazy and unallocated.
      expect(deletes).toBe(1);
    } finally {
      kit.MaskFilter.MakeBlur = originalMakeBlur;
      prototype.delete = originalDelete;
      fixture.dispose();
    }
  });

test("retained scene painting updates actual pixels without rebuilding the widget tree", () => {
  const button = new Button("1").w(100).h(36);
  const root = new Box().flow("column").w(120).p(10).child(button);
  const scene = new RetainedScene(root.snapshot()),
    layout = new SceneLayout();
  const text = new SkiaText(kit, { ui: face });
  const surface = requireFixture(
    kit.MakeSurface(120, 60),
    "skia-painter.test.ts:396: expected kit.MakeSurface(120, 60)",
  );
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
      return requireFixture(
        image.readPixels(0, 0, {
          width: 120,
          height: 60,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-painter.test.ts:418: expected image .readPixels(0, 0, { width: 120, height: 60, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SR",
      ).slice();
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
  const surface = requireFixture(
    kit.MakeSurface(120, 80),
    "skia-painter.test.ts:491: expected kit.MakeSurface(120, 80)",
  );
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
      return requireFixture(
        image.readPixels(x, y, {
          width: 1,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-painter.test.ts:516: expected image.readPixels(x, y, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, ",
      )[0];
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
      const aboveHost = requireFixture(
        clipped.readPixels(Math.floor((viewport.left + viewport.right) / 2), 18, {
          width: 1,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-painter.test.ts:543: expected clipped.readPixels(Math.floor((viewport.left + viewport.right) / 2), 18, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.Alp",
      );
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

test("an adaptive colour resolves the half for the painted scheme", () => {
  const inherited = { rgb: [10, 20, 30], opacity: 1 } as const;
  const pair = {
    light: { rgb: [1, 2, 3], opacity: 1 },
    dark: { token: "accent", opacity: 0.5 },
  } as const;
  expect(resolveThemeColor(pair, palette, inherited)).toEqual({ rgb: [1, 2, 3], opacity: 1 });
  expect(resolveThemeColor(pair, palette, inherited, "light")).toEqual({
    rgb: [1, 2, 3],
    opacity: 1,
  });
  expect(resolveThemeColor(pair, palette, inherited, "dark")).toEqual({
    rgb: palette.accent.rgb,
    opacity: palette.accent.opacity * 0.5,
  });
  // Inside a mix, each half still follows the scheme.
  expect(
    resolveThemeColor({ mix: [pair, pair], ratio: 0.5 }, palette, inherited, "dark").rgb,
  ).toEqual(palette.accent.rgb);
});

test("every window-resize part paints the shared grip marks, in the scheme's colour", () => {
  const text = new SkiaText(kit, { ui: face, mono: face });
  const environment: SceneLayoutEnvironment = {
    metrics: {
      viewportWidth: 160,
      viewportHeight: 120,
      containingWidth: 160,
      containingHeight: 120,
      fontSize: 14,
      characterWidth: 7,
      safeArea: { top: 0, left: 0, bottom: 0, right: 0 },
    },
    typography: { family: "ui", size: 14 },
    measureText: (value, style) => text.measure(value, style),
  };
  // Pixels at the grip's centre (on the long mark, x + y = 11 in grip
  // units) and its top-left corner (clear of every mark).
  const sample = (snapshot: RenderSnapshot, scheme: "light" | "dark") => {
    const scene = new RetainedScene(snapshot);
    const layout = new SceneLayout();
    const painter = new SkiaPainter(kit, text, palette, undefined, () => scheme);
    const surface = requireFixture(
      kit.MakeSurface(160, 120),
      "skia-painter.test.ts:619: expected kit.MakeSurface(160, 120)",
    );
    try {
      layout.flush(scene, environment);
      const find = (id: WidgetId): WidgetId | null => {
        const node = scene.get(id);
        if (node.kind === "window-resize") return id;
        for (const child of node.children) {
          const found = find(child);
          if (found !== null) return found;
        }
        return null;
      };
      const grip = find(scene.rootId);
      if (grip === null) throw new Error("no window-resize part");
      const rect = layout.get(grip).rect;
      expect(rect.width).toBe(FRAME_RESIZE_GRIP_MARKS.size);
      surface.getCanvas().clear(kit.WHITE);
      painter.paint(surface.getCanvas(), scene, layout);
      surface.flush();
      const image = surface.makeImageSnapshot();
      const read = (x: number, y: number) =>
        Array.from(
          requireFixture(
            image.readPixels(Math.floor(rect.left + x), Math.floor(rect.top + y), {
              width: 1,
              height: 1,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "skia-painter.test.ts:641: expected image.readPixels(Math.floor(rect.left + x), Math.floor(rect.top + y), { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaT",
          ),
        );
      try {
        return { mark: read(5, 5), clear: read(2, 2) };
      } finally {
        image.delete();
      }
    } finally {
      painter.dispose();
      surface.dispose();
      layout.dispose();
      scene.dispose();
    }
  };
  // Over white, colour c at opacity a composites to 255 - (255 - c) * a.
  const over = (channel: number, opacity: number) => 255 - (255 - channel) * opacity;
  const expectMark = (pixel: number[], scheme: "light" | "dark") => {
    const { rgb, opacity } = FRAME_RESIZE_GRIP_MARKS[scheme];
    // The marks run along pixel diagonals, so an on-mark pixel is fully
    // covered: the scheme's colour at its opacity over white.
    expect(pixel.slice(0, 3)).not.toEqual([255, 255, 255]);
    for (let i = 0; i < 3; i++)
      expect(Math.abs(pixel[i] - over(rgb[i], opacity))).toBeLessThanOrEqual(2);
  };
  try {
    const window = new Window({ frame: { name: "Grip", width: 120, height: 90 } });
    window.child(new WindowBody().h(60));
    frameOf(window).w(120);
    const live = sample(frameOf(window).snapshot(), "light");
    expectMark(live.mark, "light");
    expect(live.clear.slice(0, 3)).toEqual([255, 255, 255]);
    const dark = sample(frameOf(window).snapshot(), "dark");
    expectMark(dark.mark, "dark");
    // Dark marks are lighter than light ones on the same backdrop.
    expect(dark.mark[0]).toBeGreaterThan(live.mark[0]);

    const preview = makeWindowFramePreview(new Box().w(100).h(60)).bindLook(
      signal({ title: "Form1" }),
    );
    expectMark(sample(preview.snapshot(), "light").mark, "light");
    const fixed = makeWindowFramePreview(new Box().w(100).h(60)).bindLook(
      signal({ title: "Form1", border: "fixed" as const }),
    );
    expect(() => sample(fixed.snapshot(), "light")).toThrow("no window-resize part");
  } finally {
    text.dispose();
  }
});

for (const pattern of ["dashed", "dotted"] as const) {
  test(`individual ${pattern} bottom border paints gaps without other edges`, () => {
    const fixture = faultFixture({
      background: white,
      borderBottom: { width: 1, pattern, color: black },
    });
    try {
      fixture.paint();
      const pixels = fixture.pixels();
      const bottom = Array.from({ length: 20 }, (_, x) => pixels[(19 * 20 + x) * 4]);
      expect(bottom.some((v) => v === 0)).toBe(true);
      expect(bottom.some((v) => v === 255)).toBe(true);
      for (let y = 0; y < 19; y++)
        for (let x = 0; x < 20; x++) expect(pixels[(y * 20 + x) * 4]).toBe(255);
    } finally {
      fixture.dispose();
    }
  });
}

test("text no widget colours inherits the window foreground at 90%, as on the DOM", () => {
  // DOM sets `html, body { color: fg / 0.9 }`; Skia once seeded its scene
  // walk with the opaque foreground, so every tree row, label and icon that
  // inherits its colour painted brighter than the DOM's.
  const label = new Text("MMMM").style("inline").nowrap();
  const scene = new RetainedScene(label.snapshot());
  const layout = new SceneLayout();
  const text = new SkiaText(kit, { ui: face });
  const painter = new SkiaPainter(kit, text, palette);
  const surface = requireFixture(
    kit.MakeSurface(240, 80),
    "skia-painter.test.ts:725: expected kit.MakeSurface(240, 80)",
  );
  try {
    layout.flush(scene, {
      typography: { family: "ui", size: 60, lineHeight: 1 },
      measureText: (content, style, width) => text.measure(content, style, width),
      metrics: {
        viewportWidth: 240,
        viewportHeight: 80,
        containingWidth: 240,
        containingHeight: 80,
        fontSize: 60,
        characterWidth: 30,
        safeArea: { top: 0, left: 0, bottom: 0, right: 0 },
      },
    });
    surface.getCanvas().clear(kit.WHITE);
    painter.paint(surface.getCanvas(), scene, layout);
    surface.flush();
    const image = surface.makeImageSnapshot();
    try {
      const pixels = requireFixture(
        image.readPixels(0, 0, {
          width: 240,
          height: 80,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-painter.test.ts:745: expected image.readPixels(0, 0, { width: 240, height: 80, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRG",
      );
      let darkest = 255;
      for (let i = 0; i < pixels.length; i += 4) darkest = Math.min(darkest, pixels[i]);
      // Black at 90% over white is 255 * 0.1.
      expect(darkest).toBeGreaterThanOrEqual(24);
      expect(darkest).toBeLessThanOrEqual(28);
    } finally {
      image.delete();
    }
  } finally {
    surface.dispose();
  }
});
