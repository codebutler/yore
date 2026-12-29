import { taken } from "./skia-atlas-fixture.ts";
import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
// A node's own painting changed (#2026): the window's cached raster is
// repainted inside that node's extent only, skipping every subtree that
// cannot reach it, and comes out exactly as a full paint does.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Image as ImageWidget } from "../../gui/internal/widgets/image.ts";
import { AudioPlayer } from "../../gui/internal/widgets/audio-player.ts";
import { VideoPlayer } from "../../gui/internal/widgets/video-player.ts";
import { CodeEditor } from "../../gui/internal/widgets/code-editor.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { Window, windowSystem } from "../../gui/internal/widgets/window.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaMasks } from "./skia-masks.ts";
import { FIRST_PAINT_HOLD_MS, SkiaWidgetRenderer, type SkiaTree } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
import type { PaintCull } from "./paint-extent.ts";
import { skiaScrollbarGeometry } from "./skia-scrollbar.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

// A 4×4 mask: a diagonal of opaque pixels.
const maskSurface = requireFixture(
  kit.MakeSurface(4, 4),
  "skia-damage-repaint.test.ts:31: expected kit.MakeSurface(4, 4)",
);
const ink = new kit.Paint();
ink.setColor(kit.BLACK);
maskSurface.getCanvas().clear(kit.TRANSPARENT);
for (let i = 0; i < 4; i++) maskSurface.getCanvas().drawRect(kit.LTRBRect(i, i, i + 1, i + 1), ink);
const maskImage = maskSurface.makeImageSnapshot();
const maskBytes = requireFixture(
  maskImage.encodeToBytes(),
  "skia-damage-repaint.test.ts:37: expected maskImage.encodeToBytes()",
);
maskImage.delete();
ink.delete();
maskSurface.dispose();

function maximumPixelDelta(first: Uint8Array, second: Uint8Array): number {
  if (first.length !== second.length) return Infinity;
  let maximum = 0;
  for (let i = 0; i < first.length; i++)
    maximum = Math.max(maximum, Math.abs(first[i] - second[i]));
  return maximum;
}

