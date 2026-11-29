import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Progress } from "../../gui/internal/widgets/progress.ts";
import { rgbColor } from "../../gui/internal/widgets/widget.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer, type SkiaTarget } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

function difference(first: Uint8Array, second: Uint8Array) {
  let pixels = 0;
  let maximum = 0;
  for (let offset = 0; offset < first.length; offset += 4) {
    let changed = false;
    for (let channel = 0; channel < 4; channel++) {
      const delta = Math.abs(first[offset + channel] - second[offset + channel]);
      maximum = Math.max(maximum, delta);
      changed ||= delta > 0;
    }
    if (changed) pixels++;
  }
  return { pixels, maximum };
}

function fixture(twoBars = false, initialScale = 1) {
  let time = 0;
  let reducedMotion = false;
  let scale = initialScale;
  let surface = requireFixture(
    kit.MakeSurface(420 * scale, 50 * scale),
    "skia-progress-presentation.test.ts:35: expected kit.MakeSurface(420 * scale, 50 * scale)",
  );
  const text = new SkiaText(kit, {});
  const palette = themePalette("light");
  const renderer = new SkiaWidgetRenderer();
  const first = new Progress().absolute().left(0).top(10).w(129).h(18);
  const second = new Progress().absolute().left(250).top(10).w(129).h(18);
  const root = new Box()
    .w(420)
    .h(50)
    .background(rgbColor(200, 100, 50))
    .children(twoBars ? [first, second] : [first]);
  const target: SkiaTarget = {
    kit,
    get surface() {
      return surface;
    },
    text,
    get scale() {
      return scale;
    },
    palette,
    clock: { now: () => time },
    get reducedMotion() {
      return reducedMotion;
    },
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 420,
        viewportHeight: 50,
        containingWidth: 420,
        containingHeight: 50,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  };
  const mounted = root.mount(renderer, target);
  const tree = renderer.tree(root.id);
  const pixels = (left = 0) => {
    renderer.draw(tree);
    const image = surface.makeImageSnapshot();
    try {
      return new Uint8Array(
        requireFixture(
          image.readPixels(left * scale, 10 * scale, {
            width: 129 * scale,
            height: 18 * scale,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "skia-progress-presentation.test.ts:80: expected image.readPixels(left * scale, 10 * scale, { width: 129 * scale, height: 18 * scale, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpr",
        ),
      );
    } finally {
      image.delete();
    }
  };
  return {
    root,
    first,
    second,
    tree,
    renderer,
    palette,
    pixels,
    time(value: number) {
      time = value;
    },
    reduced(value: boolean) {
      reducedMotion = value;
      renderer.observeProgressMotion(tree, value);
    },
    scale(value: number) {
      const previous = surface;
      scale = value;
      surface = requireFixture(
        kit.MakeSurface(420 * value, 50 * value),
        "skia-progress-presentation.test.ts:110: expected kit.MakeSurface(420 * value, 50 * value)",
      );
      previous.dispose();
    },
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("indeterminate hatch is translation-stable, continuous, retinted, and scale-live", () => {
  const current = fixture(true);
  try {
    const phaseZero = current.pixels();
    expect(difference(phaseZero, current.pixels(250)).maximum).toBeLessThanOrEqual(1);

    current.time(0.001);
    expect(difference(phaseZero, current.pixels()).maximum).toBeLessThanOrEqual(1);

    const originalAccent = [...current.palette.accent.rgb];
    (current.palette.accent.rgb as number[])[0] = 255;
    current.time(0);
    expect(difference(phaseZero, current.pixels()).pixels).toBeGreaterThan(0);
    (current.palette.accent.rgb as number[]).splice(0, 3, ...originalAccent);
    expect(difference(phaseZero, current.pixels()).maximum).toBe(0);

    current.scale(2);
    const liveScaleTwo = current.pixels();
    const fresh = fixture(false, 2);
    try {
      expect(difference(liveScaleTwo, fresh.pixels()).maximum).toBeLessThanOrEqual(1);
    } finally {
      fresh.dispose();
    }
  } finally {
    current.dispose();
  }
});

test("accepted Progress lifetime boundaries restart exact phase zero before draw", () => {
  const current = fixture();
  try {
    const phaseZero = current.pixels();
    current.time(300);
    expect(difference(phaseZero, current.pixels()).pixels).toBeGreaterThan(0);

    current.root.remove(current.first);
    current.root.flush();
    current.time(400);
    current.root.insert(current.first, 0).flush();
    expect(difference(phaseZero, current.pixels()).maximum).toBe(0);

    current.first.hidden().flush();
    current.time(500);
    current.first.hidden(false).flush();
    expect(difference(phaseZero, current.pixels()).maximum).toBe(0);

    current.reduced(true);
    current.time(600);
    current.reduced(false);
    expect(difference(phaseZero, current.pixels()).maximum).toBe(0);
  } finally {
    expect(() => {
      current.dispose();
    }).not.toThrow();
  }
});
