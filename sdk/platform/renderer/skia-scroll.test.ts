import { required as requireFixture } from "../../std/testing/required.ts";
import { Color } from "../../std/color.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import {
  transformedScrollCases,
  transformedScrollFixture,
  roundedOverflowFixture,
  roundedOverflowPoints,
  mixedOverflowFixture,
  mixedOverflowCases,
  scrollViewFixture,
  scrollAlignmentCases,
  nestedScrollViewFixture,
} from "../../gui/internal/fixtures/scroll-view.ts";
import { ScrollView } from "../../gui/internal/widgets/scroll-view.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { skiaScrollbarGeometry, skiaScrollbarHover } from "./skia-scrollbar.ts";
import { themePalette } from "../theme-palette.ts";
import { windowSystem } from "../../gui/internal/widgets/window.ts";
const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

test("scrollbar geometry places the bars in layout's gutter and moves thumbs with the offsets", () => {
  // The client box: an 80px padding box less a 16px gutter on each axis.
  const metrics = {
    left: 0,
    top: 0,
    width: 64,
    height: 64,
    scrollWidth: 160,
    scrollHeight: 160,
    scrollLeft: 0,
    scrollTop: 0,
  };
  const gutter = { right: 16, bottom: 16 };
  const initial = skiaScrollbarGeometry(metrics, gutter);
  expect(initial.vertical?.track).toMatchObject({ left: 64, right: 80, bottom: 64 });
  expect(initial.horizontal?.track).toMatchObject({ top: 64, right: 64, bottom: 80 });
  expect(initial.corner).toMatchObject({ left: 64, top: 64, right: 80, bottom: 80 });
  const moved = skiaScrollbarGeometry({ ...metrics, scrollLeft: 80, scrollTop: 80 }, gutter);
  expect(
    requireFixture(moved.vertical, "skia-scroll.test.ts:47: expected moved.vertical").thumb.top,
  ).toBeGreaterThan(
    requireFixture(initial.vertical, "skia-scroll.test.ts:47: expected initial.vertical").thumb.top,
  );
  expect(
    requireFixture(moved.horizontal, "skia-scroll.test.ts:48: expected moved.horizontal").thumb
      .left,
  ).toBeGreaterThan(
    requireFixture(initial.horizontal, "skia-scroll.test.ts:48: expected initial.horizontal").thumb
      .left,
  );
  expect(skiaScrollbarGeometry(metrics, undefined)).toMatchObject({
    vertical: null,
    horizontal: null,
  });
  expect(skiaScrollbarGeometry(metrics, { right: 16, bottom: 0 })).toMatchObject({
    horizontal: null,
    corner: null,
  });
  expect(skiaScrollbarHover(initial, { x: 75, y: 20 })).toEqual({
    axis: "vertical",
    part: "thumb",
  });
  expect(skiaScrollbarHover(initial, { x: 75, y: 40 })).toBeNull();
  expect(skiaScrollbarHover(initial, { x: 8, y: 75 })).toEqual({
    axis: "horizontal",
    part: "start",
  });
  // Mobile mode uses thin buttonless scrollbars with full-track thumb travel.
  const mobileBar = skiaScrollbarGeometry(metrics, { right: 6, bottom: 0 }, true);
  expect(mobileBar.vertical?.start.height).toBe(0);
  expect(mobileBar.vertical?.end.height).toBe(0);
  expect(mobileBar.vertical?.thumb.top).toBe(0);
  expect(mobileBar.corner).toBeNull();
});

