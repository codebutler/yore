import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { Color } from "../../std/color.ts";
import { Icon } from "../../gui/internal/widgets/icon.ts";
import { glyphBadge } from "./glyph-layout.ts";
import { compositeGlyphFixture, compositeGlyphGeometry } from "../../gui/internal/fixtures/icon.ts";
import { glyphIconLayers } from "./glyph-layout.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
import { expect, setDefaultTimeout, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import type { ColorFilter, Paint, Path } from "../../../vendor/canvaskit/canvaskit.cjs";
import { ICON_ASSETS, lagoonIconAsset } from "./icon-assets.ts";
import { SkiaIcons } from "./skia-icons.ts";
import { SkiaMasks } from "./skia-masks.ts";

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
const readIcon = (source: string): Promise<Uint8Array> =>
  readFile(fileURLToPath(new URL(`../../../${source}`, import.meta.url)));
// CanvasKit has no SVG decoder; the browser host supplies these pixels.
// A distinctive sample exercises tint, luminance and image ownership here.
const rasterizeSvg = () => {
  return fixturePromise(() => {
    const data = new Uint8ClampedArray(48 * 48 * 4);
    for (let y = 0; y < 48; y++)
      for (let x = 0; x < 48; x++) {
        const offset = (y * 48 + x) * 4;
        const white = !(x === 24 && y === 24);
        data[offset] = data[offset + 1] = data[offset + 2] = white ? 255 : 0;
        data[offset + 3] = x === 32 && y === 14 ? 140 : 255;
      }
    return { width: 48, height: 48, data };
  });
};
const makeIcons = () => new SkiaIcons(kit, readIcon, undefined, { rasterizeSvg });
const preload = (icons: SkiaIcons, ...names: string[]) =>
  Promise.all(names.map((name) => icons.load(ICON_ASSETS[name as keyof typeof ICON_ASSETS])));

test("unknown icon leaves the frame paintable and warns once", () => {
  const icons = makeIcons();
  const surface = requireFixture(
    kit.MakeSurface(48, 48),
    "skia-icons.test.ts:54: expected kit.MakeSurface(48, 48)",
  );
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...values: unknown[]) => warnings.push(values.join(" "));
  try {
    icons.draw(surface.getCanvas(), "px-no-such-icon", ICON_RECT, RED);
    icons.draw(surface.getCanvas(), "px-no-such-icon", ICON_RECT, RED);
    expect(warnings).toEqual(["[skia-icons] Unknown icon: px-no-such-icon"]);
  } finally {
    console.warn = originalWarn;
    icons.dispose();
    surface.dispose();
  }
});

test("a parsed path is released when native path setup fails", async () => {
  const icons = makeIcons();
  await preload(icons, "pin");
  const surface = requireFixture(
    kit.MakeSurface(48, 48),
    "skia-icons.test.ts:72: expected kit.MakeSurface(48, 48)",
  );
  const sample = requireFixture(
    kit.Path.MakeFromSVGString("M0 0h1v1z"),
    'skia-icons.test.ts:73: expected kit.Path.MakeFromSVGString("M0 0h1v1z")',
  );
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
    expect(() => {
      icons.draw(surface.getCanvas(), "pin", ICON_RECT, RED);
    }).toThrow("injected path setup failure");
    expect(deletes).toBe(1);
    expect(icons.resourceCount).toBe(1);
  } finally {
    prototype.setFillType = originalSetFillType;
    prototype.delete = originalDelete;
    icons.dispose();
    surface.dispose();
  }
});

test("tint is released when luminance filter acquisition fails", async () => {
  const icons = makeIcons();
  await preload(icons, "tic80");
  const surface = requireFixture(
    kit.MakeSurface(48, 48),
    "skia-icons.test.ts:103: expected kit.MakeSurface(48, 48)",
  );
  const sample = kit.ColorFilter.MakeBlend(kit.RED, kit.BlendMode.SrcIn);
  const prototype = Object.getPrototypeOf(sample) as Pick<ColorFilter, "delete">;
  sample.delete();
  const originalDelete = prototype.delete;
  // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
  // oxlint-disable-next-line typescript/unbound-method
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
    expect(() => {
      icons.draw(surface.getCanvas(), "tic80", ICON_RECT, RED);
    }).toThrow("injected luminance filter failure");
    expect(deletes).toBe(1);
  } finally {
    kit.ColorFilter.MakeLuma = originalMakeLuma;
    prototype.delete = originalDelete;
    icons.dispose();
    surface.dispose();
  }
});