test("a mask that arrives repaints its own extent, exactly as a full paint would", async () => {
  // Tiles in a scroller (some outlined, some shadowed, all masked), a label
  // and a rotated tile, whose damage cannot be bounded and repaints whole.
  const tiles = Array.from({ length: 24 }, (_, i) => {
    const tile = new Box()
      .w(28)
      .h(28)
      .flexNone()
      .m(4)
      .opacity(0.7)
      .foreground(Color.rgb(20, 40, 200))
      .background(Color.rgb(240, 240, 250))
      .mask(`tile-${String(i)}.png`);
    if (i >= 12 && i % 5 === 0) tile.outline(Color.rgb(200, 0, 0), 2, 2);
    if (i >= 12 && i % 7 === 0) tile.shadow(Color.rgb(0, 0, 0), 2, 3, 6, 1);
    return tile;
  });
  const grid = new Box().flexRow().wrap().h(150).scrollY().children(tiles);
  const label = new Text("Damage repaint");
  const rotated = new Box()
    .w(30)
    .h(30)
    .rotate(20)
    .foreground(Color.rgb(0, 120, 0))
    .mask("rotated.png");
  const content = new Box()
    .flexCol()
    .p(6)
    .children([label, grid, new Box().flexRow().child(rotated)]);
  const root = new Window({ frame: { name: "Damage", width: 320, height: 260 } }).child(content);
  const surface = requireFixture(
    kit.MakeSurface(400, 320),
    "skia-damage-repaint.test.ts:80: expected kit.MakeSurface(400, 320)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const pending = new Map<string, () => void>();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    assets: {
      read: (path: string) =>
        new Promise<Uint8Array>((resolve) =>
          pending.set(path, () => {
            resolve(maskBytes);
          }),
        ),
    },
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 400,
        viewportHeight: 320,
        containingWidth: 400,
        containingHeight: 320,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree: SkiaTree = renderer.tree(windowSystem(root).frameId());
  const culls: Array<PaintCull | undefined> = [];
  const paint = tree.painter.paint.bind(tree.painter);
  tree.painter.paint = (canvas, scene, layout, sliders, progress, cull, ...rest) => {
    culls.push(cull);
    {
      paint(canvas, scene, layout, sliders, progress, cull, ...rest);
      return;
    }
  };
  const pixels = () => {
    surface.getCanvas().clear(kit.TRANSPARENT);
    renderer.draw(tree);
    const image = surface.makeImageSnapshot();
    try {
      return requireFixture(
        image.readPixels(0, 0, {
          width: 400,
          height: 320,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Premul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-damage-repaint.test.ts:120: expected image.readPixels(0, 0, { width: 400, height: 320, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Premul, colorSpace: kit.ColorSpace.SRGB",
      );
    } finally {
      image.delete();
    }
  };
  const arrive = async (path: string) => {
    requireFixture(
      pending.get(path),
      "skia-damage-repaint.test.ts:134: expected pending.get(path)",
    )();
    pending.delete(path);
    // The decode and the renderer's notification are asynchronous.
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  try {
    root.reveal(false);
    pixels();
    // A new window's first frame waits for its masks (the first-paint hold);
    // this one is shown without them, once the hold runs out.
    await Bun.sleep(FIRST_PAINT_HOLD_MS);
    pixels();
    expect(tree.firstPaintHeld).toBe(false);
    // Whatever settles asynchronously after mounting, then a settled
    // picture to repaint into.
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    pixels();
    pixels();
    expect(pending.size).toBe(25);
    let partial = 0;
    // Arriving removes each one from `pending`: iterate a copy.
    const paths = Array.from(pending.keys());
    // Several distinct visible masks can settle together. A small count cap
    // used to turn this into a full-window record even though their combined
    // painted area is tiny.
    const batch = paths.splice(0, 12);
    for (const path of batch) {
      requireFixture(
        pending.get(path),
        "skia-damage-repaint.test.ts:156: expected pending.get(path)",
      )();
      pending.delete(path);
    }
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    culls.length = 0;
    const batchRepainted = pixels();
    expect(culls.some((cull) => cull !== undefined)).toBe(true);
    partial += batch.length;
    tree.invalidate();
    expect(maximumPixelDelta(batchRepainted, pixels())).toBe(0);
    // Shadows and outlines can make neighbouring tile extents meet. Verify
    // that coalescing such a batch still paints exactly the full reference.
    const decorated = ["tile-14.png", "tile-15.png", "tile-20.png", "tile-21.png"];
    for (const path of decorated) {
      expect(paths.includes(path)).toBe(true);
      requireFixture(
        pending.get(path),
        "skia-damage-repaint.test.ts:171: expected pending.get(path)",
      )();
      pending.delete(path);
      paths.splice(paths.indexOf(path), 1);
    }
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    culls.length = 0;
    const decoratedRepainted = pixels();
    tree.invalidate();
    expect(maximumPixelDelta(decoratedRepainted, pixels())).toBe(0);
    for (const path of paths) {
      culls.length = 0;
      await arrive(path);
      const repainted = pixels();
      if (culls.some((cull) => cull !== undefined)) partial++;
      // The same frame, painted whole.
      tree.invalidate();
      culls.length = 0;
      const full = pixels();
      expect(culls.every((cull) => cull === undefined)).toBe(true);
      expect({ path, maximum: maximumPixelDelta(repainted, full) }).toEqual({
        path,
        maximum: 0,
      });
    }
    // The two batches and remaining individual masks all preserve pixels;
    // the first batch and eight plain individual masks stay on partial paint.
    expect(partial).toBe(20);
    rotated.hidden();
    mounted.flush();
    tree.invalidate();
    pixels();
    pixels();
    pixels();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // A text patch changes both scene and layout revisions while the rest of
    // this bounded window keeps its pixels.
    culls.length = 0;
    label.text("Damage changed");
    mounted.flush();
    const changed = pixels();
    expect(culls.some((cull) => cull !== undefined)).toBe(true);
    tree.invalidate();
    expect(Buffer.compare(changed, pixels())).toBe(0);
    // Removing a subtree releases masks even though the change log need only
    // name its former parent at the start of the batch.
    content.replaceChildren([label]);
    mounted.flush();
    expect(tree.maskSources.size).toBe(0);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("resources return with a subtree moved between windows", () => {
  const surface = requireFixture(
    kit.MakeSurface(400, 300),
    "skia-damage-repaint.test.ts:225: expected kit.MakeSurface(400, 300)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const holderA = new Box();
  const holderB = new Box();
  const first = new Window({ frame: { name: "First", width: 180, height: 140 } }).child(holderA);
  const second = new Window({ frame: { name: "Second", width: 180, height: 140 } }).child(holderB);
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    assets: { read: () => fixturePromise(() => maskBytes) },
    audioMedia: () => ({
      source() {},
      currentTime: 0,
      duration: 0,
      play: async () => {},
      pause() {},
      seek() {},
      volume: 1,
      playbackRate: 1,
      onLoadedMetadata: () => () => {},
      onTimeUpdate: () => () => {},
      onEnded: () => () => {},
      onError: () => () => {},
      dispose: async () => {},
    }),
    videoMedia: {
      available: () => true,
      create: () => ({ sync() {}, command() {}, image: () => null, dispose() {} }),
    },
    environment: {
      typography: { family: "ui" as const, size: 14 },
      metrics: {
        viewportWidth: 400,
        viewportHeight: 300,
        containingWidth: 400,
        containingHeight: 300,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  };
  const mountedA = first.mount(renderer, target);
  const mountedB = second.mount(renderer, target);
  const treeA = renderer.tree(first.frameId());
  const treeB = renderer.tree(second.frameId());
  const masked = new Box().mask("tile.png");
  const image = new ImageWidget("image.png");
  const audio = new AudioPlayer().source("sound.mp3");
  const video = new VideoPlayer().source("movie.mp4");
  const moving = new Box().children([new Box().children([masked, image, audio, video])]);
  const snapshot = moving.snapshot();
  const attach = (tree: SkiaTree, holder: Box, children: (typeof snapshot)[]) =>
    renderer.apply(tree, [{ type: "children", id: holder.id, children }]);
  const owners = (tree: SkiaTree) => ({
    masks: tree.maskSources.has(masked.id),
    images: tree.imageSources.has(image.id),
    audio: [...tree.media.ids()].includes(audio.id),
    video: tree.videoIds.has(video.id),
  });
  try {
    attach(treeA, holderA, [snapshot]);
    expect(owners(treeA)).toEqual({ masks: true, images: true, audio: true, video: true });
    attach(treeA, holderA, []);
    expect(owners(treeA)).toEqual({ masks: false, images: false, audio: false, video: false });
    attach(treeB, holderB, [snapshot]);
    expect(owners(treeB)).toEqual({ masks: true, images: true, audio: true, video: true });
    attach(treeB, holderB, []);
    attach(treeA, holderA, [snapshot]);
    expect(owners(treeA)).toEqual({ masks: true, images: true, audio: true, video: true });
  } finally {
    mountedA.dispose();
    mountedB.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("an atlas sprite added by another window leaves this retained picture cached", async () => {
  const firstAsset = "img/icons/pixelarticons/window-first.svg";
  const secondAsset = "img/icons/pixelarticons/window-second.svg";
  const svg = new TextEncoder().encode('<svg viewBox="0 0 24 24"><path d="M0 0h12v24H0z"/></svg>');
  const first = new Window({ frame: { name: "First", width: 180, height: 140 } }).child(
    new Box().w(24).h(24).mask(firstAsset),
  );
  const second = new Window({ frame: { name: "Second", width: 180, height: 140 } }).child(
    new Box().w(24).h(24).mask(secondAsset),
  );
  const surface = requireFixture(
    kit.MakeSurface(400, 300),
    "skia-damage-repaint.test.ts:318: expected kit.MakeSurface(400, 300)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    assets: { read: () => fixturePromise(() => svg) },
    environment: {
      typography: { family: "ui" as const, size: 14 },
      metrics: {
        viewportWidth: 400,
        viewportHeight: 300,
        containingWidth: 400,
        containingHeight: 300,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  };
  const mountedA = first.mount(renderer, target);
  const mountedB = second.mount(renderer, target);
  const firstTree = renderer.tree(first.frameId());
  const secondTree = renderer.tree(second.frameId());
  try {
    first.reveal(false);
    second.reveal(false);
    for (let i = 0; i < 30; i++) {
      mountedA.flush();
      renderer.draw(firstTree);
      if (firstTree.masks.cache.atlas(firstAsset, 24, 24, 1)) break;
      await Bun.sleep(5);
    }
    const atlas = requireFixture(
      firstTree.masks.cache.atlas(firstAsset, 24, 24, 1),
      "skia-damage-repaint.test.ts:355: expected firstTree.masks.cache.atlas(firstAsset, 24, 24, 1)",
    );
    expect(atlas).not.toBeNull();
    expect(taken(atlas).sprite(firstAsset)).not.toBeNull();
    renderer.draw(firstTree);
    await Bun.sleep(5);
    renderer.draw(firstTree);
    let firstPaints = 0;
    const firstPaintModes: boolean[] = [];
    const original = firstTree.painter.paint.bind(firstTree.painter);
    firstTree.painter.paint = (...args) => {
      firstPaints++;
      firstPaintModes.push(args[6] === true);
      {
        original(...args);
        return;
      }
    };
    renderer.draw(firstTree);
    expect(firstPaints).toBe(0);
    for (let i = 0; i < 30; i++) {
      mountedB.flush();
      renderer.draw(secondTree);
      if (firstTree.masks.cache.atlas(secondAsset, 24, 24, 1)) break;
      await Bun.sleep(5);
    }
    expect(firstTree.masks.cache.atlas(secondAsset, 24, 24, 1)).toBe(atlas);
    renderer.draw(firstTree);
    expect(firstPaints).toBe(0);

    // Several snapshots of a sprite this picture uses must re-record it, then
    // settle back to reuse. They are asynchronous resource changes, not an
    // animated window that should enter direct-paint mode indefinitely.
    const cache = firstTree.masks.cache;
    const variant = cache.atlasVariant(firstAsset, 24, 24, 1);
    for (let i = 0; i < 3; i++) {
      cache.atlasVersions.set(variant, cache.atlasVersion(variant) + 1);
      cache.atlasRevision++;
      renderer.draw(firstTree);
    }
    const afterSnapshots = firstPaints;
    renderer.draw(firstTree);
    expect(firstPaints).toBe(afterSnapshots);

    // Resource arrivals must not disable the normal direct-paint fallback for
    // a window whose non-atlas inputs really keep changing every frame.
    for (const theme of ["dark", "light", "dark"] as const) {
      target.palette = themePalette(theme);
      renderer.draw(firstTree);
    }
    expect(firstPaintModes.slice(-3)).toEqual([true, true, false]);
  } finally {
    mountedA.dispose();
    mountedB.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("fractional DPR and scrolled damage agree with a full paint", async () => {
  for (const scale of [1.25, 1.5, 2]) {
    const width = 400 * scale;
    const height = 300 * scale;
    const surface = requireFixture(
      kit.MakeSurface(width, height),
      "skia-damage-repaint.test.ts:414: expected kit.MakeSurface(width, height)",
    );
    const text = new SkiaText(kit, { ui: face, mono: face, code: face });
    const renderer = new SkiaWidgetRenderer();
    let arrive!: () => void;
    const tile = new Box()
      .w(41)
      .h(37)
      .flexNone()
      .background(Color.rgb(200, 40, 30))
      .mask(`dpr-tile-${String(scale)}.png`);
    const scroller = new Box()
      .w(130)
      .h(105)
      .scrollY()
      .flexCol()
      .children([new Box().h(32).flexNone(), tile, new Box().h(200).flexNone()]);
    const root = new Window({ frame: { name: "DPR", width: 250, height: 190 } }).child(scroller);
    root.move(13.3, 7.7);
    const mounted = root.mount(renderer, {
      kit,
      surface,
      text,
      scale,
      palette: themePalette("light"),
      reducedMotion: true,
      assets: {
        read: () =>
          new Promise<Uint8Array>(
            (resolve) =>
              (arrive = () => {
                resolve(maskBytes);
              }),
          ),
      },
      environment: {
        typography: { family: "ui", size: 14 },
        metrics: {
          viewportWidth: 400,
          viewportHeight: 300,
          containingWidth: 400,
          containingHeight: 300,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
      },
    });
    const tree = renderer.tree(root.frameId());
    const culls: Array<PaintCull | undefined> = [];
    const paint = tree.painter.paint.bind(tree.painter);
    tree.painter.paint = (canvas, scene, layout, sliders, progress, cull, ...rest) => {
      culls.push(cull);
      {
        paint(canvas, scene, layout, sliders, progress, cull, ...rest);
        return;
      }
    };
    const pixels = () => {
      surface.getCanvas().clear(kit.TRANSPARENT);
      renderer.draw(tree);
      return requireFixture(
        surface.getCanvas().readPixels(0, 0, {
          width,
          height,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Premul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-damage-repaint.test.ts:465: expected surface.getCanvas().readPixels(0, 0, { width, height, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Premul, colorSpace: kit.ColorSpace.",
      );
    };
    try {
      root.reveal(false);
      // Shown without its mask, once the first-paint hold runs out.
      pixels();
      await Bun.sleep(FIRST_PAINT_HOLD_MS);
      for (const offset of [27, 0]) {
        scroller.scrollTo(0, offset);
        pixels();
        await Bun.sleep(0); // the retained extent snapshot follows the full frame
        pixels();
        culls.length = 0;
        tile.background(Color.rgb(30 + offset, 80, 190));
        mounted.flush();
        const partial = pixels();
        expect(culls.some((cull) => cull !== undefined)).toBe(true);
        tree.invalidate();
        const full = pixels();
        expect(maximumPixelDelta(partial, full)).toBeLessThanOrEqual(1);
        if (offset === 27) {
          arrive();
          for (let i = 0; i < 8; i++) await Bun.sleep(0);
          culls.length = 0;
          const masked = pixels();
          expect(culls.some((cull) => cull !== undefined)).toBe(true);
          tree.invalidate();
          expect(maximumPixelDelta(masked, pixels())).toBeLessThanOrEqual(1);
        }
      }
    } finally {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    }
  }
});

test("editor paint invalidations survive recording and repainting", async () => {
  const surface = requireFixture(
    kit.MakeSurface(400, 300),
    "skia-damage-repaint.test.ts:507: expected kit.MakeSurface(400, 300)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const editor = new CodeEditor()
    .doc(Array.from({ length: 15 }, (_, i) => `line ${String(i)}`).join("\n"))
    .grow();
  const root = new Window({ frame: { name: "Editor", width: 260, height: 180 } }).child(editor);
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 400,
        viewportHeight: 300,
        containingWidth: 400,
        containingHeight: 300,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.frameId());
  const culls: Array<PaintCull | undefined> = [];
  const paint = tree.painter.paint.bind(tree.painter);
  tree.painter.paint = (canvas, scene, layout, sliders, progress, cull, ...rest) => {
    culls.push(cull);
    {
      paint(canvas, scene, layout, sliders, progress, cull, ...rest);
      return;
    }
  };
  const draw = () => {
    renderer.draw(tree);
    return requireFixture(
      surface.getCanvas().readPixels(0, 0, {
        width: 400,
        height: 300,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Premul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "skia-damage-repaint.test.ts:543: expected surface.getCanvas().readPixels(0, 0, { width: 400, height: 300, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Premul, colorSpace: kit.C",
    );
  };
  try {
    root.reveal(false);
    draw();
    draw();
    await Bun.sleep(0);
    draw();
    const before = tree.scrollMetrics(editor.id).scrollHeight;
    const beforeBar = skiaScrollbarGeometry(
      { ...tree.scrollMetrics(editor.id), scrollLeft: 0, scrollTop: 0 },
      tree.layout.get(editor.id).scrollbarGutter,
    ).vertical;
    expect(beforeBar).not.toBeNull();
    editor.doc(Array.from({ length: 35 }, (_, i) => `line ${String(i)}`).join("\n"));
    mounted.flush();
    draw(); // the editor discovers its new extent while painting
    const after = tree.scrollMetrics(editor.id).scrollHeight;
    expect(after).toBeGreaterThan(before);
    culls.length = 0;
    const repaired = draw();
    expect(culls.length).toBeGreaterThan(0);
    const bar = skiaScrollbarGeometry(
      { ...tree.scrollMetrics(editor.id), scrollLeft: 0, scrollTop: 0 },
      tree.layout.get(editor.id).scrollbarGutter,
    ).vertical;
    expect(bar).not.toBeNull();
    expect(
      requireFixture(bar, "skia-damage-repaint.test.ts:576: expected bar").thumb.height,
    ).toBeLessThan(
      requireFixture(beforeBar, "skia-damage-repaint.test.ts:576: expected beforeBar").thumb.height,
    );
    tree.invalidate();
    expect(maximumPixelDelta(repaired, draw())).toBeLessThanOrEqual(1);
    draw();
    await Bun.sleep(0);
    draw();
    // A caret blink is paint-only damage on this same editor node.
    culls.length = 0;
    tree.invalidateNode(editor.id);
    const caret = draw();
    expect(culls.some((cull) => cull !== undefined)).toBe(true);
    tree.invalidate();
    expect(maximumPixelDelta(caret, draw())).toBeLessThanOrEqual(1);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("damage raised during a full or partial paint reaches the next frame", async () => {
  const surface = requireFixture(
    kit.MakeSurface(400, 300),
    "skia-damage-repaint.test.ts:597: expected kit.MakeSurface(400, 300)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const tile = new Box()
    .w(25)
    .h(25)
    .background(Color.rgb(200, 30, 60));
  const root = new Window({ frame: { name: "Damage queue", width: 250, height: 180 } }).child(tile);
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 400,
        viewportHeight: 300,
        containingWidth: 400,
        containingHeight: 300,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.frameId());
  const culls: Array<PaintCull | undefined> = [];
  let invalidateInsidePaint = false;
  const paint = tree.painter.paint.bind(tree.painter);
  tree.painter.paint = (canvas, scene, layout, sliders, progress, cull, ...rest) => {
    culls.push(cull);
    if (invalidateInsidePaint) {
      invalidateInsidePaint = false;
      tree.invalidateNode(tile.id);
    }
    {
      paint(canvas, scene, layout, sliders, progress, cull, ...rest);
      return;
    }
  };
  try {
    root.reveal(false);
    renderer.draw(tree);
    await Bun.sleep(0);
    for (let i = 0; i < 4; i++) renderer.draw(tree);
    tree.invalidate();
    invalidateInsidePaint = true;
    renderer.draw(tree);
    culls.length = 0;
    renderer.draw(tree);
    expect(culls.some((cull) => cull !== undefined)).toBe(true);
    invalidateInsidePaint = true;
    tree.invalidateNode(tile.id);
    renderer.draw(tree);
    culls.length = 0;
    renderer.draw(tree);
    expect(culls.some((cull) => cull !== undefined)).toBe(true);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("a cached window composites active opacity like a direct full paint", async () => {
  const root = new Window({ frame: { name: "Opacity", width: 180, height: 120 } }).child(
    new Box()
      .w(140)
      .h(70)
      .background(Color.rgb(220, 40, 70)),
  );
  const surface = requireFixture(
    kit.MakeSurface(240, 180),
    "skia-damage-repaint.test.ts:668: expected kit.MakeSurface(240, 180)",
  );
  const scratch = requireFixture(
    kit.MakeSurface(240, 180),
    "skia-damage-repaint.test.ts:669: expected kit.MakeSurface(240, 180)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const palette = themePalette("light");
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette,
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 240,
        viewportHeight: 180,
        containingWidth: 240,
        containingHeight: 180,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(windowSystem(root).frameId());
  const pixels = (canvas: ReturnType<typeof surface.getCanvas>) =>
    requireFixture(
      canvas.readPixels(0, 0, {
        width: 240,
        height: 180,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Premul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "skia-damage-repaint.test.ts:695: expected canvas.readPixels(0, 0, { width: 240, height: 180, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Premul, colorSpace: kit.ColorSpace.SRG",
    );
  try {
    root.reveal(false);
    renderer.draw(tree);
    await Bun.sleep(0);
    const state = {
      visible: true,
      minimized: false,
      active: true,
      closed: false,
      collapsed: false,
      maximized: false,
      attention: false,
      notResponding: false,
      offDesktop: false,
      taskButtonHidden: false,
      pinned: false,
      unsaved: false,
    };
    for (const active of [false, true, false]) {
      const projection = renderer.prepareWindowFrameProjection(tree, {
        id: tree.scene.rootId,
        revision: tree.frameProjectionIssuedRevision + 1,
        expectedAcceptedRevision: tree.frameProjectionAcceptedRevision,
        state: { ...state, active },
      });
      projection.commit();
      projection.publish();
      renderer.draw(tree);
      const cached = pixels(surface.getCanvas());
      const directCanvas = scratch.getCanvas();
      directCanvas.clear(kit.Color(...palette.background.rgb, palette.background.opacity));
      directCanvas.save();
      directCanvas.translate(tree.left, tree.top);
      tree.painter.paint(
        directCanvas,
        tree.scene,
        tree.layout,
        tree.pendingSliderProjections,
        tree.progressStarts,
      );
      directCanvas.restore();
      expect(maximumPixelDelta(cached, pixels(directCanvas))).toBeLessThanOrEqual(1);
    }
  } finally {
    mounted.dispose();
    text.dispose();
    scratch.dispose();
    surface.dispose();
  }
});

test("quiet atlas convergence replaces a fallback raster but another size leaves it cached", async () => {
  const asset = "img/icons/pixelarticons/quiet-window.svg";
  const svg = new TextEncoder().encode('<svg viewBox="0 0 24 24"><path d="M0 0h12v24H0z"/></svg>');
  const root = new Window({ frame: { name: "Quiet", width: 180, height: 140 } }).child(
    new Box().w(24).h(24).mask(asset),
  );
  const surface = requireFixture(
    kit.MakeSurface(400, 300),
    "skia-damage-repaint.test.ts:759: expected kit.MakeSurface(400, 300)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  let frameRequested = false;
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    assets: { read: () => fixturePromise(() => svg) },
    invalidate: () => {
      frameRequested = true;
    },
    environment: {
      typography: { family: "ui" as const, size: 14 },
      metrics: {
        viewportWidth: 400,
        viewportHeight: 300,
        containingWidth: 400,
        containingHeight: 300,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  };
  const mounted = root.mount(renderer, target);
  const tree = renderer.tree(root.frameId());
  try {
    root.visible(true);
    for (let i = 0; i < 40; i++) {
      mounted.flush();
      renderer.draw(tree);
      if (tree.masks.cache.atlas(asset, 24, 24, 1)) break;
      await Bun.sleep(5);
    }
    const cache = tree.masks.cache;
    expect(cache.atlas(asset, 24, 24, 1)).not.toBeNull();
    renderer.draw(tree);
    const fallback = tree.cachedPicture;
    expect(fallback).not.toBeNull();
    const hits = cache.stats.atlasHits;
    frameRequested = false;
    // No draw, scene update or other invalidation while the atlas goes quiet.
    await Bun.sleep(250);
    expect(frameRequested).toBe(true);
    renderer.draw(tree);
    expect(tree.cachedPicture).not.toBe(fallback);
    expect(cache.stats.atlasHits).toBeGreaterThan(hits);
    const converged = tree.cachedPicture,
      snapshots = cache.stats.atlasSnapshots;
    const total = cache.stats.drawHits,
      atlas = cache.stats.atlasHits;
    renderer.draw(tree);
    expect(tree.cachedPicture).toBe(converged);
    expect(cache.stats.drawHits).toBe(total);
    expect(cache.stats.atlasHits).toBe(atlas);
    expect(cache.stats.atlasSnapshots).toBe(snapshots);
    const other = new SkiaMasks(kit, () => fixturePromise(() => svg));
    try {
      await other.set(1, asset);
      frameRequested = false;
      other.draw(
        1,
        surface.getCanvas(),
        { left: 0, top: 0, right: 32, bottom: 32, width: 32, height: 32 },
        { rgb: [255, 255, 255], opacity: 1 },
      );
      await Promise.all(cache.atlasJobs.values());
      await Bun.sleep(250);
      expect(frameRequested).toBe(false);
      renderer.draw(tree);
      expect(tree.cachedPicture).toBe(converged);
    } finally {
      other.dispose();
    }
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

// At a fractional scale a damage rect's edge can land on a device pixel's
// centre (window x 481 at scale 1.5, gutter 16: raster x 745.5). The GPU
// then decides that pixel one way for the repaint's clear and another for
// its draws, so the pixel is drawn over without being cleared: a window's
// shadow column grew darker with every repaint (dpr 1.5, `[skia-damage]`
// max delta 160-220, Text's right edge). The repaint's clip lies on whole
// raster pixels, so there is no tie to decide.
test("a bounded repaint clips on whole raster pixels at a fractional scale", async () => {
  const scale = 1.5;
  const surface = requireFixture(
    kit.MakeSurface(400 * scale, 300 * scale),
    "expected damage-repaint surface",
  );
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  // Odd CSS edges: at 1.5 each lands on a half raster pixel.
  const swatch = new Box()
    .w(41)
    .h(37)
    .m(3)
    .flexNone()
    .background(Color.rgb(200, 40, 30));
  const root = new Window({ frame: { name: "Ties", width: 251, height: 191 } }).child(
    new Box().p(5).child(swatch),
  );
  root.move(13, 7);
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 400,
        viewportHeight: 300,
        containingWidth: 400,
        containingHeight: 300,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.frameId());
  const pixels = () => {
    surface.getCanvas().clear(kit.TRANSPARENT);
    renderer.draw(tree);
    return requireFixture(
      surface.getCanvas().readPixels(0, 0, {
        width: 400 * scale,
        height: 300 * scale,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Premul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "expected damage-repaint pixels",
    );
  };
  // Every clear under a clip: the innermost clip rect still in force (save
  // and restore followed), mapped to raster pixels.
  type Canvas = ReturnType<typeof surface.getCanvas>;
  const proto = Object.getPrototypeOf(surface.getCanvas()) as Canvas;
  const original = Object.create(null) as Canvas;
  Object.defineProperties(original, Object.getOwnPropertyDescriptors(proto));
  const clips = new Map<Canvas, (number[] | null)[]>();
  const stack = (canvas: Canvas) => {
    let found = clips.get(canvas);
    if (!found) clips.set(canvas, (found = [null]));
    return found;
  };
  const cleared: number[][] = [];
  const coordinate = (value: unknown, label: string): number => {
    if (typeof value !== "number") throw new Error(`Expected numeric ${label}`);
    return value;
  };
  proto.save = function (this: Canvas) {
    const own = stack(this);
    own.push(own.at(-1) ?? null);
    original.save.call(this);
  };
  proto.restore = function (this: Canvas) {
    const own = stack(this);
    if (own.length > 1) own.pop();
    original.restore.call(this);
  };
  proto.clipRect = function (this: Canvas, rect, op, antialias) {
    const m = this.getTotalMatrix();
    if (!(rect instanceof Float32Array))
      throw new Error("Expected CanvasKit Float32Array clip rectangle");
    const [l, t, r, b] = [
      coordinate(rect[0], "clip left"),
      coordinate(rect[1], "clip top"),
      coordinate(rect[2], "clip right"),
      coordinate(rect[3], "clip bottom"),
    ];
    // Scale and translate only (no rotation in a window raster).
    stack(this)[stack(this).length - 1] = [
      coordinate(m[0], "matrix scale x") * l + coordinate(m[2], "matrix x translation"),
      coordinate(m[4], "matrix scale y") * t + coordinate(m[5], "matrix y translation"),
      coordinate(m[0], "matrix scale x") * r + coordinate(m[2], "matrix x translation"),
      coordinate(m[4], "matrix scale y") * b + coordinate(m[5], "matrix y translation"),
    ];
    original.clipRect.call(this, rect, op, antialias);
  };
  proto.clear = function (this: Canvas, color) {
    const clip = stack(this).at(-1);
    if (clip) cleared.push(clip);
    original.clear.call(this, color);
  };
  const culls: Array<PaintCull | undefined> = [];
  const paintTree = tree.painter.paint.bind(tree.painter);
  tree.painter.paint = (canvas, scene, layout, sliders, progress, cull, ...rest) => {
    culls.push(cull);
    paintTree(canvas, scene, layout, sliders, progress, cull, ...rest);
  };
  try {
    root.reveal(false);
    // Settle: the window records, then reuses its raster, and the retained
    // extent snapshot follows a full frame.
    for (let i = 0; i < 4; i++) {
      pixels();
      await Bun.sleep(0);
    }
    cleared.length = 0;
    culls.length = 0;
    swatch.background(Color.rgb(30, 80, 190));
    mounted.flush();
    const partial = pixels();
    // A bounded repaint, cleared under its clip.
    expect(culls.some((cull) => cull !== undefined)).toBe(true);
    expect(cleared.length).toBeGreaterThan(0);
    for (const edges of cleared)
      for (const edge of edges) expect(Math.abs(edge - Math.round(edge))).toBeLessThan(1e-6);
    tree.invalidate();
    expect(maximumPixelDelta(partial, pixels())).toBeLessThanOrEqual(1);
  } finally {
    Object.defineProperties(proto, Object.getOwnPropertyDescriptors(original));
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
