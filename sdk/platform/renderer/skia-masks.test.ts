import { itemAt } from "../../std/array.ts";
import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { beginMaskFrame, IDLE_ICON_BYTES, iconAtlasPictures, SkiaMasks } from "./skia-masks.ts";
import { SkiaIcons } from "./skia-icons.ts";
import { maskPictures, windowPictures, type PictureOwner } from "./skia-picture-budget.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const source = "img/icons/pixelarticons/cache-test.svg";
const svg = new TextEncoder().encode('<svg viewBox="0 0 24 24"><path d="M0 0h12v24H0z"/></svg>');
const rect = { left: 0, top: 0, right: 24, bottom: 24, width: 24, height: 24 };
const color = { rgb: [23, 45, 67] as [number, number, number], opacity: 1 };

test("atlas page dependencies contain only sampled sprites and restore after nested failures", async () => {
  const masks = new SkiaMasks(kit, () => fixturePromise(() => svg));
  const surface = requireFixture(
    kit.MakeSurface(64, 64),
    "skia-masks.test.ts:19: expected kit.MakeSurface(64, 64)",
  );
  const cache = masks.cache;
  const outer = new Set<PictureOwner>();
  const inner = new Set<PictureOwner>();
  const otherRect = { left: 0, top: 0, right: 32, bottom: 32, width: 32, height: 32 };
  try {
    await masks.set(1, source);
    // Fallback images have no sampled atlas page, even though they enqueue
    // fills and register variants for the raster-generation checks.
    cache.collectAtlasPages(outer, () => {
      masks.draw(1, surface.getCanvas(), rect, color);
    });
    expect(outer.size).toBe(0);
    masks.draw(1, surface.getCanvas(), otherRect, color);
    await Promise.all(cache.atlasJobs.values());
    const first = requireFixture(
      cache.atlas(source, 24, 24, 1),
      "skia-masks.test.ts:32: expected cache.atlas(source, 24, 24, 1)",
    );
    const second = requireFixture(
      cache.atlas(source, 32, 32, 1),
      "skia-masks.test.ts:33: expected cache.atlas(source, 32, 32, 1)",
    );
    expect(first.sprite(source, true)).not.toBeNull();
    expect(second.sprite(source, true)).not.toBeNull();
    cache.collectAtlasPages(outer, () => {
      expect(() =>
        cache.collectAtlasPages(inner, () => {
          masks.draw(1, surface.getCanvas(), otherRect, color);
          throw new Error("recording failed");
        }),
      ).toThrow("recording failed");
      masks.draw(1, surface.getCanvas(), rect, color);
    });
    expect([...outer]).toEqual([first]);
    expect([...inner]).toEqual([second]);
    masks.draw(1, surface.getCanvas(), otherRect, color);
    expect([...outer]).toEqual([first]);
  } finally {
    masks.dispose();
    surface.dispose();
  }
});

test("mask tint resources are reused by value and released once with their owner", async () => {
  let paints = 0,
    paintDeletes = 0,
    filters = 0,
    filterDeletes = 0;
  const tracked = Object.create(kit) as typeof kit;
  Object.defineProperty(tracked, "Paint", {
    value: new Proxy(kit.Paint, {
      construct(target, args) {
        const paint = Reflect.construct(target, args) as InstanceType<typeof kit.Paint>;
        paints++;
        const remove = paint.delete.bind(paint);
        paint.delete = () => {
          paintDeletes++;
          remove();
        };
        return paint;
      },
    }),
  });
  Object.defineProperty(tracked, "ColorFilter", {
    value: {
      ...kit.ColorFilter,
      MakeBlend: (...args: Parameters<typeof kit.ColorFilter.MakeBlend>) => {
        const filter = kit.ColorFilter.MakeBlend(...args);
        filters++;
        const remove = filter.delete.bind(filter);
        filter.delete = () => {
          filterDeletes++;
          remove();
        };
        return filter;
      },
    },
  });
  const masks = new SkiaMasks(tracked, () => fixturePromise(() => svg));
  const surface = requireFixture(
    kit.MakeSurface(24, 24),
    "skia-masks.test.ts:91: expected kit.MakeSurface(24, 24)",
  );
  try {
    masks.cache.atlasEnabled = false;
    await masks.set(1, source);
    paints = paintDeletes = filters = filterDeletes = 0;
    const tint = { rgb: [...color.rgb] as [number, number, number], opacity: 1 };
    for (let i = 0; i < 100; i++) masks.draw(1, surface.getCanvas(), rect, { ...tint });
    expect({ paints, paintDeletes, filters, filterDeletes }).toEqual({
      paints: 1,
      paintDeletes: 0,
      filters: 1,
      filterDeletes: 1,
    });
    // Mutating the same object must invalidate the remembered tint values.
    tint.rgb[0] = 90;
    masks.draw(1, surface.getCanvas(), rect, tint);
    tint.opacity = 0.5;
    masks.draw(1, surface.getCanvas(), rect, tint);
    expect({ paints, filters, filterDeletes }).toEqual({ paints: 1, filters: 3, filterDeletes: 3 });
    masks.dispose();
    masks.dispose();
    masks.draw(1, surface.getCanvas(), rect, color);
    expect({ paints, paintDeletes, filters, filterDeletes }).toEqual({
      paints: 1,
      paintDeletes: 1,
      filters: 3,
      filterDeletes: 3,
    });
  } finally {
    masks.dispose();
    surface.dispose();
  }
});

