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
  const surface = kit.MakeSurface(80, 80)!;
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
            image.readPixels(point.x, point.y, {
              width: 1,
              height: 1,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            })!,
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
