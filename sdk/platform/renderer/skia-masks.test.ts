import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { iconAtlasPictures, SkiaMasks } from "./skia-masks.ts";
import { SkiaIcons } from "./skia-icons.ts";
import { windowPictures } from "./skia-picture-budget.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const source = "img/icons/pixelarticons/cache-test.svg";
const svg = new TextEncoder().encode('<svg viewBox="0 0 24 24"><path d="M0 0h12v24H0z"/></svg>');
const rect = { left: 0, top: 0, right: 24, bottom: 24, width: 24, height: 24 };
const color = { rgb: [23, 45, 67] as [number, number, number], opacity: 1 };

test("Glyphs masks share one source parse and vector across windows and tile lifetimes", async () => {
  let reads = 0;
  const read = async () => {
    reads++;
    return svg;
  };
  const first = new SkiaMasks(kit, read);
  const second = new SkiaMasks(kit, read);
  const highDpr = new SkiaMasks(kit, read, undefined, undefined, undefined, () => 2);
  const icons = new SkiaIcons(kit, read);
  const before = { ...first.cache.stats };
  const surface = kit.MakeSurface(24, 24)!;
  const waitForAtlas = async (width: number, height: number, dpr: number) => {
    for (let i = 0; i < 100; i++) {
      const atlas = first.cache.atlas(source, width, height, dpr);
      if (atlas) return atlas;
      await Bun.sleep(5);
    }
    return null;
  };
  try {
    expect((await first.set(1, source)).state).toBe("ready");
    await icons.load(source); // the ordinary named-icon painter uses the same artwork
    expect((await second.set(2, source)).state).toBe("ready"); // second window
    expect(first.cache.references.get(source)).toBe(3);
    first.delete(1); // scroll away
    expect(first.cache.references.get(source)).toBe(2);
    expect((await first.set(3, source)).state).toBe("ready"); // scroll back
    first.delete(3); // filter to another set
    expect((await first.set(4, source)).state).toBe("ready"); // clear filter
    expect(reads).toBe(1);
    expect(first.cache.stats.sourceReads - before.sourceReads).toBe(1);
    expect(first.cache.stats.parses - before.parses).toBe(1);
    expect(first.cache.stats.vectorBuilds - before.vectorBuilds).toBe(1);
    expect(first.cache.stats.rasterMisses - before.rasterMisses).toBe(0);
    surface.getCanvas().clear(kit.TRANSPARENT);
    first.draw(4, surface.getCanvas(), rect, color);
    expect((await waitForAtlas(24, 24, 1))?.sprite(source, true)).not.toBeNull();
    surface.getCanvas().clear(kit.TRANSPARENT);
    first.draw(4, surface.getCanvas(), rect, color);
    const left = surface.getCanvas().readPixels(2, 12, {
      width: 1,
      height: 1,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    })!;
    const right = surface.getCanvas().readPixels(20, 12, {
      width: 1,
      height: 1,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    })!;
    expect(Array.from(left)).toEqual([23, 45, 67, 255]);
    expect(Array.from(right)).toEqual([0, 0, 0, 0]);
    const beforeTint = first.cache.stats.atlasHits;
    surface.getCanvas().clear(kit.TRANSPARENT);
    first.draw(4, surface.getCanvas(), rect, { rgb: [70, 50, 30], opacity: 1 });
    expect(first.cache.stats.atlasHits - beforeTint).toBe(1);
    expect(
      Array.from(
        surface.getCanvas().readPixels(2, 12, {
          width: 1,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        })!,
      ),
    ).toEqual([70, 50, 30, 255]);
    for (let i = 0; i < 100 && first.cache.atlasJobs.size; i++) await Bun.sleep(5);
    const atlas = first.cache.atlas(source, 24, 24, 1)!;
    iconAtlasPictures.forget(atlas);
    atlas.releasePicture();
    expect((await second.set(5, source)).state).toBe("ready");
    first.draw(4, surface.getCanvas(), rect, color);
    expect(await waitForAtlas(24, 24, 1)).not.toBeNull();
    expect((await highDpr.set(6, source)).state).toBe("ready");
    highDpr.draw(6, surface.getCanvas(), rect, color);
    expect(await waitForAtlas(48, 48, 2)).not.toBeNull();
    expect(reads).toBe(1);
  } finally {
    first.dispose();
    second.dispose();
    highDpr.dispose();
    icons.dispose();
    surface.dispose();
  }
});

