import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Color } from "../../std/color.ts";
import { percent } from "../../gui/toolkit.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { SkiaWidgetMotion } from "./skia-widget-motion.ts";
import type { WidgetState } from "./types.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

test("Skia presents the Start menu's percentage slide over the declared duration", () => {
  const surface = requireFixture(
    kit.MakeSurface(80, 80),
    "skia-widget-motion.test.ts:19: expected kit.MakeSurface(80, 80)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const menu = new Box().absolute().left(5).top(5).w(20).h(20);
  const root = new Box().relative().w(80).h(80).child(menu);
  const clock = {
    time: 0,
    now() {
      return this.time;
    },
  };
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    clock,
    reducedMotion: false,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 80,
        viewportHeight: 80,
        containingWidth: 80,
        containingHeight: 80,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  try {
    const tree = renderer.tree(root.id);
    menu.translate(0, percent(100));
    mounted.flush();
    menu.motion(["transform"], 180, "ease-out").translate(0, 0);
    mounted.flush();
    renderer.draw(tree);
    expect(tree.layout.get(menu.id).transform[5]).toBeCloseTo(20);
    clock.time = 90;
    renderer.draw(tree);
    expect(tree.layout.get(menu.id).transform[5]).toBeGreaterThan(0);
    expect(tree.layout.get(menu.id).transform[5]).toBeLessThan(20);
    clock.time = 180;
    renderer.draw(tree);
    expect(tree.layout.get(menu.id).transform[5]).toBeCloseTo(0);
    expect(tree.widgetMotion.active).toBe(false);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("Skia samples opacity, geometry and color without changing authored state", () => {
  const motion = new SkiaWidgetMotion();
  const before = {
    layout: { width: { unit: "px", value: 0 } },
    paint: {
      opacity: 0,
      background: { rgb: [0, 0, 0], opacity: 1 },
    },
  } as WidgetState;
  const after = {
    layout: { width: { unit: "px", value: 20 } },
    paint: {
      opacity: 1,
      background: { rgb: [200, 100, 0], opacity: 1 },
      motion: { properties: ["width", "opacity", "background"], durationMs: 100, easing: "linear" },
    },
  } as WidgetState;
  motion.present(
    1,
    before.layout,
    before.paint,
    0,
    false,
    () => themePalette("light"),
    () => "light",
  );
  motion.present(
    1,
    after.layout,
    after.paint,
    0,
    false,
    () => themePalette("light"),
    () => "light",
  );
  const mid = motion.present(
    1,
    after.layout,
    after.paint,
    50,
    false,
    () => themePalette("light"),
    () => "light",
  );
  expect(mid.layout.width).toEqual({ unit: "px", value: 10 });
  expect(mid.paint.opacity).toBe(0.5);
  expect(mid.paint.background).toEqual({ rgb: [100, 50, 0], opacity: 1 });
  expect(after.layout.width).toEqual({ unit: "px", value: 20 });
  expect(
    motion.present(
      1,
      after.layout,
      after.paint,
      100,
      false,
      () => themePalette("light"),
      () => "light",
    ),
  ).toEqual({
    layout: after.layout,
    paint: after.paint,
  });
  expect(motion.active).toBe(false);
});

test("resolved hover colors transition and retarget from the current frame", () => {
  const motion = new SkiaWidgetMotion();
  const palette = themePalette("light");
  const timing = {
    properties: ["background"] as const,
    durationMs: 100,
    easing: "linear" as const,
  };
  const layout = {};
  const resting = { motion: timing, background: { rgb: [0, 0, 0] as const, opacity: 1 } };
  const hovered = { motion: timing, background: { rgb: [100, 0, 0] as const, opacity: 1 } };
  const pressed = { motion: timing, background: { rgb: [0, 100, 0] as const, opacity: 1 } };
  motion.present(
    3,
    layout,
    resting,
    0,
    false,
    () => palette,
    () => "light",
  );
  motion.present(
    3,
    layout,
    hovered,
    0,
    false,
    () => palette,
    () => "light",
  );
  expect(
    motion.present(
      3,
      layout,
      hovered,
      50,
      false,
      () => palette,
      () => "light",
    ).paint.background,
  ).toEqual({
    rgb: [50, 0, 0],
    opacity: 1,
  });
  expect(
    motion.present(
      3,
      layout,
      pressed,
      50,
      false,
      () => palette,
      () => "light",
    ).paint.background,
  ).toEqual({
    rgb: [50, 0, 0],
    opacity: 1,
  });
  expect(
    motion.present(
      3,
      layout,
      pressed,
      100,
      false,
      () => palette,
      () => "light",
    ).paint.background,
  ).toEqual({
    rgb: [25, 50, 0],
    opacity: 1,
  });
  expect(
    motion.present(
      3,
      layout,
      pressed,
      100,
      true,
      () => palette,
      () => "light",
    ).paint.background,
  ).toEqual(pressed.background);
  expect(motion.active).toBe(false);
});

test("shadow arrays and border colors follow the DOM transition properties", () => {
  const motion = new SkiaWidgetMotion();
  const palette = themePalette("light");
  const timing = {
    properties: ["shadow", "border"] as const,
    durationMs: 100,
    easing: "linear" as const,
  };
  const first = {
    motion: timing,
    border: { width: 1, pattern: "solid" as const, color: { rgb: [0, 0, 0] as const, opacity: 1 } },
    shadows: [
      {
        offsetX: 0,
        offsetY: 0,
        blur: 0,
        spread: 0,
        color: { rgb: [0, 0, 0] as const, opacity: 1 },
      },
    ],
  };
  const last = {
    motion: timing,
    border: {
      width: 3,
      pattern: "solid" as const,
      color: { rgb: [100, 0, 0] as const, opacity: 1 },
    },
    shadows: [
      {
        offsetX: 10,
        offsetY: 0,
        blur: 4,
        spread: 0,
        color: { rgb: [100, 0, 0] as const, opacity: 1 },
      },
    ],
  };
  motion.present(
    4,
    {},
    first,
    0,
    false,
    () => palette,
    () => "light",
  );
  motion.present(
    4,
    {},
    last,
    0,
    false,
    () => palette,
    () => "light",
  );
  const halfway = motion.present(
    4,
    {},
    last,
    50,
    false,
    () => palette,
    () => "light",
  ).paint;
  expect(halfway.border).toEqual({
    width: 3,
    pattern: "solid",
    color: { rgb: [50, 0, 0], opacity: 1 },
  });
  expect(halfway.shadows?.[0]).toMatchObject({
    offsetX: 5,
    blur: 2,
    color: { rgb: [50, 0, 0], opacity: 1 },
  });
});

test("a new background and shadow fade from transparency", () => {
  const motion = new SkiaWidgetMotion();
  const palette = themePalette("light");
  const last = {
    motion: {
      properties: ["background", "shadow"] as const,
      durationMs: 100,
      easing: "linear" as const,
    },
    background: { rgb: [80, 100, 120] as const, opacity: 1 },
    shadow: {
      offsetX: 4,
      offsetY: 2,
      blur: 6,
      spread: 0,
      color: { rgb: [10, 20, 30] as const, opacity: 1 },
    },
  };
  motion.present(
    5,
    {},
    {},
    0,
    false,
    () => palette,
    () => "light",
  );
  motion.present(
    5,
    {},
    last,
    0,
    false,
    () => palette,
    () => "light",
  );
  const halfway = motion.present(
    5,
    {},
    last,
    50,
    false,
    () => palette,
    () => "light",
  ).paint;
  expect(halfway.background).toEqual({ rgb: [80, 100, 120], opacity: 0.5 });
  expect(halfway.shadow).toMatchObject({
    offsetX: 2,
    offsetY: 1,
    blur: 3,
    color: { opacity: 0.5 },
  });
});

test("Skia paints the brightness transition's presented value", () => {
  const surface = requireFixture(
    kit.MakeSurface(20, 20),
    "skia-widget-motion.test.ts:357: expected kit.MakeSurface(20, 20)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const root = new Box().w(20).h(20).background(Color.hex("#283c50"));
  const clock = {
    time: 0,
    now() {
      return this.time;
    },
  };
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    clock,
    reducedMotion: false,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 20,
        viewportHeight: 20,
        containingWidth: 20,
        containingHeight: 20,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  try {
    const tree = renderer.tree(root.id);
    mounted.flush();
    tree.flush();
    root.brightness(1).motion(["brightness"], 100, "linear").brightness(2);
    mounted.flush();
    tree.flush();
    expect(tree.widgetMotion.active).toBe(true);
    clock.time = 50;
    renderer.draw(tree);
    expect(tree.layout.get(root.id).paint.brightness).toBe(1.5);
    const pixel = surface.getCanvas().readPixels(5, 5, {
      width: 1,
      height: 1,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    });
    expect(
      Array.from(requireFixture(pixel, "skia-widget-motion.test.ts:406: expected pixel")),
    ).toEqual([60, 90, 120, 255]);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("Skia interpolates rotateY transform transitions and renders foreshortened geometry", () => {
  const surface = requireFixture(kit.MakeSurface(40, 20), "expected kit.MakeSurface(40, 20)");
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const card = new Box().w(20).h(20).background(Color.hex("#cc2222"));
  const root = new Box().w(40).h(20).background(Color.hex("#ffffff")).child(card);
  const clock = {
    time: 0,
    now() {
      return this.time;
    },
  };
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    clock,
    reducedMotion: false,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 40,
        viewportHeight: 20,
        containingWidth: 40,
        containingHeight: 20,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const pixelAt = (x: number, y: number) =>
    Array.from(
      requireFixture(
        surface.getCanvas().readPixels(x, y, {
          width: 1,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "expected pixel",
      ),
    );
  try {
    const tree = renderer.tree(root.id);
    mounted.flush();
    tree.flush();
    card.rotateY(0).motion(["transform"], 180, "linear").rotateY(180);
    mounted.flush();
    tree.flush();
    expect(tree.widgetMotion.active).toBe(true);
    // At t = 60ms -> 60deg -> cos(60deg) = 0.5 -> visual X spans [5, 15].
    clock.time = 60;
    renderer.draw(tree);
    expect(tree.layout.get(card.id).transform[0]).toBeCloseTo(0.5);
    const visual = tree.visualRect(card.id);
    expect(visual.left).toBeCloseTo(5);
    expect(visual.right).toBeCloseTo(15);
    expect(pixelAt(2, 10)).toEqual([255, 255, 255, 255]);
    expect(pixelAt(10, 10)).toEqual([204, 34, 34, 255]);
    expect(pixelAt(17, 10)).toEqual([255, 255, 255, 255]);
    // At t = 180ms -> 180deg -> mirrored full width [0, 20].
    clock.time = 180;
    renderer.draw(tree);
    expect(tree.layout.get(card.id).transform[0]).toBe(-1);
    expect(pixelAt(2, 10)).toEqual([204, 34, 34, 255]);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
