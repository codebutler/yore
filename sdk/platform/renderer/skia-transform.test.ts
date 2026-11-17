import { required as requireFixture } from "../../std/testing/required.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Color } from "../../std/color.ts";
import { recordingEnvironment } from "../../gui/test-environment.ts";
import { UiEnvironment } from "../ui-environment.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { transformFixture, transformPoints } from "../../gui/internal/fixtures/transforms.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

test("nested transforms share paint and pointer coordinates while measurements remain untransformed", () => {
  const { root, parent, child } = transformFixture();
  const surface = requireFixture(
    kit.MakeSurface(80, 80),
    "skia-transform.test.ts:20: expected kit.MakeSurface(80, 80)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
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
  const tree = renderer.tree(root.id);
  let clicked = false;
  child.onClick(() => {
    clicked = true;
  });
  const hit = (x: number, y: number) => {
    clicked = false;
    renderer.pointer(tree, { type: "down", x, y });
    renderer.pointer(tree, { type: "up", x, y });
    return clicked;
  };
  try {
    mounted.flush();
    renderer.draw(tree);
    expect(child.measureLayout()).toMatchObject({ left: 0, top: 0, width: 10, height: 5 });
    expect(child.rect()).toMatchObject({ left: 30, top: 10, width: 10, height: 20 });
    const image = surface.makeImageSnapshot();
    try {
      for (const point of transformPoints) {
        expect(
          Array.from(
            requireFixture(
              image.readPixels(point.x, point.y, {
                width: 1,
                height: 1,
                colorType: kit.ColorType.RGBA_8888,
                alphaType: kit.AlphaType.Unpremul,
                colorSpace: kit.ColorSpace.SRGB,
              }),
              "skia-transform.test.ts:63: expected image.readPixels(point.x, point.y, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.Color",
            ),
          ),
        ).toEqual([...point.rgb, 255]);
        expect(hit(point.x, point.y)).toBe(point.child);
      }
    } finally {
      image.delete();
    }
    child.translate(25, 0).rotate(0);
    mounted.flush();
    expect(hit(75, 15)).toBe(true);
    parent.overflow("hidden");
    mounted.flush();
    expect(hit(75, 15)).toBe(false);
    parent.overflow("visible");
    child.scale(0);
    mounted.flush();
    expect(hit(75, 15)).toBe(false);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("shared keyframes paint motion, group opacity and saturation on real CanvasKit", () => {
  const clockHost = recordingEnvironment(80, false);
  const root = new Box().w(80).h(80).relative();
  const moving = new Box()
    .absolute()
    .left(10)
    .top(10)
    .w(10)
    .h(10)
    .transformOrigin(0, 0)
    .child(new Box().w(10).h(10).background(Color.hex("#ff0000")));
  root.child(moving);
  const surface = requireFixture(
    kit.MakeSurface(80, 80),
    "skia-transform.test.ts:106: expected kit.MakeSurface(80, 80)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const environment = new UiEnvironment(clockHost.environment.services, (widget, owner) =>
    widget.mount(
      renderer,
      {
        kit,
        surface,
        text,
        palette: themePalette("light"),
        scale: 1,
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
      },
      owner,
    ),
  );
  const mounted = environment.mount(root);
  const pixel = (x: number, y: number) => {
    mounted.flush();
    renderer.draw(renderer.tree(root.id));
    const image = surface.makeImageSnapshot();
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
          "skia-transform.test.ts:141: expected image.readPixels(x, y, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, ",
        ),
      );
    } finally {
      image.delete();
    }
  };
  try {
    expect(pixel(15, 15)).toEqual([255, 0, 0, 255]);
    moving.keyframes({
      durationMs: 1000,
      easing: "linear",
      frames: [
        { offset: 0 },
        {
          offset: 0.5,
          translateX: 20,
          translateY: 10,
          scaleX: 2,
          scaleY: 2,
          rotateDegrees: 90,
          opacity: 0.5,
          saturation: 0,
        },
        { offset: 1 },
      ],
    });
    clockHost.scheduler.advance(500);
    // Half-opacity desaturated red (54) composites over the light window (242,246,250).
    expect(pixel(20, 30)).toEqual([148, 150, 152, 255]);
    clockHost.scheduler.advance(500);
    expect(pixel(15, 15)).toEqual([255, 0, 0, 255]);
    expect(clockHost.scheduler.pending).toBe(0);
  } finally {
    environment.dispose();
    clockHost.environment.dispose();
    text.dispose();
    surface.dispose();
  }
});