test("reused mask tints match fresh paints and recorded pictures retain their original tint", async () => {
  const masks = new SkiaMasks(kit, () => fixturePromise(() => svg));
  const surface = requireFixture(
    kit.MakeSurface(80, 80),
    "skia-masks.test.ts:127: expected kit.MakeSurface(80, 80)",
  );
  const canvas = surface.getCanvas();
  const pixels = () =>
    Array.from(
      requireFixture(
        canvas.readPixels(0, 0, {
          width: 80,
          height: 80,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-masks.test.ts:131: expected canvas.readPixels(0, 0, { width: 80, height: 80, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRG",
      ),
    );
  try {
    await masks.set(1, source);
    masks.draw(1, canvas, rect, color);
    await Promise.all(masks.cache.atlasJobs.values());
    requireFixture(
      masks.cache.atlas(source, 24, 24, 1),
      "skia-masks.test.ts:143: expected masks.cache.atlas(source, 24, 24, 1)",
    ).sprite(source, true);
    for (const atlas of [false, true]) {
      masks.cache.atlasEnabled = atlas;
      const hits = masks.cache.stats.atlasHits;
      for (const scale of [1, 1.5, 2])
        for (const rotation of [0, 17]) {
          const fresh = new SkiaMasks(kit, () => fixturePromise(() => svg));
          const recorder = new kit.PictureRecorder();
          try {
            await fresh.set(2, source);
            const tint = { rgb: [91, 37, 203] as [number, number, number], opacity: 0.65 };
            const recorded = recorder.beginRecording(kit.LTRBRect(0, 0, 80, 80));
            recorded.translate(13.5, 7.25);
            recorded.scale(scale, scale);
            recorded.rotate(rotation, 12, 12);
            masks.cache.withoutAtlasChanges(() => {
              masks.draw(1, recorded, rect, tint);
            });
            const picture = recorder.finishRecordingAsPicture();
            try {
              // A later draw mutates the retained paint before picture replay.
              tint.rgb[0] = 7;
              tint.opacity = 0.2;
              masks.draw(1, canvas, rect, tint);
              canvas.clear(kit.TRANSPARENT);
              canvas.drawPicture(picture);
              const reused = pixels();
              canvas.clear(kit.TRANSPARENT);
              canvas.save();
              try {
                canvas.translate(13.5, 7.25);
                canvas.scale(scale, scale);
                canvas.rotate(rotation, 12, 12);
                masks.cache.withoutAtlasChanges(() => {
                  fresh.draw(2, canvas, rect, {
                    rgb: [91, 37, 203],
                    opacity: 0.65,
                  });
                });
              } finally {
                canvas.restore();
              }
              expect(reused.some((channel) => channel !== 0)).toBe(true);
              expect(reused).toEqual(pixels());
            } finally {
              picture.delete();
            }
          } finally {
            fresh.dispose();
            recorder.delete();
          }
        }
      expect(masks.cache.stats.atlasHits > hits).toBe(atlas);
    }
  } finally {
    masks.dispose();
    surface.dispose();
  }
});

test("Glyphs masks share one source parse and vector across windows and tile lifetimes", async () => {
  let reads = 0;
  const read = () => {
    return fixturePromise(() => {
      reads++;
      return svg;
    });
  };
  const first = new SkiaMasks(kit, read);
  const second = new SkiaMasks(kit, read);
  const highDpr = new SkiaMasks(kit, read, undefined, undefined, undefined, () => 2);
  const icons = new SkiaIcons(kit, read);
  const before = { ...first.cache.stats };
  const surface = requireFixture(
    kit.MakeSurface(24, 24),
    "skia-masks.test.ts:212: expected kit.MakeSurface(24, 24)",
  );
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
    const left = requireFixture(
      surface.getCanvas().readPixels(2, 12, {
        width: 1,
        height: 1,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "skia-masks.test.ts:241: expected surface.getCanvas().readPixels(2, 12, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.Co",
    );
    const right = requireFixture(
      surface.getCanvas().readPixels(20, 12, {
        width: 1,
        height: 1,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "skia-masks.test.ts:248: expected surface.getCanvas().readPixels(20, 12, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.C",
    );
    expect(Array.from(left)).toEqual([23, 45, 67, 255]);
    expect(Array.from(right)).toEqual([0, 0, 0, 0]);
    const beforeTint = first.cache.stats.atlasHits;
    surface.getCanvas().clear(kit.TRANSPARENT);
    first.draw(4, surface.getCanvas(), rect, { rgb: [70, 50, 30], opacity: 1 });
    expect(first.cache.stats.atlasHits - beforeTint).toBe(1);
    expect(
      Array.from(
        requireFixture(
          surface.getCanvas().readPixels(2, 12, {
            width: 1,
            height: 1,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "skia-masks.test.ts:263: expected surface.getCanvas().readPixels(2, 12, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.Co",
        ),
      ),
    ).toEqual([70, 50, 30, 255]);
    for (let i = 0; i < 100 && first.cache.atlasJobs.size; i++) await Bun.sleep(5);
    const atlas = requireFixture(
      first.cache.atlas(source, 24, 24, 1),
      "skia-masks.test.ts:273: expected first.cache.atlas(source, 24, 24, 1)",
    );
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
    () => fixturePromise(() => svg),
    undefined,
    undefined,
    (id) => restored.push(id),
  );
  const surface = requireFixture(
    kit.MakeSurface(24, 24),
    "skia-masks.test.ts:302: expected kit.MakeSurface(24, 24)",
  );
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
  const masks = new SkiaMasks<string>(kit, () => fixturePromise(() => svg));
  const surface = requireFixture(
    kit.MakeSurface(24, 24),
    "skia-masks.test.ts:324: expected kit.MakeSurface(24, 24)",
  );
  try {
    expect((await masks.set(asset, asset)).state).toBe("ready");
    const beforeFill = masks.cache.atlasRevision;
    masks.draw(asset, surface.getCanvas(), rect, color);
    for (let i = 0; i < 100 && !masks.cache.atlas(asset, 24, 24, 1); i++) await Bun.sleep(5);
    const atlas = requireFixture(
      masks.cache.atlas(asset, 24, 24, 1),
      "skia-masks.test.ts:330: expected masks.cache.atlas(asset, 24, 24, 1)",
    );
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
  const masks = new SkiaMasks<string>(kit, () => fixturePromise(() => svg));
  const surface = requireFixture(
    kit.MakeSurface(24, 24),
    "skia-masks.test.ts:349: expected kit.MakeSurface(24, 24)",
  );
  try {
    expect((await masks.set(first, first)).state).toBe("ready");
    expect((await masks.set(second, second)).state).toBe("ready");
    const firstVariants = new Map<string, number>();
    masks.cache.collectAtlasVariants(firstVariants, () => {
      masks.draw(first, surface.getCanvas(), rect, color);
    });
    expect(firstVariants.size).toBe(1);
    await Promise.all(masks.cache.atlasJobs.values());
    const firstAtlas = requireFixture(
      masks.cache.atlas(first, 24, 24, 1),
      "skia-masks.test.ts:359: expected masks.cache.atlas(first, 24, 24, 1)",
    );
    const firstImage = firstAtlas.sprite(first, true)?.image;
    expect(firstImage).toBeDefined();
    const firstVariant = requireFixture(
      [...firstVariants.keys()][0],
      "Expected first atlas variant",
    );
    const firstVersion = masks.cache.atlasVersion(firstVariant);
    const secondVariants = new Map<string, number>();
    masks.cache.collectAtlasVariants(secondVariants, () => {
      masks.draw(second, surface.getCanvas(), rect, color);
    });
    await Promise.all(masks.cache.atlasJobs.values());
    const secondVariant = requireFixture(
      [...secondVariants.keys()][0],
      "Expected second atlas variant",
    );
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
  const masks = new SkiaMasks(kit, () => fixturePromise(() => svg));
  const surface = requireFixture(
    kit.MakeSurface(24, 24),
    "skia-masks.test.ts:394: expected kit.MakeSurface(24, 24)",
  );
  try {
    expect((await masks.set(1, source)).state).toBe("ready");
    masks.draw(1, surface.getCanvas(), rect, color);
    await Promise.all(masks.cache.atlasJobs.values());
    expect(masks.cache.atlas(source, 24, 24, 1)?.sprite(source, true)).not.toBeNull();
    const entry = requireFixture(
      masks.cache.ready.get(source),
      "skia-masks.test.ts:400: expected masks.cache.ready.get(source)",
    );
    const builds = masks.cache.stats.vectorBuilds;
    maskPictures.forget(entry);
    entry.releasePicture();
    surface.getCanvas().clear(kit.TRANSPARENT);
    masks.draw(1, surface.getCanvas(), rect, color);
    expect(masks.cache.stats.vectorBuilds).toBe(builds);
    expect(masks.cache.rebuilding.has(source)).toBe(true);
    const pixel = requireFixture(
      surface.getCanvas().readPixels(2, 12, {
        width: 1,
        height: 1,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "skia-masks.test.ts:408: expected surface.getCanvas().readPixels(2, 12, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.Co",
    );
    expect(Array.from(pixel)).toEqual([23, 45, 67, 255]);
    await masks.cache.rebuilding.get(source);
    expect(masks.cache.stats.vectorBuilds).toBe(builds + 1);
  } finally {
    masks.dispose();
    surface.dispose();
  }
});

test("window rasters past the limit never evict icon masks", async () => {
  const masks = new SkiaMasks(kit, () => fixturePromise(() => svg));
  const rasters: PictureOwner[] = [];
  let released = 0;
  try {
    expect((await masks.set(1, source)).state).toBe("ready");
    const entry = requireFixture(
      masks.cache.ready.get(source),
      "skia-masks.test.ts:430: expected masks.cache.ready.get(source)",
    );
    expect(entry.mask).toBeTruthy();
    const chargedToMasks = maskPictures.bytes;
    const chargedToWindows = windowPictures.bytes;
    expect(chargedToMasks).toBeGreaterThan(0);
    // A new frame, then window rasters that alone exceed the soft limit.
    windowPictures.beginFrame();
    maskPictures.beginFrame();
    const each = Math.floor(windowPictures.limit / 4) + 1;
    for (let i = 0; i < 6; i++) {
      const raster: PictureOwner = { releasePicture: () => released++ };
      rasters.push(raster);
      expect(windowPictures.reserve(raster, each)).toBe(true);
    }
    expect(windowPictures.bytes).toBeGreaterThan(windowPictures.limit);
    // The mask lives in its own budget: window pressure never touches it.
    expect(entry.mask).toBeTruthy();
    expect(maskPictures.bytes).toBe(chargedToMasks);
    expect(windowPictures.bytes).toBe(chargedToWindows + each * 6);
    expect(released).toBe(0);
  } finally {
    for (const raster of rasters) windowPictures.forget(raster);
    masks.dispose();
  }
});

test("small atlas pages charge their actual area and are pruned on eviction", async () => {
  const masks = new SkiaMasks(kit, () => fixturePromise(() => svg));
  const surface = requireFixture(
    kit.MakeSurface(24, 24),
    "skia-masks.test.ts:458: expected kit.MakeSurface(24, 24)",
  );
  try {
    expect((await masks.set(1, source)).state).toBe("ready");
    const maskBytes = maskPictures.bytes;
    masks.draw(1, surface.getCanvas(), rect, color);
    await Promise.all(masks.cache.atlasJobs.values());
    const atlas = requireFixture(
      masks.cache.atlas(source, 24, 24, 1),
      "skia-masks.test.ts:464: expected masks.cache.atlas(source, 24, 24, 1)",
    );
    expect(atlas.sideX * atlas.sideY * 8).toBeLessThan(512 * 512 * 8);
    expect(atlas.sideX).toBe(128);
    expect(maskPictures.bytes).toBe(maskBytes);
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
  const encodedSurface = requireFixture(
    kit.MakeSurface(2, 2),
    "skia-masks.test.ts:480: expected kit.MakeSurface(2, 2)",
  );
  const snapshot = encodedSurface.makeImageSnapshot();
  const png = requireFixture(
    snapshot.encodeToBytes(),
    "skia-masks.test.ts:482: expected snapshot.encodeToBytes()",
  );
  snapshot.delete();
  encodedSurface.dispose();
  let reads = 0;
  const masks = new SkiaMasks(kit, () => {
    return fixturePromise(() => {
      reads++;
      return png;
    });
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
  let started!: () => void;
  const reading = new Promise<void>((resolve) => (started = resolve));
  const read = () =>
    new Promise<Uint8Array>((resolve) => {
      finish = resolve;
      started();
    });
  const masks = new SkiaMasks(kit, read);
  const cache = masks.cache;
  const pending = masks.set(1, "data:late");
  await reading;
  masks.dispose();
  finish(svg);
  expect((await pending).state).toBe("cancelled");
  expect(cache.ready.size).toBe(0);
  expect(cache.entries.size).toBe(0);
});

test("disposing before a queued source starts skips the read and settles cancellation", async () => {
  let reads = 0;
  const masks = new SkiaMasks(kit, () => {
    return fixturePromise(() => {
      reads++;
      return svg;
    });
  });
  const cache = masks.cache;
  const pending = masks.set(1, "data:queued");
  expect(reads).toBe(0);
  masks.dispose();
  expect((await pending).state).toBe("cancelled");
  expect(reads).toBe(0);
  expect(cache.entries.size).toBe(0);
  expect(cache.ready.size).toBe(0);
});

test("a failed queued read is shared, cleaned up, and retryable", async () => {
  let attempts = 0;
  const failure = new Error("read failed");
  const masks = new SkiaMasks(kit, () => {
    return fixturePromise(() => {
      if (++attempts === 1) throw failure;
      return svg;
    });
  });
  try {
    const results = await Promise.all([masks.set(1, source), masks.set(2, source)]);
    expect(results).toEqual([
      { state: "error", error: failure },
      { state: "error", error: failure },
    ]);
    expect(attempts).toBe(1);
    expect(masks.cache.entries.size).toBe(0);
    expect((await masks.set(3, source)).state).toBe("ready");
    expect(attempts).toBe(2);
  } finally {
    masks.dispose();
  }
});

test("a native facade without drawPicture uses the raster decoder", async () => {
  const nativeShape = Object.create(kit) as typeof kit;
  nativeShape.MakeSurface = (width: number, height: number) => {
    const surface = kit.MakeSurface(width, height);
    if (!surface) return surface;
    return new Proxy(surface, {
      get(target, property): unknown {
        if (property === "getCanvas")
          return () =>
            new Proxy(target.getCanvas(), {
              get(canvas, method): unknown {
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
    () => fixturePromise(() => svg),
    undefined,
    () => {
      return fixturePromise(() => {
        rasterizations++;
        const data = new Uint8ClampedArray(24 * 24 * 4);
        for (let y = 0; y < 24; y++) for (let x = 0; x < 12; x++) data[(y * 24 + x) * 4 + 3] = 255;
        return { width: 24, height: 24, data };
      });
    },
  );
  const surface = requireFixture(
    kit.MakeSurface(24, 24),
    "skia-masks.test.ts:594: expected kit.MakeSurface(24, 24)",
  );
  try {
    expect((await masks.set(1, source)).state).toBe("ready");
    expect(masks.cache.ready.get(source)?.mask?.kind).toBe("image");
    expect(rasterizations).toBe(1);
    masks.draw(1, surface.getCanvas(), rect, color);
    expect(
      Array.from(
        requireFixture(
          surface.getCanvas().readPixels(2, 12, {
            width: 1,
            height: 1,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "skia-masks.test.ts:602: expected surface.getCanvas().readPixels(2, 12, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.Co",
        ),
      ),
    ).toEqual([23, 45, 67, 255]);
  } finally {
    masks.dispose();
    surface.dispose();
  }
});

test("vector source raster and atlas pixels match the former raster path under tint changes", async () => {
  const reference = requireFixture(
    kit.MakeSurface(24, 24),
    "skia-masks.test.ts:618: expected kit.MakeSurface(24, 24)",
  );
  const path = requireFixture(
    kit.Path.MakeFromSVGString("M0 0h12v24H0z"),
    'skia-masks.test.ts:619: expected kit.Path.MakeFromSVGString("M0 0h12v24H0z")',
  );
  const ink = new kit.Paint();
  ink.setAntiAlias(true);
  ink.setColor(kit.BLACK);
  reference.getCanvas().drawPath(path, ink);
  path.delete();
  ink.delete();
  const snapshot = reference.makeImageSnapshot();
  const pixels = requireFixture(
    snapshot.readPixels(0, 0, {
      width: 24,
      height: 24,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    }),
    "skia-masks.test.ts:627: expected snapshot.readPixels(0, 0, { width: 24, height: 24, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.S",
  );
  snapshot.delete();
  reference.dispose();
  const vector = new SkiaMasks(kit, () => fixturePromise(() => svg));
  const formerRaster = new SkiaMasks(
    kit,
    () => fixturePromise(() => svg),
    undefined,
    () =>
      fixturePromise(() => ({
        width: 24,
        height: 24,
        data: new Uint8ClampedArray(pixels),
      })),
  );
  const vectorSurface = requireFixture(
    kit.MakeSurface(24, 24),
    "skia-masks.test.ts:647: expected kit.MakeSurface(24, 24)",
  );
  const rasterSurface = requireFixture(
    kit.MakeSurface(24, 24),
    "skia-masks.test.ts:648: expected kit.MakeSurface(24, 24)",
  );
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
      expect(
        Array.from(
          requireFixture(
            vectorSurface.getCanvas().readPixels(0, 0, info),
            "skia-masks.test.ts:672: expected vectorSurface.getCanvas().readPixels(0, 0, info)",
          ),
        ),
      ).toEqual(
        Array.from(
          requireFixture(
            rasterSurface.getCanvas().readPixels(0, 0, info),
            "skia-masks.test.ts:673: expected rasterSurface.getCanvas().readPixels(0, 0, info)",
          ),
        ),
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
  const masks = new SkiaMasks(kit, () => fixturePromise(() => half));
  const surface = requireFixture(
    kit.MakeSurface(24, 24),
    "skia-masks.test.ts:689: expected kit.MakeSurface(24, 24)",
  );
  try {
    expect((await masks.set(1, "img/icons/pixelarticons/half-opacity.svg")).state).toBe("ready");
    masks.draw(1, surface.getCanvas(), rect, color);
    const pixel = requireFixture(
      surface.getCanvas().readPixels(12, 12, {
        width: 1,
        height: 1,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "skia-masks.test.ts:693: expected surface.getCanvas().readPixels(12, 12, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.C",
    );
    expect(pixel[3]).toBeGreaterThanOrEqual(126);
    expect(pixel[3]).toBeLessThanOrEqual(129);
  } finally {
    masks.dispose();
    surface.dispose();
  }
});

test("batched source and atlas jobs preserve generations and retire after disposal", async () => {
  const masks = new SkiaMasks(kit, () => fixturePromise(() => svg));
  const cache = masks.cache;
  const surface = requireFixture(
    kit.MakeSurface(24, 24),
    "skia-masks.test.ts:711: expected kit.MakeSurface(24, 24)",
  );
  const assets = Array.from(
    { length: 32 },
    (_, i) => `img/icons/pixelarticons/batch-${String(i)}.svg`,
  );
  try {
    const results = await Promise.all(assets.map((asset, i) => masks.set(i, asset)));
    expect(results.every((result) => result.state === "ready")).toBe(true);
    for (const [i] of assets.entries()) masks.draw(i, surface.getCanvas(), rect, color);
    await Promise.all(cache.atlasJobs.values());
    const variants = new Map<string, number>();
    cache.collectAtlasVariants(variants, () => {
      for (const [i] of assets.entries()) masks.draw(i, surface.getCanvas(), rect, color);
    });
    expect(variants.size).toBe(32);
    const before = new Map([...variants.keys()].map((v) => [v, cache.atlasVersion(v)]));
    for (const asset of assets) {
      const atlas = requireFixture(
        cache.atlas(asset, 24, 24, 1),
        "skia-masks.test.ts:725: expected cache.atlas(asset, 24, 24, 1)",
      );
      expect(cache.withoutAtlasChanges(() => atlas.sprite(asset, false, true))).toBeNull();
    }
    for (const asset of assets)
      expect(
        requireFixture(
          cache.atlas(asset, 24, 24, 1),
          "skia-masks.test.ts:729: expected cache.atlas(asset, 24, 24, 1)",
        ).sprite(asset, true),
      ).not.toBeNull();
    for (const variant of variants.keys())
      expect(cache.atlasVersion(variant)).toBeGreaterThan(
        requireFixture(before.get(variant), "skia-masks.test.ts:731: expected before.get(variant)"),
      );
    // Queue both a restore and a previously unseen atlas size, then retire the
    // last owner before their frame slice can touch any native resources.
    const entry = requireFixture(
      cache.ready.get(assets[0]),
      "skia-masks.test.ts:734: expected cache.ready.get(assets[0])",
    );
    maskPictures.forget(entry);
    entry.releasePicture();
    masks.draw(0, surface.getCanvas(), rect, color);
    const larger = { ...rect, right: 30, bottom: 30, width: 30, height: 30 };
    masks.draw(1, surface.getCanvas(), larger, color);
    const pending = [...cache.rebuilding.values(), ...cache.atlasJobs.values()];
    expect(pending.length).toBeGreaterThanOrEqual(2);
    masks.dispose();
    await Promise.all(pending);
    expect(cache.rebuilding.size).toBe(0);
    expect(cache.atlasJobs.size).toBe(0);
    expect(cache.ready.size).toBe(0);
    expect(entry.mask).toBeNull();
  } finally {
    masks.dispose();
    surface.dispose();
  }
});

test("quiet atlas additions converge once, defer under verification, and cancel on disposal", async () => {
  const invalidated: number[] = [];
  const masks = new SkiaMasks(
    kit,
    () => fixturePromise(() => svg),
    undefined,
    undefined,
    (id) => invalidated.push(id),
  );
  const cache = masks.cache;
  const surface = requireFixture(
    kit.MakeSurface(24, 24),
    "skia-masks.test.ts:764: expected kit.MakeSurface(24, 24)",
  );
  const first = "img/icons/pixelarticons/quiet-first.svg";
  const second = "img/icons/pixelarticons/quiet-second.svg";
  await Promise.all([masks.set(1, first), masks.set(2, second)]);
  const originalSet = globalThis.setTimeout,
    originalClear = globalThis.clearTimeout;
  const timers = new Map<number, { at: number; run: () => void }>();
  let now = 0,
    next = 1;
  globalThis.setTimeout = ((run: () => void, ms: number) => {
    const id = next++;
    timers.set(id, { at: now + ms, run });
    return id;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => {
    timers.delete(id);
  }) as typeof clearTimeout;
  const advance = (to: number) => {
    for (;;) {
      const due = itemAt(
        [...timers].filter(([, timer]) => timer.at <= to).sort((a, b) => a[1].at - b[1].at),
        0,
      );
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].run();
    }
    now = to;
  };
  try {
    masks.draw(1, surface.getCanvas(), rect, color);
    advance(50);
    await Promise.all(cache.atlasJobs.values());
    expect(timers.size).toBe(1);
    advance(100);
    masks.draw(2, surface.getCanvas(), rect, color);
    advance(150);
    await Promise.all(cache.atlasJobs.values());
    advance(250);
    expect(cache.stats.atlasSnapshots).toBe(0);
    cache.withoutAtlasChanges(() => {
      advance(350);
    });
    expect(cache.stats.atlasSnapshots).toBe(0);
    advance(550);
    expect(cache.stats.atlasSnapshots).toBe(1);
    expect(invalidated).toEqual([1, 2]);
    const hits = cache.stats.atlasHits;
    for (const id of [1, 2]) masks.draw(id, surface.getCanvas(), rect, color);
    expect(cache.stats.atlasHits - hits).toBe(2);
    advance(1000);
    expect(cache.stats.atlasSnapshots).toBe(1);
    const larger = { ...rect, right: 30, bottom: 30, width: 30, height: 30 };
    masks.draw(1, surface.getCanvas(), larger, color);
    advance(1050);
    await Promise.all(cache.atlasJobs.values());
    expect(timers.size).toBe(1);
    masks.dispose();
    expect(timers.size).toBe(0);
    advance(2000);
    expect(invalidated).toEqual([1, 2]);
  } finally {
    masks.dispose();
    surface.dispose();
    globalThis.setTimeout = originalSet;
    globalThis.clearTimeout = originalClear;
  }
});

test("atlas notifications match pending size and DPR, coalesce, and preserve draw-time convergence", async () => {
  let requests = 0,
    dpr = 1;
  const masks = new SkiaMasks(
    kit,
    () => fixturePromise(() => svg),
    undefined,
    undefined,
    () => {},
    () => dpr,
    () => requests++,
  );
  const surface = requireFixture(
    kit.MakeSurface(64, 64),
    "skia-masks.test.ts:843: expected kit.MakeSurface(64, 64)",
  );
  const cache = masks.cache;
  const notify = (size: number, scale: number) => {
    masks.atlasReady(new Set([cache.atlasVariant(source, size, size, scale)]));
  };
  try {
    await masks.set(1, source);
    // Merely loading a source is not a sampled fallback dependency.
    notify(24, 1);
    expect(requests).toBe(0);
    masks.draw(1, surface.getCanvas(), rect, color);
    await Promise.all(cache.atlasJobs.values());
    // The same device dimensions at another DPR identify a different entry.
    notify(24, 2);
    notify(32, 1);
    expect(requests).toBe(0);
    // A draw-time snapshot can get ahead of the quiet notification. Do not
    // forget earlier fallback pixels held elsewhere in this owner's raster.
    requireFixture(
      cache.atlas(source, 24, 24, 1),
      "skia-masks.test.ts:860: expected cache.atlas(source, 24, 24, 1)",
    ).sprite(source, true);
    masks.draw(1, surface.getCanvas(), rect, color);
    await Bun.sleep(250);
    expect(requests).toBe(1);
    notify(24, 1);
    expect(requests).toBe(1);
    // One owner/id may have pending fallback pixels at multiple sizes.
    const larger = { left: 0, top: 0, right: 32, bottom: 32, width: 32, height: 32 };
    masks.draw(1, surface.getCanvas(), larger, color);
    dpr = 2;
    masks.draw(1, surface.getCanvas(), rect, color);
    await Promise.all(cache.atlasJobs.values());
    await Bun.sleep(250);
    expect(requests).toBe(2); // both pages converge in one owner notification
    notify(32, 1);
    notify(48, 2);
    expect(requests).toBe(2);
  } finally {
    masks.dispose();
    surface.dispose();
  }
});

test("released and replaced mask ids cannot receive old atlas notifications", async () => {
  const invalidated: number[] = [];
  const masks = new SkiaMasks(
    kit,
    () => fixturePromise(() => svg),
    undefined,
    undefined,
    (id) => invalidated.push(id),
  );
  const surface = requireFixture(
    kit.MakeSurface(24, 24),
    "skia-masks.test.ts:892: expected kit.MakeSurface(24, 24)",
  );
  const cache = masks.cache;
  const changed = new Set([cache.atlasVariant(source, 24, 24, 1)]);
  const replacement = "img/icons/pixelarticons/notification-replacement.svg";
  try {
    for (const id of [1, 2, 3, 4]) {
      await masks.set(id, source);
      masks.draw(id, surface.getCanvas(), rect, color);
    }
    masks.delete(1);
    await masks.set(2, replacement);
    masks.atlasReady(changed);
    expect(invalidated).toEqual([3, 4]);
    masks.atlasReady(changed);
    expect(invalidated).toEqual([3, 4]);
    masks.dispose();
    masks.atlasReady(changed);
    expect(invalidated).toEqual([3, 4]);
    await Promise.all(cache.atlasJobs.values());
  } finally {
    masks.dispose();
    surface.dispose();
  }
});

test("failed atlas snapshots retain old sprites without exposing unsnapshotted slots", async () => {
  const masks = new SkiaMasks(kit, () => fixturePromise(() => svg));
  const second = "img/icons/pixelarticons/snapshot-second.svg";
  try {
    await Promise.all([masks.set(1, source), masks.set(2, second)]);
    await masks.cache.requestAtlas(
      requireFixture(
        masks.cache.ready.get(source),
        "skia-masks.test.ts:922: expected masks.cache.ready.get(source)",
      ),
      24,
      24,
      1,
    );
    const page = requireFixture(
      masks.cache.atlas(source, 24, 24, 1),
      "skia-masks.test.ts:923: expected masks.cache.atlas(source, 24, 24, 1)",
    );
    const old = requireFixture(
      page.sprite(source, true),
      "skia-masks.test.ts:924: expected page.sprite(source, true)",
    );
    expect(old).not.toBeNull();
    await masks.cache.requestAtlas(
      requireFixture(
        masks.cache.ready.get(second),
        "skia-masks.test.ts:926: expected masks.cache.ready.get(second)",
      ),
      24,
      24,
      1,
    );
    const surface = requireFixture(page.surface, "skia-masks.test.ts:927: expected page.surface");
    // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
    // oxlint-disable-next-line typescript/unbound-method
    const snapshot = surface.makeImageSnapshot;
    surface.makeImageSnapshot = () => null;
    try {
      expect(page.sprite(second, true)).toBeNull();
      expect(page.sprite(source, true)?.image).toBe(old.image);
      expect(page.dirty).toBe(true);
    } finally {
      surface.makeImageSnapshot = snapshot;
    }
    expect(page.sprite(second, true)).not.toBeNull();
    expect(page.dirty).toBe(false);
  } finally {
    masks.dispose();
  }
});

test("clipped masks neither restore resources nor enqueue offscreen atlas variants", async () => {
  const masks = new SkiaMasks(kit, () => fixturePromise(() => svg));
  const surface = requireFixture(
    kit.MakeSurface(24, 24),
    "skia-masks.test.ts:946: expected kit.MakeSurface(24, 24)",
  );
  try {
    await masks.set(1, source);
    const entry = requireFixture(
      masks.cache.ready.get(source),
      "skia-masks.test.ts:949: expected masks.cache.ready.get(source)",
    );
    maskPictures.forget(entry);
    entry.releasePicture();
    const variants = new Map<string, number>();
    const outside = { ...rect, left: 30, right: 54 };
    masks.cache.collectAtlasVariants(variants, () => {
      masks.draw(1, surface.getCanvas(), outside, color);
    });
    expect(variants.size).toBe(0);
    expect(masks.cache.rebuilding.size).toBe(0);
    expect(masks.cache.atlasJobs.size).toBe(0);
    masks.draw(1, surface.getCanvas(), rect, color);
    expect(masks.cache.rebuilding.size).toBe(1);
    await Promise.all(masks.cache.rebuilding.values());
    masks.draw(1, surface.getCanvas(), rect, color);
    await Promise.all(masks.cache.atlasJobs.values());
    expect(masks.cache.atlas(source, 24, 24, 1)).not.toBeNull();
  } finally {
    masks.dispose();
    surface.dispose();
  }
});

test("mask rejection matches unclipped submission through transforms and filter input clips", async () => {
  const masks = new SkiaMasks(kit, () => fixturePromise(() => svg));
  const surface = requireFixture(
    kit.MakeSurface(96, 96),
    "skia-masks.test.ts:974: expected kit.MakeSurface(96, 96)",
  );
  const canvas = surface.getCanvas();
  try {
    await masks.set(1, source);
    masks.draw(1, canvas, rect, color);
    await Promise.all(masks.cache.atlasJobs.values());
    requireFixture(
      masks.cache.atlas(source, 24, 24, 1),
      "skia-masks.test.ts:980: expected masks.cache.atlas(source, 24, 24, 1)",
    ).sprite(source, true);
    for (const scale of [1, 1.5, 2])
      for (const mode of ["visible", "partial", "outside", "rotated", "shadow"]) {
        const render = (reject: boolean) => {
          canvas.clear(kit.TRANSPARENT);
          canvas.save();
          const paint = new kit.Paint();
          let filter: ReturnType<typeof kit.ImageFilter.MakeDropShadow> | undefined;
          // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
          // oxlint-disable-next-line typescript/unbound-method
          const original = canvas.quickReject;
          try {
            canvas.scale(scale, scale);
            canvas.clipRect(kit.LTRBRect(10, 10, 40, 40), kit.ClipOp.Intersect, false);
            if (mode === "rotated") canvas.rotate(17, 24, 24);
            if (mode === "shadow") {
              filter = kit.ImageFilter.MakeDropShadow(20, 0, 1, 1, kit.BLACK, null);
              paint.setImageFilter(filter);
              canvas.saveLayer(paint);
            }
            const left =
              mode === "outside" ? 50 : mode === "partial" ? 30 : mode === "shadow" ? -12 : 12;
            const box = { ...rect, left, top: 12, right: left + 24, bottom: 36 };
            if (!reject) canvas.quickReject = () => false;
            masks.cache.withoutAtlasChanges(() => {
              masks.draw(1, canvas, box, color);
            });
            if (mode === "shadow") canvas.restore();
          } finally {
            canvas.quickReject = original;
            canvas.restore();
            paint.delete();
            filter?.delete();
          }
          return requireFixture(
            surface.getCanvas().readPixels(0, 0, {
              width: 96,
              height: 96,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "skia-masks.test.ts:1010: expected surface.getCanvas().readPixels(0, 0, { width: 96, height: 96, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.C",
          );
        };
        const unculled = render(false),
          culled = render(true);
        expect(Array.from(culled)).toEqual(Array.from(unculled));
        if (mode === "shadow") expect(unculled.some((channel) => channel !== 0)).toBe(true);
      }
  } finally {
    masks.dispose();
    surface.dispose();
  }
});

test("shared mask listeners retain overrides and unregister during notification", () => {
  const events: string[] = [];
  class ObservedMasks<TKey> extends SkiaMasks<TKey> {
    retire = false;
    constructor(readonly label: string) {
      super(kit, () => fixturePromise(() => svg));
    }
    override restored(value: string): void {
      events.push(`${this.label}:restored:${value}`);
      if (this.retire) this.dispose();
      else super.restored(value);
    }
    override atlasReady(variants: ReadonlySet<string>): void {
      events.push(`${this.label}:atlas:${String(variants.size)}`);
      super.atlasReady(variants);
    }
  }
  const first = new ObservedMasks<string>("first");
  const second = new ObservedMasks<number>("second");
  const cache = first.cache;
  try {
    expect(second.cache).toBe(cache);
    expect(cache.owners.size).toBe(2);
    first.retire = true;
    for (const owner of cache.owners) owner.restored("test.svg");
    expect(events).toEqual(["first:restored:test.svg", "second:restored:test.svg"]);
    expect(cache.owners.size).toBe(1);
    expect(cache.disposed).toBe(false);
    for (const owner of cache.owners) owner.atlasReady(new Set(["variant"]));
    expect(events).toEqual([
      "first:restored:test.svg",
      "second:restored:test.svg",
      "second:atlas:1",
    ]);
    first.dispose();
    expect(cache.owners.size).toBe(1);
    second.dispose();
    expect(cache.owners.size).toBe(0);
    expect(cache.disposed).toBe(true);
  } finally {
    first.dispose();
    second.dispose();
  }
});

test("an SVG with only a viewBox records a vector at the viewBox size that fills its box", async () => {
  // Not a plain-path icon (a rect), so the host's SVG renderer records it.
  const viewBoxOnly = new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24"/></svg>',
  );
  if (!kit.MakeSVG) throw new Error("CanvasKit SVG support is unavailable");
  const fonts = kit.TypefaceFontProvider.Make();
  let reads = 0;
  const masks = new SkiaMasks(
    kit,
    () =>
      fixturePromise(() => {
        reads++;
        return viewBoxOnly;
      }),
    (bytes) => requireFixture(kit.MakeSVG?.(fonts, bytes), "CanvasKit SVG document"),
  );
  const surface = requireFixture(kit.MakeSurface(24, 24), "mask surface");
  try {
    const asset = "img/icons/other/viewbox-only.svg";
    expect((await masks.set(1, asset)).state).toBe("ready");
    const mask = masks.cache.ready.get(asset)?.mask;
    expect(mask?.kind).toBe("vector");
    expect([mask?.width, mask?.height]).toEqual([24, 24]);
    // The square shape fills the square box, edge to edge (the 300x150
    // default object size drew it at half the box, centred).
    masks.draw(1, surface.getCanvas(), rect, color);
    const pixel = (x: number) =>
      Array.from(
        requireFixture(
          surface.getCanvas().readPixels(x, 12, {
            width: 1,
            height: 1,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "mask pixel",
        ),
      );
    expect(pixel(1)).toEqual([23, 45, 67, 255]);
    expect(pixel(22)).toEqual([23, 45, 67, 255]);
    // A vector mask stays while idle: the next widget reuses it unread.
    masks.delete(1);
    expect(masks.cache.ready.has(asset)).toBe(true);
    expect((await masks.set(2, asset)).state).toBe("ready");
    expect(reads).toBe(1);
  } finally {
    masks.dispose();
    surface.dispose();
    fonts.delete();
  }
});

test("idle vector masks are kept by memory, not by count: 600 scrolled-past icons stay unread", async () => {
  // A grid scrolls past more icons than the old 512-entry idle count; each
  // stays (about 5 KB), so scrolling back reads and records none again.
  const reads = new Map<string, number>();
  const masks = new SkiaMasks(kit, (asset) =>
    fixturePromise(() => {
      reads.set(asset, (reads.get(asset) ?? 0) + 1);
      return svg;
    }),
  );
  try {
    const assets = Array.from(
      { length: 600 },
      (_, i) => `img/icons/pixelarticons/idle-${String(i)}.svg`,
    );
    for (const [i, asset] of assets.entries()) {
      expect((await masks.set(i, asset)).state).toBe("ready");
      masks.delete(i);
    }
    expect(masks.cache.idleBytes).toBeLessThanOrEqual(IDLE_ICON_BYTES);
    for (const [i, asset] of assets.entries())
      expect((await masks.set(i + 1000, asset)).state).toBe("ready");
    expect([...reads.values()].every((count) => count === 1)).toBe(true);
  } finally {
    masks.dispose();
  }
});

test("a mask drawn before its icon arrived loads in the frame when the host reads at once", () => {
  const sourceNow = "img/icons/pixelarticons/read-now-test.svg";
  let asyncReads = 0;
  let syncReads = 0;
  const masks = new SkiaMasks(
    kit,
    () => {
      asyncReads++;
      // Never arrives: only the synchronous read can draw the icon.
      return new Promise<Uint8Array>(() => {});
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => {
      syncReads++;
      return svg;
    },
  );
  const surface = requireFixture(kit.MakeSurface(24, 24), "expected a 24x24 surface");
  try {
    void masks.set(7, sourceNow);
    const canvas = surface.getCanvas();
    canvas.clear(kit.TRANSPARENT);
    masks.draw(7, canvas, rect, color);
    expect(syncReads).toBe(1);
    expect(masks.cache.ready.has(sourceNow)).toBe(true);
    const pixels = requireFixture(
      canvas.readPixels(0, 0, {
        width: 24,
        height: 24,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "expected pixels",
    );
    // The left half of the icon is filled; the right half is empty.
    expect(pixels[(12 * 24 + 4) * 4 + 3]).toBeGreaterThan(0);
    expect(pixels[(12 * 24 + 20) * 4 + 3]).toBe(0);
    expect(masks.cache.frameMisses.loading).toBe(0);
    expect(asyncReads).toBeLessThanOrEqual(1);
  } finally {
    surface.delete();
    masks.dispose();
  }
});

test("a source the host cannot read at once, or that is not parsed paths, is tried once", () => {
  const missing = "img/icons/pixelarticons/missing-now.svg";
  const other = "img/icons/other/not-parsed.svg";
  const tries = new Map<string, number>();
  const masks = new SkiaMasks(
    kit,
    () => new Promise<Uint8Array>(() => {}),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (path) => {
      tries.set(path, (tries.get(path) ?? 0) + 1);
      if (path === missing) throw new Error(`Missing asset: ${path}`);
      return svg;
    },
  );
  const surface = requireFixture(kit.MakeSurface(24, 24), "expected a 24x24 surface");
  try {
    void masks.set(1, missing);
    void masks.set(2, other);
    for (let frame = 0; frame < 3; frame++) {
      masks.cache.syncSpentMs = 0;
      expect(() => {
        masks.draw(1, surface.getCanvas(), rect, color);
        masks.draw(2, surface.getCanvas(), rect, color);
      }).not.toThrow();
    }
    expect(tries.get(missing)).toBe(1);
    expect(tries.get(other)).toBe(1);
    expect(masks.cache.ready.has(missing)).toBe(false);
    expect(masks.cache.ready.has(other)).toBe(false);
    expect(masks.cache.frameMisses.loading).toBe(6);
  } finally {
    surface.delete();
    masks.dispose();
  }
});

test("an icon the picture budget cannot keep this frame is read once per frame, not per draw", async () => {
  const sourceNow = "img/icons/pixelarticons/budget-full-now.svg";
  let syncReads = 0;
  const masks = new SkiaMasks(
    kit,
    () => new Promise<Uint8Array>(() => {}),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => {
      syncReads++;
      return svg;
    },
  );
  const surface = requireFixture(kit.MakeSurface(24, 24), "expected a 24x24 surface");
  // Fills the mask budget to its ceiling within the frame, so no mask fits.
  const hog: PictureOwner = { releasePicture() {} };
  const errors: unknown[] = [];
  const consoleError = console.error;
  console.error = (...args: unknown[]) => void errors.push(args);
  try {
    void masks.set(7, sourceNow);
    beginMaskFrame(kit);
    maskPictures.beginFrame();
    expect(maskPictures.reserve(hog, maskPictures.ceiling - maskPictures.bytes)).toBe(true);
    for (let site = 0; site < 4; site++) {
      // Each draw site gets the frame's time budget, so only the miss
      // itself keeps a later site from reading the icon again.
      masks.cache.syncSpentMs = 0;
      masks.draw(7, surface.getCanvas(), rect, color);
    }
    await Promise.resolve();
    expect(syncReads).toBe(1);
    expect(errors).toEqual([]);
    expect(masks.cache.ready.has(sourceNow)).toBe(false);
    // The next frame, with room again, tries once more and keeps it.
    maskPictures.forget(hog);
    beginMaskFrame(kit);
    maskPictures.beginFrame();
    masks.draw(7, surface.getCanvas(), rect, color);
    expect(syncReads).toBe(2);
    expect(masks.cache.ready.has(sourceNow)).toBe(true);
  } finally {
    console.error = consoleError;
    maskPictures.forget(hog);
    surface.delete();
    masks.dispose();
  }
});

test("a verify oracle's scratch paint does not load a pending icon in the frame", () => {
  const sourceNow = "img/icons/pixelarticons/read-now-oracle-test.svg";
  let syncReads = 0;
  const masks = new SkiaMasks(
    kit,
    () => new Promise<Uint8Array>(() => {}),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => {
      syncReads++;
      return svg;
    },
  );
  const surface = requireFixture(kit.MakeSurface(24, 24), "expected a 24x24 surface");
  try {
    void masks.set(7, sourceNow);
    // The frame it checks drew the icon pending; the oracle must too.
    masks.cache.withoutAtlasChanges(() => {
      masks.draw(7, surface.getCanvas(), rect, color);
    });
    expect(syncReads).toBe(0);
    expect(masks.cache.ready.has(sourceNow)).toBe(false);
    // An ordinary frame still loads it.
    masks.draw(7, surface.getCanvas(), rect, color);
    expect(syncReads).toBe(1);
    expect(masks.cache.ready.has(sourceNow)).toBe(true);
  } finally {
    surface.dispose();
    masks.dispose();
  }
});

/** The coverage values an icon is drawn with, at `size` canvas units of `dpr`
 *  device pixels, on a canvas with or without `drawAtlas`. */
async function drawnCoverage(size: number, dpr: number, drawAtlas: boolean, settled: boolean) {
  const masks = new SkiaMasks<string>(
    kit,
    () => fixturePromise(() => svg),
    undefined,
    undefined,
    undefined,
    () => dpr,
  );
  const pixels = size * dpr;
  const surface = requireFixture(kit.MakeSurface(pixels, pixels), "expected a surface");
  const box = { left: 0, top: 0, right: size, bottom: size, width: size, height: size };
  const real = surface.getCanvas();
  const canvas = Object.create(real) as typeof real;
  if (!drawAtlas) Object.defineProperty(canvas, "drawAtlas", { value: undefined });
  const draw = () => {
    real.clear(kit.TRANSPARENT);
    real.save();
    real.scale(dpr, dpr);
    masks.draw(source, canvas, box, color);
    real.restore();
  };
  try {
    await masks.set(source, source);
    draw();
    if (settled) {
      await Promise.all(masks.cache.atlasJobs.values());
      masks.cache.atlas(source, pixels, pixels, dpr)?.sprite(source, true);
      draw();
    }
    const image = requireFixture(
      real.readPixels(0, 0, {
        width: pixels,
        height: pixels,
        alphaType: kit.AlphaType.Unpremul,
        colorType: kit.ColorType.RGBA_8888,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "expected pixels",
    );
    const coverage = new Set<number>();
    for (let at = 3; at < image.length; at += 4) coverage.add(itemAt(image, at));
    return { coverage: [...coverage].sort((a, b) => a - b), hits: masks.cache.stats.atlasHits };
  } finally {
    masks.dispose();
    surface.dispose();
  }
}

test("a canvas without drawAtlas draws an icon at its drawn size, not its own picture stretched", async () => {
  // The artwork's edge is on a whole pixel at each size, so a sharp icon has
  // no pixel that is partly covered.
  for (const [size, dpr] of [
    [48, 2],
    [96, 1],
  ] as const) {
    const drawn = await drawnCoverage(size, dpr, false, true);
    expect(drawn.coverage).toEqual([0, 255]);
    expect(drawn.hits).toBeGreaterThan(0);
  }
});

test("an icon is sharp before its atlas sprite is ready, and past the atlas's largest size", async () => {
  for (const drawAtlas of [false, true]) {
    expect((await drawnCoverage(48, 2, drawAtlas, false)).coverage).toEqual([0, 255]);
    expect((await drawnCoverage(96, 2, drawAtlas, true)).coverage).toEqual([0, 255]);
  }
});
