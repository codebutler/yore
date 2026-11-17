import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { rgbColor } from "../../gui/internal/widgets/widget.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

test("an unwired label remains the pointer target instead of its interactive ancestor", () => {
  const label = new Text("label").absolute().left(10).top(10).w(40).h(20);
  const root = new Box().relative().w(60).h(60).child(label);
  const ids: number[] = [];
  root.onPointer((event) => {
    if (event.phase === "down" || event.phase === "up") ids.push(event.id);
  });
  const surface = requireFixture(
    kit.MakeSurface(60, 60),
    "skia-z-index.test.ts:23: expected kit.MakeSurface(60, 60)",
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
        viewportWidth: 60,
        viewportHeight: 60,
        containingWidth: 60,
        containingHeight: 60,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  try {
    mounted.flush();
    renderer.pointer(renderer.tree(root.id), { type: "down", x: 20, y: 15 });
    renderer.pointer(renderer.tree(root.id), { type: "up", x: 20, y: 15 });
    expect(ids).toEqual([label.id, label.id]);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("sibling zIndex orders both Skia paint and pointer targets", () => {
  const red = new Box()
    .absolute()
    .left(10)
    .top(10)
    .w(30)
    .h(30)
    .background(rgbColor(255, 0, 0))
    .z(1);
  const blue = new Box()
    .absolute()
    .left(20)
    .top(20)
    .w(30)
    .h(30)
    .background(rgbColor(0, 0, 255));
  const root = new Box().relative().w(60).h(60).children([red, blue]);
  const surface = requireFixture(
    kit.MakeSurface(60, 60),
    "skia-z-index.test.ts:74: expected kit.MakeSurface(60, 60)",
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
        viewportWidth: 60,
        viewportHeight: 60,
        containingWidth: 60,
        containingHeight: 60,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.id);
  let clicked = "";
  red.onClick(() => {
    clicked = "red";
  });
  blue.onClick(() => {
    clicked = "blue";
  });
  const overlap = () => {
    renderer.draw(tree);
    const image = surface.makeImageSnapshot();
    try {
      const pixel = Array.from(
        requireFixture(
          image.readPixels(25, 25, {
            width: 1,
            height: 1,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "skia-z-index.test.ts:109: expected image.readPixels(25, 25, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB",
        ),
      );
      clicked = "";
      renderer.pointer(tree, { type: "down", x: 25, y: 25 });
      renderer.pointer(tree, { type: "up", x: 25, y: 25 });
      return { pixel, clicked };
    } finally {
      image.delete();
    }
  };
  try {
    mounted.flush();
    expect(overlap()).toEqual({ pixel: [255, 0, 0, 255], clicked: "red" });
    red.z(-1);
    mounted.flush();
    expect(overlap()).toEqual({ pixel: [0, 0, 255, 255], clicked: "blue" });
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
