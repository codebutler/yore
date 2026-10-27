import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { SkiaMasks } from "./skia-masks.ts";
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
    first.delete(1); // scroll away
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
    expect(await waitForAtlas(24, 24, 1)).not.toBeNull();
    await Bun.sleep(210);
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
    windowPictures.forget(atlas);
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
    await Bun.sleep(210);
    const before = masks.cache.stats.atlasHits;
    masks.draw(source, surface.getCanvas(), small, color);
    expect(masks.cache.stats.atlasHits - before).toBe(1);
  } finally {
    masks.dispose();
    surface.dispose();
  }
});