test("filters and layer paint are released when layer setup fails", async () => {
  const icons = makeIcons();
  await preload(icons, "tic80");
  const surface = requireFixture(
    kit.MakeSurface(48, 48),
    "skia-icons.test.ts:133: expected kit.MakeSurface(48, 48)",
  );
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
    expect(() => {
      icons.draw(surface.getCanvas(), "tic80", ICON_RECT, RED);
    }).toThrow("injected layer setup failure");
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

test("Lagoon sprites keep their source colors and follow live accent changes", async () => {
  let lagoon = true;
  const icons = new SkiaIcons(kit, readIcon, undefined, { rasterizeSvg }, undefined, () => lagoon);
  const surface = requireFixture(kit.MakeSurface(48, 48), "expected a sprite surface");
  try {
    for (const name of Object.keys(ICON_ASSETS)) {
      const sprite = lagoonIconAsset(name);
      if (sprite) await icons.load(sprite);
    }
    await preload(icons, "github");
    const sample = () => {
      const canvas = surface.getCanvas();
      canvas.clear(kit.TRANSPARENT);
      icons.draw(canvas, "px-github", ICON_RECT, RED);
      return Array.from(
        requireFixture(
          canvas.readPixels(4, 4, {
            width: 1,
            height: 1,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "expected a sprite pixel",
        ),
      );
    };
    // The fixture decodes a white pixel for both SVGs. Only the mask takes RED.
    expect(sample()).toEqual([255, 255, 255, 255]);
    lagoon = false;
    expect(sample()).toEqual([255, 0, 0, 255]);
  } finally {
    icons.dispose();
    surface.dispose();
  }
});

test("every named icon paints and cached native paths are released", async () => {
  const icons = makeIcons(),
    surface = requireFixture(
      kit.MakeSurface(48, 48),
      "skia-icons.test.ts:176: expected kit.MakeSurface(48, 48)",
    );
  try {
    await Promise.all([...new Set(Object.values(ICON_ASSETS))].map((asset) => icons.load(asset)));
    // First paints request size-specific atlas sprites. Verify after those
    // asynchronous resources have arrived, as a real frame scheduler does.
    for (const name of Object.keys(ICON_ASSETS))
      icons.draw(surface.getCanvas(), name, ICON_RECT, RED);
    const masks = new SkiaMasks(kit, readIcon);
    try {
      await Promise.all(masks.cache.atlasJobs.values());
    } finally {
      masks.dispose();
    }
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
        const pixels = requireFixture(
          image.readPixels(0, 0, {
            width: 48,
            height: 48,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "skia-icons.test.ts:199: expected image.readPixels(0, 0, { width: 48, height: 48, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB",
        );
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

test("luminance icons preserve black cutouts and translucent white strokes and fills", async () => {
  const icons = makeIcons(),
    surface = requireFixture(
      kit.MakeSurface(48, 48),
      "skia-icons.test.ts:224: expected kit.MakeSurface(48, 48)",
    );
  await preload(icons, "tic80", "wasm4");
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
        requireFixture(
          image.readPixels(x, y, {
            width: 1,
            height: 1,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "skia-icons.test.ts:239: expected image.readPixels(x, y, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, ",
        ),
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

test("mounted Icon uses em geometry, inherits tint, and updates its retained name", async () => {
  const surface = requireFixture(
    kit.MakeSurface(48, 48),
    "skia-icons.test.ts:266: expected kit.MakeSurface(48, 48)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const reads: Promise<Uint8Array>[] = [];
  const target = {
    kit,
    surface,
    text,
    assets: {
      read: (source: string) => {
        const pending = readIcon(source);
        reads.push(pending);
        return pending;
      },
      rasterizeSvg,
    },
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
        requireFixture(
          image.readPixels(0, 0, {
            width: 48,
            height: 48,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "skia-icons.test.ts:311: expected image.readPixels(0, 0, { width: 48, height: 48, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB",
        ),
      );
    } finally {
      image.delete();
    }
  };
  try {
    renderer.draw(tree);
    await Promise.all(reads);
    let before = pixels();
    for (
      let i = 0;
      i < 100 &&
      !before.some((value, index) => index % 4 === 0 && value === 255 && before[index + 1] === 0);
      i++
    ) {
      await Bun.sleep(5);
      before = pixels();
    }
    expect(tree.rect(icon.id)).toMatchObject({ width: 24, height: 24 });
    expect(
      before.some((value, index) => index % 4 === 0 && value === 255 && before[index + 1] === 0),
    ).toBe(true);
    icon.name("wasm4").size(32);
    mounted.flush();
    renderer.draw(tree);
    await Promise.all(reads);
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
  const surface = requireFixture(
    kit.MakeSurface(48, 48),
    "skia-icons.test.ts:355: expected kit.MakeSurface(48, 48)",
  );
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
      requireFixture(
        glyph.state.content.glyph,
        "skia-icons.test.ts:385: expected glyph.state.content.glyph",
      ),
      tree.layout.get(glyph.id).contentRect,
    );
    for (const expected of compositeGlyphGeometry) {
      const layer = requireFixture(
        layers.find((layer) => layer.role === expected.role),
        "skia-icons.test.ts:389: expected layers.find((layer) => layer.role === expected.role)",
      );
      for (const key of ["left", "top", "width", "height"] as const)
        expect(layer.rect[key]).toBeCloseTo(expected[key], 5);
    }
    glyph.metrics({ box: 40, icon: 32, inside: 0, overlay: 8, overlayOffset: 1 });
    mounted.flush();
    renderer.draw(tree);
    const updated = glyphIconLayers(
      requireFixture(
        glyph.state.content.glyph,
        "skia-icons.test.ts:397: expected glyph.state.content.glyph",
      ),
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

for (const { scale, size, scheme } of [
  ...[0.1, 0.25, 1, 1.5, 2].map((scale) => ({ scale, size: 48, scheme: "light" as const })),
  { scale: 1, size: 16, scheme: "dark" as const },
  { scale: 2, size: 128, scheme: "dark" as const },
])
  test(`bounded glyph filter inputs preserve ${String(size)}px ${scheme} shadow and halo pixels at scale ${String(scale)}`, async () => {
    const side = (scale < 0.25 ? 240 : 180) * scale;
    const originX = scale < 0.25 ? 100 : 35;
    const originY = scale < 0.25 ? 100 : 31.25;
    const surface = requireFixture(
      kit.MakeSurface(side, side),
      "skia-icons.test.ts:424: expected kit.MakeSurface(side, side)",
    );
    const text = new SkiaText(kit, {});
    const renderer = new SkiaWidgetRenderer();
    const reads: Promise<Uint8Array>[] = [];
    const glyph = new Icon(
      { base: "px-folder", inside: "px-mail", overlay: "px-play" },
      { box: size, icon: size * 0.75, overlay: (size * 20) / 48, shadow: Color.rgb(30, 50, 90) },
    );
    const root = new Box().w(Math.max(100, size)).h(Math.max(100, size)).child(glyph);
    const mounted = root.mount(renderer, {
      kit,
      surface,
      text,
      scale,
      palette: themePalette(scheme),
      assets: {
        read: (source: string) => {
          const pending = readIcon(source);
          reads.push(pending);
          return pending;
        },
        rasterizeSvg,
      },
      environment: {
        metrics: {
          viewportWidth: 180,
          viewportHeight: 180,
          containingWidth: 180,
          containingHeight: 180,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
        typography: { family: "ui", size: 14 },
      },
    });
    const tree = renderer.tree(root.id);
    const canvas = surface.getCanvas();
    const draw = (
      unbounded: boolean,
      recorded: boolean,
      offset: number,
      clipShift = 0,
      noFilters = false,
      clipShiftY = clipShift,
    ) => {
      const recorder = recorded ? new kit.PictureRecorder() : null;
      const target = recorder
        ? recorder.beginRecording(kit.LTRBRect(-100, -100, 200, 200))
        : canvas;
      // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
      // oxlint-disable-next-line typescript/unbound-method
      const saveLayer = target.saveLayer;
      let bounded = 0;
      target.saveLayer = function (paint, bounds, ...rest) {
        if (bounds) bounded++;
        if (noFilters) paint?.setImageFilter(null);
        return saveLayer.call(this, paint, unbounded ? undefined : bounds, ...rest);
      };
      canvas.clear(kit.Color(220, 230, 240));
      canvas.save();
      if (clipShift || clipShiftY)
        canvas.clipRect(
          kit.LTRBRect(clipShift, clipShiftY, side, side),
          kit.ClipOp.Intersect,
          false,
        );
      canvas.scale(scale, scale);
      canvas.translate(originX + offset, originY + offset);
      try {
        tree.masks.cache.withoutAtlasChanges(() => {
          tree.painter.paint(target, tree.scene, tree.layout);
        });
        if (recorder) {
          const picture = recorder.finishRecordingAsPicture();
          try {
            canvas.drawPicture(picture);
          } finally {
            picture.delete();
          }
        }
      } finally {
        target.saveLayer = saveLayer;
        recorder?.delete();
        canvas.restore();
      }
      surface.flush();
      const pixels = requireFixture(
        canvas.readPixels(0, 0, {
          width: side,
          height: side,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-icons.test.ts:509: expected canvas.readPixels(0, 0, { width: side, height: side, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace",
      );
      return { bounded, pixels };
    };
    try {
      renderer.draw(tree);
      await Promise.all(reads);
      // Wait for actual source/atlas work, not a wall-clock interval near the
      // 200 ms quiet timer. Both oracle arms must use the same settled sprites.
      await Promise.all(tree.masks.cache.entries.values());
      renderer.draw(tree);
      await Promise.all(tree.masks.cache.atlasJobs.values());
      for (const pages of tree.masks.cache.atlases.values())
        for (const page of pages) page.snapshot();
      renderer.draw(tree);
      for (const atlas of [false, true]) {
        Object.defineProperty(tree.masks.cache, "atlasEnabled", {
          value: atlas,
          configurable: true,
        });
        for (const rotation of [0, 17]) {
          glyph.rotate(rotation);
          mounted.flush();
          tree.flush();
          for (const recorded of [false, true])
            for (const offset of [0, 7.25]) {
              const beforeHits = tree.masks.cache.stats.drawHits;
              const beforeAtlas = tree.masks.cache.stats.atlasHits;
              const reference = draw(true, recorded, offset);
              const hits = tree.masks.cache.stats.drawHits - beforeHits;
              expect(hits).toBeGreaterThan(0);
              const atlasHits = tree.masks.cache.stats.atlasHits - beforeAtlas;
              if (atlas) {
                expect(atlasHits).toBeGreaterThan(0);
                if (size * 0.75 * scale <= 128) expect(atlasHits).toBe(hits);
              } else expect(atlasHits).toBe(0);
              const repeated = draw(true, recorded, offset);
              expect(repeated.pixels.every((v, i) => v === reference.pixels[i])).toBe(true);
              const result = draw(false, recorded, offset);
              expect(result.bounded).toBe(rotation === 0 ? 3 : 0);
              if (rotation !== 0) {
                expect(result.pixels.every((v, i) => v === reference.pixels[i])).toBe(true);
                continue;
              }
              const item = tree.layout.get(glyph.id);
              const [a, b, c, d, e, f] = item.transform;
              const contentRects = glyphIconLayers(
                requireFixture(
                  glyph.state.content.glyph,
                  "skia-icons.test.ts:561: expected glyph.state.content.glyph",
                ),
                item.contentRect,
              ).map((layer) => layer.rect);
              const insideContent = (x: number, y: number) => {
                const localX = (x + 0.5) / scale - originX - offset - e;
                const localY = (y + 0.5) / scale - originY - offset - f;
                const determinant = a * d - b * c;
                const px = (d * localX - c * localY) / determinant;
                const py = (-b * localX + a * localY) / determinant;
                // One device pixel covers edge antialiasing, including rotation.
                const fringe = 1 / scale;
                return contentRects.some(
                  (r) =>
                    px >= r.left - fringe &&
                    px <= r.right + fringe &&
                    py >= r.top - fringe &&
                    py <= r.bottom + fringe,
                );
              };
              const interior = Uint8Array.from({ length: side * side }, (_, pixel) =>
                Number(insideContent(pixel % side, Math.floor(pixel / side))),
              );
              let maximum = 0,
                exteriorMaximum = 0,
                painted = 0;
              for (let i = 0; i < result.pixels.length; i++) {
                const delta = Math.abs(result.pixels[i] - reference.pixels[i]);
                maximum = Math.max(maximum, delta);
                if (!interior[Math.floor(i / 4)])
                  exteriorMaximum = Math.max(exteriorMaximum, delta);
                if (i % 4 === 0 && reference.pixels[i] !== 220) painted++;
              }
              expect(painted).toBeGreaterThan((size * size * scale * scale) / 25);
              expect(
                exteriorMaximum,
                JSON.stringify({ scale, rotation, recorded, offset, kind: "outside-content" }),
              ).toBe(0);
              const plain = draw(true, recorded, offset, 0, true);
              const boundedPlain = draw(false, recorded, offset, 0, true);
              let plainMax = 0,
                plainExterior = 0;
              for (let i = 0; i < plain.pixels.length; i++) {
                const delta = Math.abs(plain.pixels[i] - boundedPlain.pixels[i]);
                plainMax = Math.max(plainMax, delta);
                if (!interior[Math.floor(i / 4)]) plainExterior = Math.max(plainExterior, delta);
              }
              expect(plainExterior).toBe(0);
              // Changing the clip origin already changes quantization inside
              // unbounded glyph layers. Compare against that measured envelope;
              // shadow pixels outside content must remain exact above.
              let clipMaximum = 0,
                plainClipMaximum = 0;
              const shifts = [
                [1, 1],
                [2, 2],
                [3, 3],
                [4, 4],
              ];
              for (let x = 0; x < 8; x++)
                for (let y = 0; y < 8; y++) if (x !== y || x > 4) shifts.push([x, y]);
              const safeShift = Math.floor((originY + offset - 4) * scale);
              const safeShifts = shifts.filter(([x, y]) => x < safeShift && y < safeShift);
              for (const [index, [x, y]] of safeShifts.entries()) {
                // Expand to independent phases when the quick diagonal sample
                // does not cover this raster path's observed quantization.
                if (index >= 4 && maximum <= Math.max(1, clipMaximum) && plainMax <= 1) break;
                const shifted = draw(true, recorded, offset, x, false, y);
                const shiftedPlain = draw(true, recorded, offset, x, true, y);
                for (let i = 0; i < reference.pixels.length; i++) {
                  clipMaximum = Math.max(
                    clipMaximum,
                    Math.abs(reference.pixels[i] - shifted.pixels[i]),
                  );
                  plainClipMaximum = Math.max(
                    plainClipMaximum,
                    Math.abs(plain.pixels[i] - shiftedPlain.pixels[i]),
                  );
                }
              }
              expect(clipMaximum).toBeLessThanOrEqual(4);
              expect(plainClipMaximum).toBeLessThanOrEqual(1);
              // The nested tint layer can change quantization by one even when
              // integer clip shifts do not reach its layer-space phase.
              expect(plainMax).toBeLessThanOrEqual(1);
              expect(
                maximum,
                JSON.stringify({ scale, rotation, recorded, offset, atlas }),
              ).toBeLessThanOrEqual(Math.max(1, clipMaximum));
            }
        }
      }
    } finally {
      Object.defineProperty(tree.masks.cache, "atlasEnabled", { value: true, configurable: true });
      mounted.dispose();
      text.dispose();
      surface.dispose();
    }
  });

test("alias badge wins modifier precedence and retains theme-specific pixels", async () => {
  for (const scheme of ["light", "dark"] as const) {
    const surface = requireFixture(
      kit.MakeSurface(48, 48),
      "skia-icons.test.ts:662: expected kit.MakeSurface(48, 48)",
    );
    const text = new SkiaText(kit, {});
    const renderer = new SkiaWidgetRenderer();
    const reads: Promise<Uint8Array>[] = [];
    const target = {
      kit,
      surface,
      text,
      assets: {
        read: (source: string) => {
          const pending = readIcon(source);
          reads.push(pending);
          return pending;
        },
        rasterizeSvg,
      },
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
    const glyph = new Icon(null, {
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
      await Promise.all(reads);
      renderer.draw(tree);
      const badge = requireFixture(
        glyphBadge(
          requireFixture(
            glyph.state.content.glyph,
            "skia-icons.test.ts:712: expected glyph.state.content.glyph",
          ),
          tree.layout.get(glyph.id).contentRect,
        ),
        "skia-icons.test.ts:712: expected glyphBadge(glyph.state.content.glyph!, tree.layout.get(glyph.id).contentRect)",
      );
      expect(badge.kind).toBe("alias");
      expect(badge.box).toMatchObject({ left: -2, top: 19, width: 11, height: 11 });
      expect(badge.symbol).toMatchObject({ left: 0, top: 21, width: 7, height: 7 });
      const image = surface.makeImageSnapshot();
      try {
        const rgba = requireFixture(
          image.readPixels(5, 26, {
            width: 1,
            height: 1,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "skia-icons.test.ts:718: expected image.readPixels(5, 26, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB,",
        );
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

test("packed artwork snaps to device pixels, not canvas units, on a scaled canvas", async () => {
  // A 30px wrench on a 2x display is 2.5 device pixels per artwork pixel.
  // Snapping its edges to whole canvas units (CSS pixels) drew 2- and
  // 4-pixel-wide strokes where the DOM's icon canvas, which snaps to
  // devicePixelRatio, draws them evenly; so the 2x draw must equal a plain
  // draw at the device size.
  const read = (scale: number, rasterScale: number) => {
    const icons = new SkiaIcons(kit, readIcon, undefined, { rasterizeSvg }, () => rasterScale),
      surface = requireFixture(
        kit.MakeSurface(60, 60),
        "skia-icons.test.ts:745: expected kit.MakeSurface(60, 60)",
      );
    return preload(icons, "wrench").then(() => {
      try {
        const canvas = surface.getCanvas();
        canvas.clear(kit.TRANSPARENT);
        canvas.save();
        canvas.scale(scale, scale);
        const size = 60 / scale;
        icons.draw(
          canvas,
          "wrench",
          { left: 0, top: 0, right: size, bottom: size, width: size, height: size },
          RED,
        );
        canvas.restore();
        const image = surface.makeImageSnapshot();
        try {
          return Array.from(
            requireFixture(
              image.readPixels(0, 0, {
                width: 60,
                height: 60,
                colorType: kit.ColorType.RGBA_8888,
                alphaType: kit.AlphaType.Unpremul,
                colorSpace: kit.ColorSpace.SRGB,
              }),
              "skia-icons.test.ts:763: expected image.readPixels(0, 0, { width: 60, height: 60, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB",
            ),
          ).filter((_, index) => index % 4 === 3);
        } finally {
          image.delete();
        }
      } finally {
        icons.dispose();
        surface.dispose();
      }
    });
  };
  const device = await read(1, 1);
  expect(device.every((alpha) => alpha === 0 || alpha === 255)).toBe(true);
  expect(await read(2, 2)).toEqual(device);
});

// The launch bar's globe was missing from the frame it came in, while the
// desktop showed the same one: the first draw only asked for it.
test("an icon another window has is drawn the first time it is asked for", async () => {
  const other = makeIcons();
  let repaints = 0;
  const icons = new SkiaIcons(kit, readIcon, () => repaints++, { rasterizeSvg });
  const surface = requireFixture(kit.MakeSurface(48, 48), "a surface");
  try {
    await preload(other, "globe");
    icons.collectBlankDraws();
    icons.draw(surface.getCanvas(), "px-globe", ICON_RECT, RED);
    expect([...icons.takeBlankDraws()]).toEqual([]);
    const pixels = surface.getCanvas().readPixels(0, 0, {
      width: 48,
      height: 48,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    });
    expect(pixels?.some((value) => value !== 0)).toBe(true);
    // It is on screen: nothing is to be drawn again for it.
    await Bun.sleep(0);
    expect(repaints).toBe(0);
  } finally {
    icons.dispose();
    other.dispose();
    surface.dispose();
  }
});
