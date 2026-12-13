import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { Color } from "../../std/color.ts";
import { ManualUiScheduler } from "../ui-scheduler.ts";
import { Icon } from "../../gui/internal/widgets/icon.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { imageSizingCases } from "../../gui/internal/fixtures/image-sizing.ts";
import { Image } from "../../gui/internal/widgets/image.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { SkiaMasks } from "./skia-masks.ts";
import { themePalette } from "../theme-palette.ts";
const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const source = requireFixture(
  kit.MakeSurface(4, 2),
  "skia-image-widget.test.ts:19: expected kit.MakeSurface(4, 2)",
);
const paint = new kit.Paint();
for (const [x, color] of [kit.RED, kit.GREEN, kit.BLUE, kit.YELLOW].entries()) {
  paint.setColor(color);
  source.getCanvas().drawRect(kit.LTRBRect(x, 0, x + 1, 2), paint);
}
const snapshot = source.makeImageSnapshot(),
  bytes = requireFixture(
    snapshot.encodeToBytes(),
    "skia-image-widget.test.ts:26: expected snapshot.encodeToBytes()",
  );
snapshot.delete();
paint.delete();
source.dispose();

function fixture(
  image: Image | Icon,
  colorScheme: "light" | "dark" = "light",
  size = 8,
  clock?: { now(): number },
) {
  const root = new Box()
    .flow("column")
    .w(size)
    .h(size)
    .items("start")
    .background(Color.rgb(255, 255, 255))
    .child(image);
  const surface = requireFixture(
      kit.MakeSurface(size, size),
      "skia-image-widget.test.ts:44: expected kit.MakeSurface(size, size)",
    ),
    text = new SkiaText(kit, {}),
    renderer = new SkiaWidgetRenderer();
  let invalidations = 0;
  const iconReads: Promise<Uint8Array>[] = [];
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette(colorScheme),
    colorScheme,
    clock,
    scale: 1,
    assets: {
      read: (path) => {
        if (path === "bad") return Promise.reject(new Error("missing"));
        if (path.startsWith("img/icons/")) {
          const pending = readFile(fileURLToPath(new URL(`../../../${path}`, import.meta.url)));
          iconReads.push(pending);
          return pending;
        }
        return Promise.resolve(bytes);
      },
      rasterizeSvg: () => {
        return fixturePromise(() => {
          const data = new Uint8ClampedArray(32 * 32 * 4);
          for (let y = 2; y < 8; y++) for (let x = 3; x < 13; x++) data[(y * 32 + x) * 4 + 3] = 255;
          return { width: 32, height: 32, data };
        });
      },
    },
    invalidate: () => {
      invalidations++;
    },
    environment: {
      metrics: {
        viewportWidth: size,
        viewportHeight: size,
        containingWidth: size,
        containingHeight: size,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const tree = renderer.tree(root.id);
  return {
    root,
    tree,
    renderer,
    mounted,
    invalidations: () => invalidations,
    iconsReady: async () => {
      await Promise.all(iconReads);
      // Source reads can finish before the shared cache's next-frame vector
      // recording and repaint notification have completed.
      const masks = new SkiaMasks(kit, () => fixturePromise(() => new Uint8Array()));
      try {
        await Promise.all(masks.cache.entries.values());
      } finally {
        masks.dispose();
      }
    },
    frame() {
      renderer.draw(tree);
      const shot = surface.makeImageSnapshot();
      try {
        return Array.from(
          requireFixture(
            shot.readPixels(0, 0, {
              width: size,
              height: size,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "skia-image-widget.test.ts:112: expected shot.readPixels(0, 0, { width: size, height: size, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.S",
          ),
        );
      } finally {
        shot.delete();
      }
    },
    pixel(x: number, y: number) {
      renderer.draw(tree);
      const shot = surface.makeImageSnapshot();
      try {
        return Array.from(
          requireFixture(
            shot.readPixels(x, y, {
              width: 1,
              height: 1,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "skia-image-widget.test.ts:129: expected shot.readPixels(x, y, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, }",
          ),
        );
      } finally {
        shot.delete();
      }
    },
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("Image paints fill, contain and cover using actual decoded pixels", async () => {
  const image = new Image("stripes").w(8).h(8).pixelated();
  let loads = 0;
  image.onLoad(() => {
    loads++;
  });
  const host = fixture(image);
  try {
    await host.tree.imageJobs.get(image.id);
    expect(loads).toBe(1);
    expect(host.invalidations()).toBe(1);
    expect(host.pixel(0, 0)).toEqual([255, 0, 0, 255]);
    image.fit("contain");
    host.mounted.flush();
    expect(host.pixel(0, 0)).toEqual([255, 255, 255, 255]);
    expect(host.pixel(0, 2)).toEqual([255, 0, 0, 255]);
    image.fit("cover");
    host.mounted.flush();
    expect(host.pixel(0, 0)).toEqual([0, 255, 0, 255]);
    expect(host.pixel(7, 7)).toEqual([0, 0, 255, 255]);
  } finally {
    host.dispose();
  }
});

test("Image has intrinsic geometry, reports source errors and releases removed content", async () => {
  const image = new Image("stripes");
  let errors = 0;
  image.onError(() => {
    errors++;
  });
  const host = fixture(image);
  try {
    await host.tree.imageJobs.get(image.id);
    expect(host.tree.rect(image.id)).toMatchObject({ width: 4, height: 2 });
    image.source("bad");
    host.mounted.flush();
    await host.tree.imageJobs.get(image.id);
    expect(errors).toBe(1);
    expect(host.tree.images.nativeImages).toBe(0);
    image.source("stripes");
    host.mounted.flush();
    await host.tree.imageJobs.get(image.id);
    expect(host.tree.images.nativeImages).toBe(1);
    host.root.remove(image);
    host.mounted.flush();
    expect(host.tree.images.nativeImages).toBe(0);
    expect(host.tree.imageJobs.size).toBe(0);
    image.dispose();
  } finally {
    host.dispose();
  }
});

test("one explicit image dimension preserves the intrinsic aspect ratio", async () => {
  for (const { image, width, height } of imageSizingCases("stripes")) {
    const host = fixture(image);
    try {
      await host.tree.imageJobs.get(image.id);
      expect(host.tree.rect(image.id)).toMatchObject({ width, height });
    } finally {
      host.dispose();
    }
  }
});

test("replacing an intrinsic image clamps scrolling before the replacement resolves", async () => {
  const image = new Image("stripes").w(32).flexNone();
  const host = fixture(image);
  const offsets: number[] = [];
  host.root.overflow("auto").onScrollEvent((event) => offsets.push(event.top));
  try {
    host.mounted.flush();
    await host.tree.imageJobs.get(image.id);
    host.tree.scrollTo(host.root.id, 0, 8);
    expect(host.tree.scrollOffsets.get(host.root.id)?.top).toBe(8);
    image.source("bad");
    host.mounted.flush();
    expect(host.tree.scrollOffsets.get(host.root.id)?.top).toBe(0);
    expect(offsets).toEqual([8, 0]);
    await host.tree.imageJobs.get(image.id);
    expect(host.tree.rect(image.id).top).toBe(0);
    expect(host.pixel(0, 0)).toEqual([255, 255, 255, 255]);
  } finally {
    host.dispose();
  }
});

test("scrolling clips child paint and input at the padding edge inside the border", async () => {
  const image = new Image("stripes").w(8).h(16).flexNone();
  const host = fixture(image);
  let presses = 0;
  image.onClick(() => presses++);
  host.root.overflow("auto").border(Color.rgb(0, 0, 0));
  try {
    host.mounted.flush();
    await host.tree.imageJobs.get(image.id);
    host.tree.scrollTo(host.root.id, 0, 5);
    expect(host.pixel(4, 7)).toEqual([0, 0, 0, 255]);
    host.renderer.pointer(host.tree, { type: "down", x: 4, y: 7 });
    host.renderer.pointer(host.tree, { type: "up", x: 4, y: 7 });
    expect(presses).toBe(0);
    host.renderer.pointer(host.tree, { type: "down", x: 4, y: 6 });
    host.renderer.pointer(host.tree, { type: "up", x: 4, y: 6 });
    expect(presses).toBe(1);
  } finally {
    host.dispose();
  }
});

test("rounded overflow clips image corners and rejects input outside the curve", async () => {
  const image = new Image("stripes").w(8).h(8).flexNone();
  const host = fixture(image);
  let presses = 0;
  image.onClick(() => {
    presses++;
  });
  host.root.overflow("hidden").rounded(4);
  try {
    host.mounted.flush();
    await host.tree.imageJobs.get(image.id);
    expect(host.pixel(0, 0)).toEqual([...themePalette("light").background.rgb, 255]);
    host.renderer.pointer(host.tree, { type: "down", x: 0.5, y: 0.5 });
    host.renderer.pointer(host.tree, { type: "up", x: 0.5, y: 0.5 });
    expect(presses).toBe(0);
    host.renderer.pointer(host.tree, { type: "down", x: 4, y: 1 });
    host.renderer.pointer(host.tree, { type: "up", x: 4, y: 1 });
    expect(presses).toBe(1);
    host.root.rounded(0);
    host.mounted.flush();
    expect(host.pixel(0, 0)).toEqual([255, 0, 0, 255]);
    host.renderer.pointer(host.tree, { type: "down", x: 0.5, y: 0.5 });
    host.renderer.pointer(host.tree, { type: "up", x: 0.5, y: 0.5 });
    expect(presses).toBe(2);
  } finally {
    host.dispose();
  }
});

test("raster Glyph uses the full slot with contain sizing and releases replaced assets", async () => {
  const glyph = new Icon({ avatarImg: "stripes" }, { box: 8, icon: 2 });
  const host = fixture(glyph);
  try {
    await host.tree.imageJobs.get(glyph.id);
    expect(host.tree.rect(glyph.id)).toMatchObject({ width: 8, height: 8 });
    expect(host.pixel(0, 0)).toEqual([255, 255, 255, 255]);
    expect(host.pixel(0, 2)).toEqual([255, 0, 0, 255]);
    expect(host.pixel(7, 2)).toEqual([255, 255, 0, 255]);
    glyph.spec({ fileImg: "another", base: "px-close" });
    host.mounted.flush();
    await host.tree.imageJobs.get(glyph.id);
    expect(host.pixel(0, 2)).toEqual([255, 0, 0, 255]);
    glyph.spec("px-close");
    host.mounted.flush();
    expect(host.tree.images.nativeImages).toBe(0);
    expect(host.tree.imageJobs.size).toBe(0);
    glyph.spec({ fileImg: "bad" });
    host.mounted.flush();
    await host.tree.imageJobs.get(glyph.id);
    expect(host.tree.images.nativeImages).toBe(0);
  } finally {
    host.dispose();
  }
});

test("a raster Glyph's shadow follows its pixels without replacing the image", async () => {
  const glyph = new Icon(
    { avatarImg: "stripes" },
    {
      box: 8,
      icon: 2,
      shadow: Color.rgb(0, 0, 0),
    },
  );
  const host = fixture(glyph);
  try {
    await host.tree.imageJobs.get(glyph.id);
    expect(host.pixel(3, 6)[0]).toBeLessThan(255);
    expect(host.pixel(3, 2)).toEqual([0, 255, 0, 255]);
    expect(host.pixel(3, 0)).toEqual([255, 255, 255, 255]);
  } finally {
    host.dispose();
  }
});

test("blueprint glyph filters preserve the browser's light and dark matrices", async () => {
  for (const [scheme, expected] of [
    ["light", [103, 117, 159, 255]],
    ["dark", [208, 230, 255, 255]],
  ] as const) {
    const glyph = new Icon({ img: "stripes" }, { box: 8, icon: 2 });
    const host = fixture(glyph, scheme);
    try {
      await host.tree.imageJobs.get(glyph.id);
      const actual = host.pixel(0, 2);
      for (let channel = 0; channel < 4; channel++)
        expect(Math.abs(actual[channel] - expected[channel])).toBeLessThanOrEqual(1);
    } finally {
      host.dispose();
    }
  }
});

test("shared badge chrome covers raster content in both themes", async () => {
  for (const scheme of ["light", "dark"] as const) {
    const glyph = new Icon({ fileImg: "stripes" }, { box: 28, icon: 24, isShared: true });
    const host = fixture(glyph, scheme, 28);
    try {
      await host.tree.imageJobs.get(glyph.id);
      expect(host.pixel(0, 20)).toEqual([...themePalette(scheme).window.rgb, 255]);
      expect(host.pixel(0, 18)).toEqual([255, 0, 0, 255]);
    } finally {
      host.dispose();
    }
  }
});

test("syncing glyph follows the host clock and releases animation state", async () => {
  const clock = new ManualUiScheduler();
  const glyph = new Icon(null, { box: 28, icon: 24, isSyncing: true });
  const host = fixture(glyph, "light", 32, clock);
  try {
    host.frame();
    await host.iconsReady();
    const initial = host.frame();
    expect(host.tree.painter.animating).toBe(true);
    clock.advance(300);
    expect(host.frame()).not.toEqual(initial);
    clock.advance(900);
    expect(host.frame()).toEqual(initial);
    glyph.syncing(false);
    host.mounted.flush();
    host.frame();
    expect(host.tree.painter.animating).toBe(false);
    clock.advance(150);
    glyph.syncing(true);
    host.mounted.flush();
    expect(host.frame()).toEqual(initial);
    glyph.hidden();
    host.mounted.flush();
    host.frame();
    expect(host.tree.painter.animating).toBe(false);
    clock.advance(150);
    glyph.hidden(false);
    host.mounted.flush();
    expect(host.frame()).toEqual(initial);
  } finally {
    host.dispose();
    clock.dispose();
  }
  expect(host.tree.painter.animating).toBe(false);
});

test("syncing glyph requires an explicit host clock", () => {
  const host = fixture(new Icon(null, { box: 28, icon: 24, isSyncing: true }), "light", 32);
  try {
    expect(() => host.frame()).toThrow("requires a host clock");
  } finally {
    host.dispose();
  }
});

test("cached images and masks paint immediately without queueing a post-paint invalidation", async () => {
  // Warm the shared image and mask caches first.
  const warmImage = new Image("cached-sync-image").w(8).h(8).pixelated();
  const warmHost = fixture(warmImage);
  try {
    await warmHost.tree.imageJobs.get(warmImage.id);
    expect(warmHost.pixel(0, 0)).toEqual([255, 0, 0, 255]);
  } finally {
    warmHost.dispose();
  }
  const warmMask = new Box()
    .w(8)
    .h(8)
    .mask("img/icons/pixelarticons/close.svg")
    .foreground(Color.rgb(0, 0, 255));
  const warmMaskHost = fixture(new Image("cached-sync-image").w(1).h(1));
  warmMaskHost.root.child(warmMask);
  warmMaskHost.mounted.flush();
  try {
    await warmMaskHost.iconsReady();
  } finally {
    warmMaskHost.dispose();
  }

  // Re-mounting the cached image and mask must paint on the first frame, still
  // fire onLoad when registered, and queue no redundant invalidation afterwards.
  let loads = 0;
  const cachedImage = new Image("cached-sync-image")
    .w(8)
    .h(8)
    .pixelated()
    .onLoad(() => {
      loads++;
    });
  const host = fixture(cachedImage);
  const cachedMask = new Box()
    .w(8)
    .h(8)
    .mask("img/icons/pixelarticons/close.svg")
    .foreground(Color.rgb(0, 0, 255));
  host.root.child(cachedMask);
  host.mounted.flush();
  try {
    expect(host.pixel(0, 0)).toEqual([255, 0, 0, 255]);
    const before = host.invalidations();
    await host.tree.imageJobs.get(cachedImage.id);
    await Promise.resolve();
    expect(loads).toBe(1);
    expect(host.invalidations()).toBe(before);
  } finally {
    host.dispose();
  }
});
