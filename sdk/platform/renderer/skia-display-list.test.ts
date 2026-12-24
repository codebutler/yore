import { taken } from "./skia-atlas-fixture.ts";
import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
// A non-window root (the desktop's icon layer, the taskbar, a popup surface)
// is replayed from a display list while nothing it depends on changes, and
// re-recorded when something does (#2013). Windows keep their raster cache
// (skia-picture-cache.test.ts); other roots may paint outside their bounds,
// which a display list does not care about.

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { VideoPlayer } from "../../gui/internal/widgets/video-player.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { maskPictures, windowPictures } from "./skia-picture-budget.ts";
import { iconAtlasPictures, SkiaMasks } from "./skia-masks.ts";
import { themePalette } from "../theme-palette.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

test("display-list replay keeps sampled atlas pages recent without pinning them", async () => {
  const surface = requireFixture(
    kit.MakeSurface(100, 80),
    "skia-display-list.test.ts:28: expected kit.MakeSurface(100, 80)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face });
  const renderer = new SkiaWidgetRenderer();
  const root = new Box().w(100).h(80);
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui" as const, size: 14 },
      metrics: {
        viewportWidth: 100,
        viewportHeight: 80,
        containingWidth: 100,
        containingHeight: 80,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.id);
  const masks = new SkiaMasks<string>(kit, () =>
    fixturePromise(() =>
      new TextEncoder().encode('<svg viewBox="0 0 24 24"><path d="M0 0h12v24H0z"/></svg>'),
    ),
  );
  const source = "img/icons/pixelarticons/display-list-lru.svg";
  const color = { rgb: [23, 45, 67] as [number, number, number], opacity: 1 };
  const rect = (size: number) => ({
    left: 0,
    top: 0,
    right: size,
    bottom: size,
    width: size,
    height: size,
  });
  const previousLimit = iconAtlasPictures.limit;
  let walks = 0;
  const paint = tree.painter.paint.bind(tree.painter);
  tree.painter.paint = (...args) => {
    walks++;
    paint(...args);
    masks.draw(source, args[0], rect(24), color);
  };
  const warm = async (size: number) => {
    masks.draw(source, surface.getCanvas(), rect(size), color);
    await Promise.all(masks.cache.atlasJobs.values());
    const page = requireFixture(
      masks.cache.atlas(source, size, size, 1),
      "skia-display-list.test.ts:77: expected masks.cache.atlas(source, size, size, 1)",
    );
    expect(taken(page).sprite(source)).not.toBeNull();
    return page;
  };
  const draw = () => {
    surface.getCanvas().clear(kit.TRANSPARENT);
    tree.flush();
    renderer.draw(tree);
    return surface.getCanvas().readPixels(0, 0, {
      width: 100,
      height: 80,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    });
  };
  try {
    expect(iconAtlasPictures.bytes).toBe(0);
    Object.defineProperty(iconAtlasPictures, "limit", { value: 2 * 128 * 128 * 8 });
    await masks.set(source, source);
    const active = await warm(24);
    const first = draw();
    expect(walks).toBe(1);
    const inactive = await warm(25);
    expect(draw()).toEqual(first);
    expect(walks).toBe(1);
    const newest = await warm(26);
    // Native replay must count as use: the unplayed page is the LRU victim.
    expect(inactive.image).toBeNull();
    expect(active.image).not.toBeNull();
    expect(iconAtlasPictures.bytes).toBe(iconAtlasPictures.limit);
    expect(draw()).toEqual(first);
    expect(walks).toBe(1);
    // Releasing the display list releases its dependency tracking too. No
    // pin survives it: ordinary pressure can now evict the former active page.
    tree.releasePicture();
    iconAtlasPictures.touch(newest);
    await warm(27);
    expect(active.image).toBeNull();
  } finally {
    mounted.dispose();
    masks.dispose();
    text.dispose();
    surface.dispose();
    Object.defineProperty(iconAtlasPictures, "limit", { value: previousLimit });
  }
});

test("display-list replay keeps the masks it drew recent in the picture budget", async () => {
  // SkPicture playback does not call SkiaMasks.draw. A replayed list must
  // still count as using its masks, or a budget over its limit evicts them
  // and the next re-record restores them, invalidating every root that
  // shares the icon (measured natively at scale 2).
  const surface = requireFixture(
    kit.MakeSurface(100, 80),
    "skia-display-list.test.ts:130: expected kit.MakeSurface(100, 80)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face });
  const renderer = new SkiaWidgetRenderer();
  const root = new Box().w(100).h(80);
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui" as const, size: 14 },
      metrics: {
        viewportWidth: 100,
        viewportHeight: 80,
        containingWidth: 100,
        containingHeight: 80,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.id);
  const masks = new SkiaMasks<string>(kit, () =>
    fixturePromise(() =>
      new TextEncoder().encode('<svg viewBox="0 0 24 24"><path d="M0 0h12v24H0z"/></svg>'),
    ),
  );
  const source = "img/icons/pixelarticons/display-list-mask-lru.svg";
  const color = { rgb: [23, 45, 67] as [number, number, number], opacity: 1 };
  const rect = { left: 0, top: 0, right: 24, bottom: 24, width: 24, height: 24 };
  let walks = 0;
  const paint = tree.painter.paint.bind(tree.painter);
  tree.painter.paint = (...args) => {
    walks++;
    paint(...args);
    masks.draw(source, args[0], rect, color);
  };
  const touched: unknown[] = [];
  const touch = maskPictures.touch.bind(maskPictures);
  maskPictures.touch = (owner) => {
    touched.push(owner);
    touch(owner);
  };
  const draw = () => {
    surface.getCanvas().clear(kit.TRANSPARENT);
    tree.flush();
    renderer.draw(tree);
  };
  try {
    await masks.set(source, source);
    const entry = requireFixture(
      masks.cache.ready.get(source),
      "skia-display-list.test.ts:181: expected masks.cache.ready.get(source)",
    );
    expect(entry.mask).not.toBeNull();
    draw();
    expect(walks).toBe(1);
    touched.length = 0;
    draw();
    // Replayed, not walked: the mask was used only through the picture.
    expect(walks).toBe(1);
    expect(touched).toContain(entry);
  } finally {
    maskPictures.touch = touch;
    mounted.dispose();
    masks.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("a non-window root replays its display list until an input changes", () => {
  const surface = requireFixture(
    kit.MakeSurface(320, 200),
    "skia-display-list.test.ts:200: expected kit.MakeSurface(320, 200)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face });
  const renderer = new SkiaWidgetRenderer();
  const caption = new Text("First");
  const root = new Box().w(320).h(200).child(caption);
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui" as const, size: 14 },
      metrics: {
        viewportWidth: 320,
        viewportHeight: 200,
        containingWidth: 320,
        containingHeight: 200,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  };
  const mounted = root.mount(renderer, target);
  const tree = renderer.tree(root.id);
  let walks = 0;
  const paint = tree.painter.paint.bind(tree.painter);
  tree.painter.paint = (...args) => {
    walks++;
    paint(...args);
  };
  const draw = () => {
    tree.flush();
    renderer.draw(tree);
    return surface.getCanvas().readPixels(0, 0, {
      width: 320,
      height: 200,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    });
  };
  try {
    expect(windowPictures.bytes).toBe(0);
    const first = draw();
    expect(walks).toBe(1);
    // The list is charged to the window-picture budget by its command storage.
    expect(windowPictures.size).toBe(1);
    const charged = windowPictures.bytes;
    expect(charged).toBeGreaterThan(0);
    // Nothing changed: the list is replayed, the painter does not walk.
    expect(draw()).toEqual(first);
    expect(draw()).toEqual(first);
    expect(walks).toBe(1);
    // A content change re-records.
    caption.text("Second");
    mounted.flush();
    const second = draw();
    expect(second).not.toEqual(first);
    expect(walks).toBe(2);
    expect(draw()).toEqual(second);
    expect(walks).toBe(2);
    // So does anything the presentation depends on: the palette, the scale,
    // and an async producer's own invalidation.
    target.palette = themePalette("dark");
    expect(draw()).not.toEqual(second);
    expect(walks).toBe(3);
    tree.invalidate();
    draw();
    expect(walks).toBe(4);
    target.scale = 2;
    draw();
    expect(walks).toBe(5);
    draw();
    expect(walks).toBe(5);
    // A re-record replaces the charge; a release returns it.
    expect(windowPictures.size).toBe(1);
    mounted.dispose();
    expect(windowPictures.bytes).toBe(0);
    expect(windowPictures.size).toBe(0);
  } finally {
    if (root.lifecycle !== "disposed") mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("a display list the whole budget cannot hold is drawn once and not kept", () => {
  const surface = requireFixture(
    kit.MakeSurface(120, 80),
    "skia-display-list.test.ts:290: expected kit.MakeSurface(120, 80)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face });
  const renderer = new SkiaWidgetRenderer();
  const root = new Box().w(120).h(80).child(new Text("Too big"));
  // The same engine, with a recorder whose pictures claim more than the budget.
  class HugeRecorder {
    readonly #inner = new kit.PictureRecorder();
    beginRecording(bounds: Float32Array) {
      return this.#inner.beginRecording(bounds);
    }
    finishRecordingAsPicture() {
      const picture = this.#inner.finishRecordingAsPicture();
      picture.approximateBytesUsed = () => windowPictures.ceiling + 1;
      return picture;
    }
    delete() {
      this.#inner.delete();
    }
  }
  const huge = new Proxy(kit, {
    get: (target, key): unknown =>
      key === "PictureRecorder" ? HugeRecorder : Reflect.get(target, key),
  });
  const mounted = root.mount(renderer, {
    kit: huge,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui" as const, size: 14 },
      metrics: {
        viewportWidth: 120,
        viewportHeight: 80,
        containingWidth: 120,
        containingHeight: 80,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.id);
  let walks = 0;
  const paint = tree.painter.paint.bind(tree.painter);
  tree.painter.paint = (...args) => {
    walks++;
    paint(...args);
  };
  try {
    tree.flush();
    renderer.draw(tree);
    renderer.draw(tree);
    // Drawn each time, nothing retained, nothing charged.
    expect(walks).toBe(2);
    expect(windowPictures.bytes).toBe(0);
    expect(windowPictures.size).toBe(0);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

// A video (or any canvas the painter samples) is read at paint time; it is no
// presentation input, so a replayed list would show one frame forever. The
// VideoPlayer gate case (widget-huge-input.test.ts) caught exactly that after
// #2017: such a root paints directly, and goes back to a list once it samples
// nothing.
test("a root that samples a live surface paints directly, and records again once it stops", () => {
  const surface = requireFixture(
    kit.MakeSurface(320, 200),
    "skia-display-list.test.ts:360: expected kit.MakeSurface(320, 200)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face });
  const renderer = new SkiaWidgetRenderer();
  const video = new VideoPlayer().w(320).h(200);
  const root = new Box().w(320).h(200).child(video);
  let samples = 0;
  let source: string | undefined;
  const frame = requireFixture(
    kit.MakeImage(
      {
        width: 2,
        height: 2,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      },
      new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255, 0, 0, 255, 255, 255, 0, 0, 255]),
      8,
    ),
    "skia-display-list.test.ts:367: expected kit.MakeImage( { width: 2, height: 2, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, }, new U",
  );
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    clock: { now: () => 0 },
    videoMedia: {
      available: () => true,
      create: () => ({
        sync(content) {
          source = content.mediaSource;
        },
        command() {},
        image() {
          if (!source) return null;
          samples++;
          return frame;
        },
        presented() {},
        dispose() {},
      }),
    },
    environment: {
      typography: { family: "ui" as const, size: 14 },
      metrics: {
        viewportWidth: 320,
        viewportHeight: 200,
        containingWidth: 320,
        containingHeight: 200,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.id);
  const draw = () => {
    mounted.flush();
    tree.flush();
    renderer.draw(tree);
  };
  try {
    video.source("clip.mp4");
    draw();
    draw();
    draw();
    // Every frame samples the video; nothing is retained for this root.
    expect(samples).toBe(3);
    expect(windowPictures.size).toBe(0);
    // The surface goes away: the next paint samples nothing, and the one
    // after it is a display list again.
    video.source(null);
    draw();
    expect(samples).toBe(3);
    draw();
    expect(windowPictures.size).toBe(1);
  } finally {
    mounted.dispose();
    frame.delete();
    text.dispose();
    surface.dispose();
  }
});
