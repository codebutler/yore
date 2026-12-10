// An image that finishes loading can move a scroll extent (layout reads its
// natural size). Its scrollers' offsets are clamped once, at the next frame,
// however many images landed, and never for an image whose box is fixed or
// whose laid-out box the load leaves as it was.
import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Image as ImageWidget } from "../../gui/internal/widgets/image.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

function png(width: number, height: number): Uint8Array {
  const surface = requireFixture(kit.MakeSurface(width, height), "png surface");
  surface.getCanvas().clear(kit.BLACK);
  const image = surface.makeImageSnapshot();
  const bytes = requireFixture(image.encodeToBytes(), "png bytes");
  image.delete();
  surface.dispose();
  return bytes;
}
const assets: Record<string, Uint8Array> = {
  "tall.png": png(4, 200),
  "short.png": png(4, 10),
  // The same picture at a URL nothing has decoded yet: a decoded URL is
  // shared and lands at once, and this test is about images that land later.
  "short-new.png": png(4, 10),
  "tall-new.png": png(4, 200),
};

test("loaded images clamp their scrollers once, at the next frame", async () => {
  const surface = requireFixture(kit.MakeSurface(300, 300), "frame surface");
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const images = Array.from({ length: 4 }, () => new ImageWidget("tall.png").flexNone());
  const scroller = new Box().w(100).h(100).scrollY().flexCol().children(images);
  const fixed = new ImageWidget("short.png").w(4).h(10).flexNone();
  const fixedScroller = new Box()
    .w(100)
    .h(100)
    .scrollY()
    .flexCol()
    .children([new Box().h(300).flexNone(), fixed]);
  const root = new Window({ frame: { name: "Images", width: 280, height: 280 } }).child(
    new Box().flexRow().children([scroller, fixedScroller]),
  );
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    assets: { read: (path) => fixturePromise(() => requireFixture(assets[path], path)) },
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 300,
        viewportHeight: 300,
        containingWidth: 300,
        containingHeight: 300,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.frameId());
  const settle = async () => {
    for (let i = 0; i < 8; i++) await Bun.sleep(0);
  };
  const reconciled: number[] = [];
  const scrollTo = tree.scrollTo.bind(tree);
  tree.scrollTo = (id, left, top) => {
    reconciled.push(id);
    scrollTo(id, left, top);
  };
  try {
    root.reveal(false);
    renderer.draw(tree);
    await settle();
    renderer.draw(tree);
    scroller.scrollTo(0, 700);
    fixedScroller.scrollTo(0, 210);
    renderer.draw(tree);
    expect(tree.scrollOffsets.get(scroller.id)?.top).toBe(700);
    // Every image shrinks the extent: 800 → 40.
    for (const image of images) image.source("short-new.png");
    fixed.source("tall-new.png");
    // Applying the change reconciles every scroller (the scene changed).
    mounted.flush();
    reconciled.length = 0;
    await settle();
    // Nothing reconciles as each image lands …
    expect(reconciled).toEqual([]);
    // … the next frame clamps the scroller once, and leaves the scroller
    // around the fixed-size image alone.
    renderer.draw(tree);
    expect(reconciled).toEqual([scroller.id]);
    expect(tree.scrollOffsets.get(scroller.id)?.top).toBe(0);
    expect(tree.scrollOffsets.get(fixedScroller.id)?.top).toBe(210);
    reconciled.length = 0;
    renderer.draw(tree);
    expect(reconciled).toEqual([]);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("an image that loads at the size layout already gave it reconciles nothing", async () => {
  const surface = requireFixture(kit.MakeSurface(300, 300), "frame surface");
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  // Each row is 30px tall whatever the picture's natural size, and as wide
  // as the column: a load changes what layout reads, not the box it gives.
  const images = Array.from({ length: 12 }, () =>
    new ImageWidget("short.png").h(30).flexNone().alignSelf("stretch"),
  );
  const scroller = new Box().w(100).h(100).scrollY().flexCol().children(images);
  const root = new Window({ frame: { name: "Images", width: 280, height: 280 } }).child(scroller);
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    assets: { read: (path) => fixturePromise(() => requireFixture(assets[path], path)) },
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 300,
        viewportHeight: 300,
        containingWidth: 300,
        containingHeight: 300,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.frameId());
  const settle = async () => {
    for (let i = 0; i < 8; i++) await Bun.sleep(0);
  };
  const reconciled: number[] = [];
  const scrollTo = tree.scrollTo.bind(tree);
  tree.scrollTo = (id, left, top) => {
    reconciled.push(id);
    scrollTo(id, left, top);
  };
  try {
    root.reveal(false);
    renderer.draw(tree);
    await settle();
    renderer.draw(tree);
    const box = (id: number) => {
      const { width, height } = tree.rect(id);
      return { width, height };
    };
    const before = images.map((image) => box(image.id));
    scroller.scrollTo(0, 200);
    renderer.draw(tree);
    expect(tree.scrollOffsets.get(scroller.id)?.top).toBe(200);
    for (const image of images) image.source("tall.png");
    mounted.flush();
    reconciled.length = 0;
    await settle();
    renderer.draw(tree);
    expect(images.map((image) => box(image.id))).toEqual(before);
    expect(reconciled).toEqual([]);
    expect(tree.scrollOffsets.get(scroller.id)?.top).toBe(200);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