test("the atlas uses the painted size and not an authored width hint", async () => {
  const source = "img/icons/pixelarticons/painted-size.svg";
  const restored: string[] = [];
  const masks = new SkiaMasks<string>(
    kit,
    async () => svg,
    undefined,
    undefined,
    (id) => restored.push(id),
  );
  const surface = kit.MakeSurface(24, 24)!;
  try {
    expect((await masks.set(source, source)).state).toBe("ready");
    const small = { left: 0, top: 0, right: 22, bottom: 22, width: 22, height: 22 };
    masks.draw(source, surface.getCanvas(), small, color);
    for (let i = 0; i < 100 && !masks.cache.atlas(source, 22, 22, 1); i++) await Bun.sleep(5);
    expect(masks.cache.atlas(source, 22, 22, 1)).not.toBeNull();
    expect(masks.cache.atlas(source, 24, 24, 1)).toBeNull();
    expect(restored).toEqual([]);
    expect(masks.cache.atlas(source, 22, 22, 1)?.sprite(source, true)).not.toBeNull();
    const before = masks.cache.stats.atlasHits;
    masks.draw(source, surface.getCanvas(), small, color);
    expect(masks.cache.stats.atlasHits - before).toBe(1);
  } finally {
    masks.dispose();
    surface.dispose();
  }
});

test("atlas changes advance the retained picture generation", async () => {
  const asset = "img/icons/pixelarticons/picture-source.svg";
  const masks = new SkiaMasks<string>(kit, async () => svg);
  const surface = kit.MakeSurface(24, 24)!;
  try {
    expect((await masks.set(asset, asset)).state).toBe("ready");
    const beforeFill = masks.cache.atlasRevision;
    masks.draw(asset, surface.getCanvas(), rect, color);
    for (let i = 0; i < 100 && !masks.cache.atlas(asset, 24, 24, 1); i++) await Bun.sleep(5);
    const atlas = masks.cache.atlas(asset, 24, 24, 1)!;
    expect(masks.cache.atlasRevision).toBeGreaterThan(beforeFill);
    const beforeSnapshot = masks.cache.atlasRevision;
    expect(atlas.sprite(asset, true)).not.toBeNull();
    expect(masks.cache.atlasRevision).toBeGreaterThan(beforeSnapshot);
    const beforeEviction = masks.cache.atlasRevision;
    iconAtlasPictures.forget(atlas);
    atlas.releasePicture();
    expect(masks.cache.atlasRevision).toBeGreaterThan(beforeEviction);
  } finally {
    masks.dispose();
    surface.dispose();
  }
});

test("a new sprite preserves another window's atlas variant and a frozen verifier cannot snapshot", async () => {
  const first = "img/icons/pixelarticons/window-first.svg";
  const second = "img/icons/pixelarticons/window-second.svg";
  const masks = new SkiaMasks<string>(kit, async () => svg);
  const surface = kit.MakeSurface(24, 24)!;
  try {
    expect((await masks.set(first, first)).state).toBe("ready");
    expect((await masks.set(second, second)).state).toBe("ready");
    const firstVariants = new Set<string>();
    masks.cache.collectAtlasVariants(firstVariants, () =>
      masks.draw(first, surface.getCanvas(), rect, color),
    );
    expect(firstVariants.size).toBe(1);
    await Promise.all(masks.cache.atlasJobs.values());
    const firstAtlas = masks.cache.atlas(first, 24, 24, 1)!;
    const firstImage = firstAtlas.sprite(first, true)?.image;
    expect(firstImage).toBeDefined();
    const firstVariant = [...firstVariants][0]!;
    const firstVersion = masks.cache.atlasVersion(firstVariant);
    const secondVariants = new Set<string>();
    masks.cache.collectAtlasVariants(secondVariants, () =>
      masks.draw(second, surface.getCanvas(), rect, color),
    );
    await Promise.all(masks.cache.atlasJobs.values());
    const secondVariant = [...secondVariants][0]!;
    expect(masks.cache.atlas(second, 24, 24, 1)).toBe(firstAtlas);
    expect(masks.cache.atlasVersion(firstVariant)).toBe(firstVersion);
    expect(
      masks.cache.withoutAtlasChanges(() =>
        firstAtlas.sprite(first, false, masks.cache.atlasSnapshotsFrozen),
      )?.image,
    ).toBe(firstImage);
    expect(
      masks.cache.withoutAtlasChanges(() =>
        firstAtlas.sprite(second, false, masks.cache.atlasSnapshotsFrozen),
      ),
    ).toBeNull();
    const beforeSnapshot = masks.cache.atlasVersion(secondVariant);
    expect(firstAtlas.sprite(second, true)).not.toBeNull();
    expect(masks.cache.atlasVersion(secondVariant)).toBeGreaterThan(beforeSnapshot);
    expect(masks.cache.atlasVersion(firstVariant)).toBe(firstVersion);
  } finally {
    masks.dispose();
    surface.dispose();
  }
});

