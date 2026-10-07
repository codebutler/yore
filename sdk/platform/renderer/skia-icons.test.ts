import { Color } from "../../std/color.ts";
import { Glyph } from "../../gui/internal/widgets/glyph.ts";
import { glyphBadge } from "./glyph-layout.ts";
import {
  compositeGlyphFixture,
  compositeGlyphGeometry,
} from "../../gui/internal/fixtures/glyph.ts";
import { glyphIconLayers } from "./glyph-layout.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Icon } from "../../gui/internal/widgets/icon.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
import { expect, setDefaultTimeout, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import type { ColorFilter, Paint, Path } from "../../../vendor/canvaskit/canvaskit.cjs";
import { ICON_ASSETS } from "./icon-assets.ts";
import { SkiaIcons } from "./skia-icons.ts";

// Real CanvasKit software rendering, one shared kit per file. Measured on a
// loaded laptop (load avg ~35) at up to 4.3s for the heaviest case; the
// 2-vCPU CI runner took 5-13s for the same tests and tripped bun's 5s default
// on main and on every open PR (Sep 22). The cost is the assertion's own
// raster work, so the timeout covers it rather than the test shrinking.
setDefaultTimeout(30_000);

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

const ICON_RECT = { left: 0, top: 0, right: 48, bottom: 48, width: 48, height: 48 };
const RED = { rgb: [255, 0, 0] as [number, number, number], opacity: 1 };

test("a parsed path is released when native path setup fails", () => {
  const icons = new SkiaIcons(kit);
  const surface = kit.MakeSurface(48, 48)!;
  const sample = kit.Path.MakeFromSVGString("M0 0h1v1z")!;
  const prototype = Object.getPrototypeOf(sample) as Pick<Path, "delete" | "setFillType">;
  sample.delete();
  const originalDelete = prototype.delete;
  const originalSetFillType = prototype.setFillType;
  let deletes = 0;
  prototype.delete = function () {
    deletes += 1;
    originalDelete.call(this);
  };
  prototype.setFillType = function () {
    throw new Error("injected path setup failure");
  };
  try {
    expect(() => icons.draw(surface.getCanvas(), "close", ICON_RECT, RED)).toThrow(
      "injected path setup failure",
    );
    expect(deletes).toBe(1);
    expect(icons.resourceCount).toBe(0);
  } finally {
    prototype.setFillType = originalSetFillType;
    prototype.delete = originalDelete;
    icons.dispose();
    surface.dispose();
  }
});

test("tint is released when luminance filter acquisition fails", () => {
  const icons = new SkiaIcons(kit);
  const surface = kit.MakeSurface(48, 48)!;
  const sample = kit.ColorFilter.MakeBlend(kit.RED, kit.BlendMode.SrcIn);
  const prototype = Object.getPrototypeOf(sample) as Pick<ColorFilter, "delete">;
  sample.delete();
  const originalDelete = prototype.delete;
  const originalMakeLuma = kit.ColorFilter.MakeLuma;
  let deletes = 0;
  prototype.delete = function () {
    deletes += 1;
    originalDelete.call(this);
  };
  kit.ColorFilter.MakeLuma = function () {
    throw new Error("injected luminance filter failure");
  };
  try {
    expect(() => icons.draw(surface.getCanvas(), "tic80", ICON_RECT, RED)).toThrow(
      "injected luminance filter failure",
    );
    expect(deletes).toBe(1);
  } finally {
    kit.ColorFilter.MakeLuma = originalMakeLuma;
    prototype.delete = originalDelete;
    icons.dispose();
    surface.dispose();
  }
});

test("filters and layer paint are released when layer setup fails", () => {
  const icons = new SkiaIcons(kit);
  const surface = kit.MakeSurface(48, 48)!;
  const sampleFilter = kit.ColorFilter.MakeBlend(kit.RED, kit.BlendMode.SrcIn);
  const filterPrototype = Object.getPrototypeOf(sampleFilter) as Pick<ColorFilter, "delete">;
  sampleFilter.delete();
  const samplePaint = new kit.Paint();
  const paintPrototype = Object.getPrototypeOf(samplePaint) as Pick<
    Paint,
    "delete" | "setColorFilter"
  >;
  samplePaint.delete();
  const originalFilterDelete = filterPrototype.delete;
  const originalPaintDelete = paintPrototype.delete;
  const originalSetColorFilter = paintPrototype.setColorFilter;
  let filterDeletes = 0;
  let paintDeletes = 0;
  filterPrototype.delete = function () {
    filterDeletes += 1;
    originalFilterDelete.call(this);
  };
  paintPrototype.delete = function () {
    paintDeletes += 1;
    originalPaintDelete.call(this);
  };
  paintPrototype.setColorFilter = function () {
    throw new Error("injected layer setup failure");
  };
  try {
    expect(() => icons.draw(surface.getCanvas(), "tic80", ICON_RECT, RED)).toThrow(
      "injected layer setup failure",
    );
    expect(filterDeletes).toBe(3);
    expect(paintDeletes).toBe(1);
  } finally {
    paintPrototype.setColorFilter = originalSetColorFilter;
    paintPrototype.delete = originalPaintDelete;
    filterPrototype.delete = originalFilterDelete;
    icons.dispose();
    surface.dispose();
  }
});

test("every named icon paints and cached native paths are released", () => {
  const icons = new SkiaIcons(kit),
    surface = kit.MakeSurface(48, 48)!;
  try {
    for (const name of Object.keys(ICON_ASSETS)) {
      surface.getCanvas().clear(kit.TRANSPARENT);
      icons.draw(
        surface.getCanvas(),
        name,
        { left: 0, top: 0, right: 48, bottom: 48, width: 48, height: 48 },
        { rgb: [255, 0, 0], opacity: 1 },
      );
      const image = surface.makeImageSnapshot();
      try {
        const pixels = image.readPixels(0, 0, {
          width: 48,
          height: 48,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        })!;
        expect(
          Array.from(pixels).some((value, index) => index % 4 === 3 && value > 0),
          name,
        ).toBe(true);
      } finally {
        image.delete();
      }
    }
    expect(icons.resourceCount).toBeGreaterThan(0);
  } finally {
    icons.dispose();
    surface.dispose();
  }
  expect(icons.resourceCount).toBe(0);
});

test("luminance icons preserve black cutouts and translucent white strokes and fills", () => {
  const icons = new SkiaIcons(kit),
    surface = kit.MakeSurface(48, 48)!;
  const draw = (name: string) => {
    surface.getCanvas().clear(kit.TRANSPARENT);
    icons.draw(
      surface.getCanvas(),
      name,
      { left: 0, top: 0, right: 48, bottom: 48, width: 48, height: 48 },
      { rgb: [255, 0, 0], opacity: 1 },
    );
  };
  const pixel = (x: number, y: number) => {
    const image = surface.makeImageSnapshot();
    try {
      return Array.from(
        image.readPixels(x, y, {
          width: 1,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        })!,
      );
    } finally {
      image.delete();
    }
  };
  try {
    draw("tic80");
    expect(pixel(24, 24)[3]).toBe(0);
    expect(pixel(10, 4)).toEqual([255, 0, 0, 255]);
    draw("wasm4");
    expect(pixel(10, 14)).toEqual([255, 0, 0, 255]);
    expect(pixel(32, 14)).toEqual([255, 0, 0, 140]);
    expect(pixel(2, 10)).toEqual([255, 0, 0, 255]);
  } finally {
    icons.dispose();
    surface.dispose();
  }
});

test("mounted Icon uses em geometry, inherits tint, and updates its retained name", () => {
  const surface = kit.MakeSurface(48, 48)!;
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      metrics: {
        viewportWidth: 48,
        viewportHeight: 48,
        containingWidth: 48,
        containingHeight: 48,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui" as const, size: 14 },
    },
  };
  const icon = new Icon("close").size(24);
  const root = new Box()
    .flow("column")
    .w(48)
    .h(48)
    .foreground(Color.rgb(255, 0, 0))
    .child(icon);
  const mounted = root.mount(renderer, target);
  const tree = renderer.tree(root.id);
  const pixels = () => {
    renderer.draw(tree);
    const image = surface.makeImageSnapshot();
    try {
      return Array.from(
        image.readPixels(0, 0, {
          width: 48,
          height: 48,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        })!,
      );
    } finally {
      image.delete();
    }
  };
  try {
    const before = pixels();
    expect(tree.rect(icon.id)).toMatchObject({ width: 24, height: 24 });
    expect(
      before.some((value, index) => index % 4 === 0 && value === 255 && before[index + 1] === 0),
    ).toBe(true);
    icon.name("wasm4").size(32);
    mounted.flush();
    const after = pixels();
    expect(tree.rect(icon.id)).toMatchObject({ width: 32, height: 32 });
    expect(after).not.toEqual(before);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("composite Glyph lays out base, inside, and overlay using shared metrics", () => {
  const surface = kit.MakeSurface(48, 48)!;
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      metrics: {
        viewportWidth: 48,
        viewportHeight: 48,
        containingWidth: 48,
        containingHeight: 48,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui" as const, size: 14 },
    },
  };
  const glyph = compositeGlyphFixture();
  const root = new Box().flow("column").w(48).h(48).child(glyph);
  const mounted = root.mount(renderer, target);
  const tree = renderer.tree(root.id);
  try {
    renderer.draw(tree);
    expect(tree.rect(glyph.id)).toMatchObject({ width: 28, height: 28 });
    const layers = glyphIconLayers(
      glyph.state.content.glyph!,
      tree.layout.get(glyph.id).contentRect,
    );
    for (const expected of compositeGlyphGeometry) {
      const layer = layers.find((layer) => layer.role === expected.role)!;
      for (const key of ["left", "top", "width", "height"] as const)
        expect(layer.rect[key]).toBeCloseTo(expected[key], 5);
    }
    glyph.glyphMetrics({ box: 40, icon: 32, inside: 0, overlay: 8, overlayOffset: 1 });
    mounted.flush();
    renderer.draw(tree);
    const updated = glyphIconLayers(
      glyph.state.content.glyph!,
      tree.layout.get(glyph.id).contentRect,
    );
    expect(tree.rect(glyph.id)).toMatchObject({ width: 40, height: 40 });
    expect(updated.find((layer) => layer.role === "inside")?.rect.width).toBe(0);
    expect(updated.find((layer) => layer.role === "overlay")?.rect).toMatchObject({
      left: 31,
      top: 31,
      width: 8,
      height: 8,
    });
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("alias badge wins modifier precedence and retains theme-specific pixels", () => {
  for (const scheme of ["light", "dark"] as const) {
    const surface = kit.MakeSurface(48, 48)!;
    const text = new SkiaText(kit, {});
    const renderer = new SkiaWidgetRenderer();
    const target = {
      kit,
      surface,
      text,
      scale: 1,
      palette: themePalette("light"),
      environment: {
        metrics: {
          viewportWidth: 48,
          viewportHeight: 48,
          containingWidth: 48,
          containingHeight: 48,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
        typography: { family: "ui" as const, size: 14 },
      },
    };
    const glyph = new Glyph(null, {
      box: 28,
      icon: 24,
      isAlias: true,
      isShared: true,
      isSyncing: true,
    });
    const mounted = glyph.mount(renderer, {
      ...target,
      colorScheme: scheme,
      palette: themePalette(scheme),
      left: 4,
      top: 4,
    });
    const tree = renderer.tree(glyph.id);
    try {
      renderer.draw(tree);
      const badge = glyphBadge(glyph.state.content.glyph!, tree.layout.get(glyph.id).contentRect)!;
      expect(badge.kind).toBe("alias");
      expect(badge.box).toMatchObject({ left: -2, top: 19, width: 11, height: 11 });
      expect(badge.symbol).toMatchObject({ left: 0, top: 21, width: 7, height: 7 });
      const image = surface.makeImageSnapshot();
      try {
        const rgba = image.readPixels(5, 26, {
          width: 1,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        })!;
        expect(Array.from(rgba)).toEqual([...themePalette(scheme).foreground.rgb, 255]);
      } finally {
        image.delete();
      }
    } finally {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    }
  }
});