test("Skia paints scrollbars above overflowing content and honors hidden chrome", () => {
  let contentPresses = 0;
  const root = new Box()
    .w(80)
    .h(80)
    .scroll()
    .background(Color.rgb(255, 255, 255));
  root.child(
    new Box()
      .w(160)
      .h(160)
      .flexNone()
      .background(Color.rgb(255, 0, 0))
      .onClick(() => contentPresses++),
  );
  const surface = requireFixture(
    kit.MakeSurface(80, 80),
    "skia-scroll.test.ts:83: expected kit.MakeSurface(80, 80)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    environment: {
      metrics: {
        viewportWidth: 80,
        viewportHeight: 80,
        containingWidth: 80,
        containingHeight: 80,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const tree = renderer.tree(root.id);
  const pixel = (x: number, y: number) => {
    renderer.draw(tree);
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
          "skia-scroll.test.ts:111: expected image.readPixels(x, y, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, ",
        ),
      );
    } finally {
      image.delete();
    }
  };
  try {
    expect(pixel(40, 40)).toEqual([255, 0, 0, 255]);
    expect(pixel(75, 30)).not.toEqual([255, 0, 0, 255]);
    expect(pixel(30, 75)).not.toEqual([255, 0, 0, 255]);
    const thumbRest = pixel(75, 20);
    const buttonRest = pixel(75, 8);
    renderer.pointer(tree, { type: "move", x: 75, y: 20 });
    expect(tree.scrollbarHover).toMatchObject({ id: root.id, axis: "vertical", part: "thumb" });
    expect(pixel(75, 20)).not.toEqual(thumbRest);
    renderer.pointer(tree, { type: "move", x: 75, y: 8 });
    expect(tree.scrollbarHover).toMatchObject({ id: root.id, axis: "vertical", part: "start" });
    expect(pixel(75, 8)).not.toEqual(buttonRest);
    expect(pixel(75, 20)).toEqual(thumbRest);
    renderer.pointer(tree, { type: "move", x: 40, y: 40 });
    expect(tree.scrollbarHover).toBeNull();
    renderer.pointer(tree, { type: "down", x: 75, y: 55 });
    renderer.pointer(tree, { type: "up", x: 75, y: 55, buttons: 0 });
    expect(tree.scrollOffsets.get(root.id)?.top).toBe(40);
    expect(contentPresses).toBe(0);
    renderer.pointer(tree, { type: "down", x: 55, y: 75 });
    renderer.pointer(tree, { type: "up", x: 55, y: 75, buttons: 0 });
    expect(tree.scrollOffsets.get(root.id)?.left).toBe(40);
    root.scrollTo(0, 0);
    renderer.pointer(tree, { type: "down", x: 75, y: 20 });
    renderer.pointer(tree, { type: "move", x: 75, y: 30, buttons: 1 });
    renderer.pointer(tree, { type: "up", x: 75, y: 30, buttons: 0 });
    expect(tree.scrollOffsets.get(root.id)?.top).toBeGreaterThan(0);
    root.thinScrollbar();
    mounted.flush();
    expect(pixel(65, 30)).toEqual([255, 0, 0, 255]);
    expect(pixel(75, 30)).not.toEqual([255, 0, 0, 255]);
    root.hideScrollbar();
    mounted.flush();
    expect(pixel(75, 30)).toEqual([255, 0, 0, 255]);
    expect(pixel(30, 75)).toEqual([255, 0, 0, 255]);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("WindowBody scroll commands use authored content while its public viewport stays fixed", () => {
  const root = new Window({
    frame: { name: "Body scroll", noTitlebar: true, width: 100, height: 80 },
  });
  root
    .boxContent()
    .p(5)
    .border(Color.rgb(0, 0, 0), 2)
    .overflow("auto");
  const child = new Box().w(60).h(250).flexNone();
  root.child(child);
  const events: Array<{ top: number; height: number }> = [];
  root.onScrollEvent((event) => events.push(event));
  const surface = requireFixture(
    kit.MakeSurface(100, 80),
    "skia-scroll.test.ts:178: expected kit.MakeSurface(100, 80)",
  );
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
  const tree = renderer.tree(windowSystem(root).frameId());
  try {
    windowSystem(root).reveal(false);
    mounted.flush();
    const viewport = root.measureLayout();
    const initialChildTop = tree.rect(child.id).top;
    let handlerTop: number | undefined;
    root.onScrollEvent(() => {
      handlerTop = child.rect().top;
    });
    const metrics = tree.scrollMetrics(root.id);
    expect(metrics.height).toBe(viewport.height - 4);
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.height);
    root.scrollTo(0, 30);
    expect(handlerTop).toBe(initialChildTop - 30);
    expect(root.measureLayout()).toEqual(viewport);
    expect(tree.rect(child.id).top).toBe(initialChildTop - 30);
    expect(events.at(-1)).toMatchObject({ top: 30, height: metrics.scrollHeight });
    root.scrollToEnd();
    expect(tree.scrollOffsets.get(root.id)?.top).toBe(metrics.scrollHeight - metrics.height);
    expect(root.measureLayout()).toEqual(viewport);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("a reveal at the end stops at a whole pixel, as the browser's: a 7.8px client box over 32px at 24", () => {
  // A list revealing its last row in a window of fractional height (a user
  // resize) scrolled 0.2px further than the DOM renderer, 1px once drawn.
  const root = new ScrollView().w(20).h(7.8);
  const rows = [0, 1, 2, 3, 4, 5, 6, 7].map(() => new Box().w(20).h(4).flexNone());
  root.children(rows);
  const surface = requireFixture(kit.MakeSurface(20, 10), "expected kit.MakeSurface(20, 10)"),
    text = new SkiaText(kit, {}),
    renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    environment: {
      metrics: {
        viewportWidth: 20,
        viewportHeight: 10,
        containingWidth: 20,
        containingHeight: 10,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  try {
    const tree = renderer.tree(root.id);
    requireFixture(rows[7], "expected rows[7]").scrollIntoView();
    mounted.flush();
    expect(tree.scrollOffsets.get(root.id)?.top).toBe(24);
  } finally {
    mounted.dispose();
    surface.delete();
  }
});

test("scroll commands clamp offsets, translate hit geometry and reclamp after content shrink", () => {
  const root = new ScrollView().w(20).h(10);
  const rows = [0, 1, 2].map(() => new Box().w(20).h(10).flexNone());
  rows[0].background(Color.rgb(255, 0, 0));
  rows[1].background(Color.rgb(0, 255, 0));
  rows[2].background(Color.rgb(0, 0, 255));
  root.children(rows);
  let pressed = 0;
  rows[2].onClick(() => {
    pressed++;
  });
  const events: Array<{ top: number; height: number }> = [];
  root.onScrollEvent((event) => {
    events.push(event);
  });
  const surface = requireFixture(
      kit.MakeSurface(20, 10),
      "skia-scroll.test.ts:243: expected kit.MakeSurface(20, 10)",
    ),
    text = new SkiaText(kit, {}),
    renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    environment: {
      metrics: {
        viewportWidth: 20,
        viewportHeight: 10,
        containingWidth: 20,
        containingHeight: 10,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const tree = renderer.tree(root.id);
  const pixel = () => {
    renderer.draw(tree);
    const image = surface.makeImageSnapshot();
    try {
      return Array.from(
        requireFixture(
          image.readPixels(5, 5, {
            width: 1,
            height: 1,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "skia-scroll.test.ts:271: expected image.readPixels(5, 5, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, ",
        ),
      );
    } finally {
      image.delete();
    }
  };
  try {
    expect(pixel()).toEqual([255, 0, 0, 255]);
    root.scrollTo(999, 999);
    expect(tree.scrollOffsets.get(root.id)).toEqual({ left: 0, top: 20 });
    expect(tree.rect(rows[2].id)).toMatchObject({ top: 0, bottom: 10 });
    expect(events.at(-1)).toMatchObject({ top: 20, height: 30 });
    renderer.pointer(tree, { type: "down", x: 5, y: 5 });
    renderer.pointer(tree, { type: "up", x: 5, y: 5 });
    expect(pressed).toBe(1);
    expect(pixel()).toEqual([0, 0, 255, 255]);
    root.remove(rows[2]);
    rows[2].dispose();
    mounted.flush();
    expect(tree.scrollOffsets.get(root.id)?.top).toBe(10);
    expect(pixel()).toEqual([0, 255, 0, 255]);
    root.scrollTo(0, -10);
    expect(tree.scrollOffsets.get(root.id)?.top).toBe(0);
    root.scrollToEnd();
    expect(tree.scrollOffsets.get(root.id)?.top).toBe(10);
    let throwOnce = true;
    root.onScrollEvent(() => {
      if (throwOnce) {
        throwOnce = false;
        throw new Error("scroll handler failed");
      }
    });
    expect(() => root.scrollTo(0, 0)).toThrow("scroll handler failed");
    // Even an exceptional handler leaves the shown layout at the new offset.
    expect(tree.layout.get(rows[0].id).rect.top).toBe(0);
    root.scrollToEnd();
    root.onScrollEvent(() => {
      mounted.dispose();
    });
    root.scrollTo(0, 0);
    expect(tree.stopped).toBe(true);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
  expect(tree.scrollOffsets.size).toBe(0);
});

test("a scroll pane's content keeps its natural height and scrolls it (no shrink to fit)", () => {
  // Items with no height of their own: each is its 30px content.
  const items = () =>
    Array.from({ length: 5 }, () => new Box().child(new Box().w(20).h(30).flexNone()));
  // Help's article shape: a column in a block scrollY() pane.
  const blockColumn = new Box().flexCol().children(items());
  const blockPane = new Box().grow().minH(0).scrollY().child(blockColumn);
  // A column scroll pane holding the items directly.
  const columnPane = new Box().flexCol().grow().minH(0).scrollY().children(items());
  const root = new Box().flexRow().items("stretch").w(100).h(60).children([blockPane, columnPane]);
  const surface = requireFixture(
      kit.MakeSurface(100, 60),
      "skia-scroll.test.ts:334: expected kit.MakeSurface(100, 60)",
    ),
    text = new SkiaText(kit, {}),
    renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    environment: {
      metrics: {
        viewportWidth: 100,
        viewportHeight: 60,
        containingWidth: 100,
        containingHeight: 60,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const tree = renderer.tree(root.id);
  try {
    expect(tree.rect(blockColumn.id).height).toBe(150);
    for (const pane of [blockPane, columnPane]) {
      const metrics = tree.scrollMetrics(pane.id);
      expect(metrics.height).toBe(60);
      expect(metrics.scrollHeight).toBe(150);
    }
    for (const item of [...blockColumn.childNodes, ...columnPane.childNodes])
      expect(tree.rect(item.id).height).toBe(30);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("scroll-into-view implements all block alignments on the shared ScrollView fixture", () => {
  const { root, rows } = scrollViewFixture();
  const surface = requireFixture(
      kit.MakeSurface(20, 20),
      "skia-scroll.test.ts:375: expected kit.MakeSurface(20, 20)",
    ),
    text = new SkiaText(kit, {}),
    renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    environment: {
      metrics: {
        viewportWidth: 20,
        viewportHeight: 20,
        containingWidth: 20,
        containingHeight: 20,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const tree = renderer.tree(root.id);
  try {
    for (const { block, top } of scrollAlignmentCases) {
      root.scrollTo(0, 0);
      rows[2].scrollIntoView(block);
      expect(tree.scrollOffsets.get(root.id)?.top).toBe(top);
      expect(tree.rect(rows[2].id).top).toBe(20 - top);
    }
    root.scrollTo(0, 10);
    rows[2].scrollIntoView("nearest");
    expect(tree.scrollOffsets.get(root.id)?.top).toBe(10);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("scroll-into-view reveals a target through nested scroll containers", () => {
  const { root, inner, rows } = nestedScrollViewFixture();
  const surface = requireFixture(
      kit.MakeSurface(20, 20),
      "skia-scroll.test.ts:417: expected kit.MakeSurface(20, 20)",
    ),
    text = new SkiaText(kit, {}),
    renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    environment: {
      metrics: {
        viewportWidth: 20,
        viewportHeight: 20,
        containingWidth: 20,
        containingHeight: 20,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const tree = renderer.tree(root.id);
  try {
    tree.flush();
    const unscrolled = tree.scrollMetrics(inner.id);
    rows[3].scrollIntoView("nearest");
    expect(tree.scrollOffsets.get(inner.id)?.top).toBe(20);
    expect(tree.scrollOffsets.get(root.id)?.top).toBe(20);
    expect(tree.rect(rows[3].id)).toMatchObject({ top: 10, bottom: 20 });
    // Measured scroll-free: the extent stays, and the client box moves with
    // the outer scroll only (the inner one moves its content, not itself).
    const scrolled = tree.scrollMetrics(inner.id);
    expect(scrolled.scrollHeight).toBe(unscrolled.scrollHeight);
    expect(scrolled.height).toBe(unscrolled.height);
    expect(scrolled.top).toBe(unscrolled.top - 20);
    inner.scrollTo(0, 0);
    expect(renderer.wheel(tree, { x: 5, y: 5, deltaX: 0, deltaY: 10 })).toBe(true);
    expect(tree.scrollOffsets.get(inner.id)?.top).toBe(10);
    expect(tree.scrollOffsets.get(root.id)?.top).toBe(20);
    renderer.wheel(tree, { x: 5, y: 5, deltaX: 0, deltaY: 100 });
    expect(tree.scrollOffsets.get(inner.id)?.top).toBe(20);
    expect(tree.scrollOffsets.get(root.id)?.top).toBe(20);
    renderer.wheel(tree, { x: 5, y: 5, deltaX: 0, deltaY: 5 });
    expect(tree.scrollOffsets.get(root.id)?.top).toBe(25);
    root.scrollTo(0, 20);
    inner.scrollTo(0, 0);
    renderer.wheel(tree, { x: 5, y: 5, deltaX: 0, deltaY: 2, unit: "line", lineStep: 5 });
    expect(tree.scrollOffsets.get(inner.id)?.top).toBe(10);
    inner.scrollTo(0, 0);
    renderer.wheel(tree, { x: 5, y: 5, deltaX: 0, deltaY: 1, unit: "page" });
    // A page is the browser's: 87.5% of the 20px viewport.
    expect(tree.scrollOffsets.get(inner.id)?.top).toBe(17.5);
    inner.scrollTo(0, 20);
    expect(() => renderer.wheel(tree, { x: 5, y: 5, deltaX: 0, deltaY: 1, unit: "line" })).toThrow(
      "lineStep",
    );
    expect(renderer.wheel(tree, { x: 50, y: 50, deltaX: 0, deltaY: 1 })).toBe(false);
    expect(
      renderer.wheel(tree, {
        x: 5,
        y: 5,
        deltaX: 0,
        deltaY: 1,
        modifiers: { ctrl: true, shift: false, alt: false, meta: false },
      }),
    ).toBe(false);
    let prevent = true;
    root.onWheel(() => (prevent ? { type: "prevent-default" } : { type: "stop-propagation" }));
    root.flush();
    expect(renderer.wheel(tree, { x: 5, y: 5, deltaX: 0, deltaY: 5 })).toBe(true);
    expect(tree.scrollOffsets.get(root.id)?.top).toBe(20);
    prevent = false;
    renderer.wheel(tree, { x: 5, y: 5, deltaX: 0, deltaY: 5 });
    expect(tree.scrollOffsets.get(root.id)?.top).toBe(25);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("mixed overflow axes match native scroll-container geometry", () => {
  for (const entry of mixedOverflowCases) {
    const { root, child } = mixedOverflowFixture(entry);
    const surface = requireFixture(
        kit.MakeSurface(20, 20),
        "skia-scroll.test.ts:494: expected kit.MakeSurface(20, 20)",
      ),
      text = new SkiaText(kit, {}),
      renderer = new SkiaWidgetRenderer();
    const mounted = root.mount(renderer, {
      kit,
      surface,
      text,
      palette: themePalette("light"),
      scale: 1,
      environment: {
        metrics: {
          viewportWidth: 20,
          viewportHeight: 20,
          containingWidth: 20,
          containingHeight: 20,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
        },
        typography: { family: "ui", size: 14 },
      },
    });
    const tree = renderer.tree(root.id);
    try {
      root.scrollTo(999, 999);
      expect(tree.rect(child.id).left).toBe(0 - entry.left);
      expect(tree.rect(child.id).top).toBe(0 - entry.top);
      root.overflow("visible");
      mounted.flush();
      expect(tree.rect(child.id)).toMatchObject({ left: 0, top: 0 });
    } finally {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    }
  }
});

test("rounded scroll viewport agrees with native border and corner hit boundaries", () => {
  const { root, child } = roundedOverflowFixture();
  let presses = 0;
  child.onClick(() => {
    presses++;
  });
  const surface = requireFixture(
      kit.MakeSurface(20, 20),
      "skia-scroll.test.ts:538: expected kit.MakeSurface(20, 20)",
    ),
    text = new SkiaText(kit, {}),
    renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    environment: {
      metrics: {
        viewportWidth: 20,
        viewportHeight: 20,
        containingWidth: 20,
        containingHeight: 20,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const tree = renderer.tree(root.id);
  try {
    for (const point of roundedOverflowPoints) {
      const previous = presses;
      renderer.pointer(tree, { type: "down", x: point.x, y: point.y });
      renderer.pointer(tree, { type: "up", x: point.x, y: point.y });
      expect(presses - previous).toBe(point.child ? 1 : 0);
    }
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("what is laid over a padded pane adds nothing to its scroll range", () => {
  const over = new Box().absolute().left(0).top(0).right(0).bottom(0);
  const root = new Box().relative().w(80).h(80).padding(10).scroll().child(over);
  const surface = requireFixture(kit.MakeSurface(80, 80), "a surface");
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
  try {
    tree.flush();
    expect(tree.scrollMetrics(root.id)).toMatchObject({ scrollWidth: 80, scrollHeight: 80 });
    root.scrollTo(99, 99);
    expect(tree.scrollOffsets.get(root.id)?.top ?? 0).toBe(0);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("transformed overflow extends scroll ranges and scroll-into-view uses projected geometry", () => {
  for (const kind of transformedScrollCases) {
    const { root, child, expectedTop, expectedVisualTop } = transformedScrollFixture(kind);
    const surface = requireFixture(
      kit.MakeSurface(80, 80),
      "skia-scroll.test.ts:578: expected kit.MakeSurface(80, 80)",
    );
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
    try {
      tree.flush();
      expect(tree.scrollMetrics(root.id).scrollHeight).toBe(80);
      child.scrollIntoView("nearest");
      expect(tree.scrollOffsets.get(root.id)?.top ?? 0).toBe(expectedTop);
      expect(child.rect().top - root.rect().top).toBe(expectedVisualTop);
      root.scrollTo(0, 999);
      expect(tree.scrollOffsets.get(root.id)?.top).toBe(40);
      expect(tree.scrollMetrics(root.id).scrollHeight).toBe(80);
    } finally {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    }
  }
});

test("a pixel wheel scrolls by whole backing pixels and carries the rest", () => {
  const { root, inner } = nestedScrollViewFixture();
  const surface = requireFixture(
      kit.MakeSurface(40, 40),
      "skia-scroll.test.ts: expected kit.MakeSurface(40, 40)",
    ),
    text = new SkiaText(kit, {}),
    renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 2,
    environment: {
      metrics: {
        viewportWidth: 20,
        viewportHeight: 20,
        containingWidth: 20,
        containingHeight: 20,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const tree = renderer.tree(root.id);
  const top = () => tree.scrollOffsets.get(inner.id)?.top ?? 0;
  try {
    tree.flush();
    root.scrollTo(0, 20);
    // 1.6 points is 3.2 backing pixels: three move, a fifth is owed.
    expect(renderer.wheel(tree, { x: 5, y: 5, deltaX: 0, deltaY: 1.6 })).toBe(true);
    expect(top()).toBe(1.5);
    for (let i = 0; i < 4; i++) renderer.wheel(tree, { x: 5, y: 5, deltaX: 0, deltaY: 1.6 });
    // Five wheels of 3.2 are sixteen pixels: nothing is lost.
    expect(top()).toBe(8);
    // Less than a pixel is taken, and scrolls once enough has come.
    expect(renderer.wheel(tree, { x: 5, y: 5, deltaX: 0, deltaY: 0.2 })).toBe(true);
    expect(top()).toBe(8);
    renderer.wheel(tree, { x: 5, y: 5, deltaX: 0, deltaY: 0.2 });
    renderer.wheel(tree, { x: 5, y: 5, deltaX: 0, deltaY: 0.2 });
    expect(top()).toBe(8.5);
    // Turning round drops what was owed the other way.
    renderer.wheel(tree, { x: 5, y: 5, deltaX: 0, deltaY: 0.3 });
    renderer.wheel(tree, { x: 5, y: 5, deltaX: 0, deltaY: -0.5 });
    expect(top()).toBe(8);
    // Parts of a line (a trackpad through SDL) land on whole pixels too.
    inner.scrollTo(0, 0);
    renderer.wheel(tree, { x: 5, y: 5, deltaX: 0, deltaY: 0.33, unit: "line", lineStep: 16 });
    expect(top()).toBe(5);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