test("an evicted source rebuilds in the sliced queue while its atlas sprite remains visible", async () => {
  const masks = new SkiaMasks(kit, async () => svg);
  const surface = kit.MakeSurface(24, 24)!;
  try {
    expect((await masks.set(1, source)).state).toBe("ready");
    masks.draw(1, surface.getCanvas(), rect, color);
    await Promise.all(masks.cache.atlasJobs.values());
    expect(masks.cache.atlas(source, 24, 24, 1)?.sprite(source, true)).not.toBeNull();
    const entry = masks.cache.ready.get(source)!;
    const builds = masks.cache.stats.vectorBuilds;
    windowPictures.forget(entry);
    entry.releasePicture();
    surface.getCanvas().clear(kit.TRANSPARENT);
    masks.draw(1, surface.getCanvas(), rect, color);
    expect(masks.cache.stats.vectorBuilds).toBe(builds);
    expect(masks.cache.rebuilding.has(source)).toBe(true);
    const pixel = surface.getCanvas().readPixels(2, 12, {
      width: 1,
      height: 1,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    })!;
    expect(Array.from(pixel)).toEqual([23, 45, 67, 255]);
    await masks.cache.rebuilding.get(source);
    expect(masks.cache.stats.vectorBuilds).toBe(builds + 1);
  } finally {
    masks.dispose();
    surface.dispose();
  }
});

test("small atlas pages charge their actual area and are pruned on eviction", async () => {
  const masks = new SkiaMasks(kit, async () => svg);
  const surface = kit.MakeSurface(24, 24)!;
  try {
    expect((await masks.set(1, source)).state).toBe("ready");
    const windowBytes = windowPictures.bytes;
    masks.draw(1, surface.getCanvas(), rect, color);
    await Promise.all(masks.cache.atlasJobs.values());
    const atlas = masks.cache.atlas(source, 24, 24, 1)!;
    expect(atlas.sideX * atlas.sideY * 8).toBeLessThan(512 * 512 * 8);
    expect(atlas.sideX).toBe(128);
    expect(windowPictures.bytes).toBe(windowBytes);
    expect(iconAtlasPictures.bytes).toBeGreaterThan(0);
    iconAtlasPictures.forget(atlas);
    atlas.releasePicture();
    expect(masks.cache.atlas(source, 24, 24, 1)).toBeNull();
    expect(masks.cache.atlases.size).toBe(0);
  } finally {
    masks.dispose();
    surface.dispose();
  }
});

test("arbitrary URL sources are released at their last widget reference", async () => {
  const encodedSurface = kit.MakeSurface(2, 2)!;
  const snapshot = encodedSurface.makeImageSnapshot();
  const png = snapshot.encodeToBytes()!;
  snapshot.delete();
  encodedSurface.dispose();
  let reads = 0;
  const masks = new SkiaMasks(kit, async () => {
    reads++;
    return png;
  });
  const cache = masks.cache;
  try {
    expect((await masks.set(1, "data:one")).state).toBe("ready");
    expect(cache.ready.has("data:one")).toBe(true);
    expect((await masks.set(1, "data:two")).state).toBe("ready");
    expect(cache.ready.has("data:one")).toBe(false);
    expect(cache.references.get("data:two")).toBe(1);
    masks.delete(1);
    expect(cache.ready.size).toBe(0);
    expect(cache.entries.size).toBe(0);
    expect(reads).toBe(2);
  } finally {
    masks.dispose();
  }
});

test("disposing during a source read cannot install an unowned mask", async () => {
  let finish!: (bytes: Uint8Array) => void;
  const read = () => new Promise<Uint8Array>((resolve) => (finish = resolve));
  const masks = new SkiaMasks(kit, read);
  const cache = masks.cache;
  const pending = masks.set(1, "data:late");
  masks.dispose();
  finish(svg);
  expect((await pending).state).toBe("cancelled");
  expect(cache.ready.size).toBe(0);
  expect(cache.entries.size).toBe(0);
});

test("a native facade without drawPicture uses the raster decoder", async () => {
  const nativeShape = Object.create(kit) as typeof kit;
  nativeShape.MakeSurface = (width: number, height: number) => {
    const surface = kit.MakeSurface(width, height);
    if (!surface) return surface;
    return new Proxy(surface, {
      get(target, property) {
        if (property === "getCanvas")
          return () =>
            new Proxy(target.getCanvas(), {
              get(canvas, method) {
                return method === "drawPicture" ? undefined : Reflect.get(canvas, method);
              },
            });
        return Reflect.get(target, property);
      },
    });
  };
  let rasterizations = 0;
  const masks = new SkiaMasks(
    nativeShape,
    async () => svg,
    undefined,
    async () => {
      rasterizations++;
      const data = new Uint8ClampedArray(24 * 24 * 4);
      for (let y = 0; y < 24; y++) for (let x = 0; x < 12; x++) data[(y * 24 + x) * 4 + 3] = 255;
      return { width: 24, height: 24, data };
    },
  );
  const surface = kit.MakeSurface(24, 24)!;
  try {
    expect((await masks.set(1, source)).state).toBe("ready");
    expect(masks.cache.ready.get(source)?.mask?.kind).toBe("image");
    expect(rasterizations).toBe(1);
    masks.draw(1, surface.getCanvas(), rect, color);
    expect(
      Array.from(
        surface.getCanvas().readPixels(2, 12, {
          width: 1,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        })!,
      ),
    ).toEqual([23, 45, 67, 255]);
  } finally {
    masks.dispose();
    surface.dispose();
  }
});

test("vector source raster and atlas pixels match the former raster path under tint changes", async () => {
  const reference = kit.MakeSurface(24, 24)!;
  const path = kit.Path.MakeFromSVGString("M0 0h12v24H0z")!;
  const ink = new kit.Paint();
  ink.setAntiAlias(true);
  ink.setColor(kit.BLACK);
  reference.getCanvas().drawPath(path, ink);
  path.delete();
  ink.delete();
  const snapshot = reference.makeImageSnapshot();
  const pixels = snapshot.readPixels(0, 0, {
    width: 24,
    height: 24,
    colorType: kit.ColorType.RGBA_8888,
    alphaType: kit.AlphaType.Unpremul,
    colorSpace: kit.ColorSpace.SRGB,
  })!;
  snapshot.delete();
  reference.dispose();
  const vector = new SkiaMasks(kit, async () => svg);
  const formerRaster = new SkiaMasks(
    kit,
    async () => svg,
    undefined,
    async () => ({
      width: 24,
      height: 24,
      data: new Uint8ClampedArray(pixels),
    }),
  );
  const vectorSurface = kit.MakeSurface(24, 24)!;
  const rasterSurface = kit.MakeSurface(24, 24)!;
  const oldSource = "data:former-raster.svg";
  try {
    expect((await vector.set(1, source)).state).toBe("ready");
    expect((await formerRaster.set(2, oldSource)).state).toBe("ready");
    vector.draw(1, vectorSurface.getCanvas(), rect, color);
    await Promise.all(vector.cache.atlasJobs.values());
    expect(vector.cache.atlas(source, 24, 24, 1)?.sprite(source, true)).not.toBeNull();
    for (const tint of [
      color,
      { rgb: [230, 200, 190] as [number, number, number], opacity: 1 },
      { rgb: [220, 45, 85] as [number, number, number], opacity: 0.6 },
    ]) {
      vectorSurface.getCanvas().clear(kit.TRANSPARENT);
      rasterSurface.getCanvas().clear(kit.TRANSPARENT);
      vector.draw(1, vectorSurface.getCanvas(), rect, tint);
      formerRaster.draw(2, rasterSurface.getCanvas(), rect, tint);
      const info = {
        width: 24,
        height: 24,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      };
      expect(Array.from(vectorSurface.getCanvas().readPixels(0, 0, info)!)).toEqual(
        Array.from(rasterSurface.getCanvas().readPixels(0, 0, info)!),
      );
    }
  } finally {
    vector.dispose();
    formerRaster.dispose();
    vectorSurface.dispose();
    rasterSurface.dispose();
  }
});

test("fill-opacity is applied once without also matching the opacity attribute", async () => {
  const half = new TextEncoder().encode(
    '<svg viewBox="0 0 24 24"><path fill-opacity="0.5" d="M0 0h24v24H0z"/></svg>',
  );
  const masks = new SkiaMasks(kit, async () => half);
  const surface = kit.MakeSurface(24, 24)!;
  try {
    expect((await masks.set(1, "img/icons/pixelarticons/half-opacity.svg")).state).toBe("ready");
    masks.draw(1, surface.getCanvas(), rect, color);
    const pixel = surface.getCanvas().readPixels(12, 12, {
      width: 1,
      height: 1,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    })!;
    expect(pixel[3]).toBeGreaterThanOrEqual(126);
    expect(pixel[3]).toBeLessThanOrEqual(129);
  } finally {
    masks.dispose();
    surface.dispose();
  }
});
