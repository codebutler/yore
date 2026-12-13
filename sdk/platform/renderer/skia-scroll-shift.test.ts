import { required as requireFixture } from "../../std/testing/required.ts";
// A scroll of a cached window moves the raster's pixels instead of painting
// them again: the scroller's viewport is copied by the scroll distance and
// only the strip it exposes (plus the scrollbar) is repainted. The result
// must be exactly what a full paint draws, at every scale, including the
// scales where the distance is not a whole number of device pixels (which
// repaint in full instead).
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { Image as ImageWidget } from "../../gui/internal/widgets/image.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { SkiaText } from "./skia-text.ts";
import { FIRST_PAINT_HOLD_MS, SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
import type { PaintCull } from "./paint-extent.ts";
import { scrollCopiedFrames } from "./skia-picture-debug.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

function maximumPixelDelta(first: Uint8Array, second: Uint8Array): number {
  if (first.length !== second.length) return Infinity;
  let maximum = 0;
  for (let i = 0; i < first.length; i++)
    maximum = Math.max(maximum, Math.abs(first[i] - second[i]));
  return maximum;
}

function harness(scale: number, overlay: boolean) {
  const width = Math.ceil(420 * scale);
  const height = Math.ceil(320 * scale);
  const surface = requireFixture(kit.MakeSurface(width, height), "expected a surface");
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const rows = Array.from({ length: 60 }, (_, i) =>
    new Box()
      .flexRow()
      .h(22)
      .flexNone()
      .padX(4)
      .background(i % 2 ? Color.rgb(240, 240, 250) : Color.rgb(250, 245, 235))
      .children([
        new Box()
          .w(14)
          .h(14)
          .flexNone()
          .background(Color.rgb((i * 37) % 255, 90, 160)),
        new Text(`Row ${String(i)} of the scrolled list`),
      ]),
  );
  const scroller = new Box()
    .w(260)
    .h(180)
    .scrollY()
    .flexCol()
    .background(Color.rgb(255, 255, 255))
    .children(rows);
  const stage = new Box()
    .flexCol()
    .p(8)
    .children([new Text("Scroll shift"), scroller]);
  // A later sibling drawn over the scroller's view: a copy would move it
  // with the content, so the window paints in full instead.
  if (overlay)
    stage.child(
      new Box()
        .absolute()
        .left(40)
        .top(70)
        .w(60)
        .h(30)
        .background(Color.rgb(200, 30, 30)),
    );
  const root = new Window({ frame: { name: "Shift", width: 320, height: 260 } }).child(stage);
  root.move(11, 9);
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
        viewportWidth: 420,
        viewportHeight: 320,
        containingWidth: 420,
        containingHeight: 320,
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
    paint(canvas, scene, layout, sliders, progress, cull, ...rest);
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
      "expected pixels",
    );
  };
  return {
    root,
    scroller,
    renderer,
    tree,
    culls,
    pixels,
    dispose: () => {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("a scroll copies the raster and repaints the exposed strip, exactly as a full paint", async () => {
  for (const scale of [1, 1.5, 2]) {
    const h = harness(scale, false);
    try {
      h.root.reveal(false);
      h.pixels();
      await Bun.sleep(0); // the retained extent snapshot follows the full frame
      h.pixels();
      let partial = 0;
      let top = 0;
      // Down by whole and odd amounts, back up, and a step of one pixel
      // (fractional at 1.5: that frame repaints in full).
      for (const step of [10, 37, 23, -20, 1, -41, 66]) {
        top += step;
        h.culls.length = 0;
        h.scroller.scrollTo(0, top);
        const shifted = h.pixels();
        const painted = h.culls.filter((each) => each !== undefined);
        if (painted.length && painted.length === h.culls.length) {
          partial++;
          // Only the exposed strip and the scrollbar were painted, never
          // the view.
          const area = painted.reduce((sum, each) => sum + each.rect.width * each.rect.height, 0);
          expect(area).toBeLessThan((260 * 180) / 2);
        }
        h.tree.invalidate();
        const full = h.pixels();
        expect({ scale, step, maximum: maximumPixelDelta(shifted, full) }).toEqual({
          scale,
          step,
          maximum: 0,
        });
        // A full paint leaves no cached picture to copy: settle again.
        h.pixels();
        await Bun.sleep(0);
        h.pixels();
      }
      expect({ scale, partial: partial > 0 }).toEqual({ scale, partial: true });
    } finally {
      h.dispose();
    }
  }
});

test("a later sibling over the scrolled view refuses the copy and paints in full", async () => {
  const h = harness(1, true);
  try {
    h.root.reveal(false);
    // Until the raster and its extent snapshot are current: without the
    // sibling, this frame would copy.
    for (let i = 0; i < 3; i++) {
      h.pixels();
      await Bun.sleep(0);
    }
    h.culls.length = 0;
    const copied = scrollCopiedFrames();
    h.scroller.scrollTo(0, 30);
    const scrolled = h.pixels();
    // No copy was taken, and the frame painted the window whole.
    expect(scrollCopiedFrames()).toBe(copied);
    expect(h.culls.length > 0 && h.culls.every((cull) => cull === undefined)).toBe(true);
    h.tree.invalidate();
    expect(maximumPixelDelta(scrolled, h.pixels())).toBe(0);
  } finally {
    h.dispose();
  }
});

test("a windowed list's turnover in the scrolled frame repaints only the rows that came", async () => {
  const width = 420,
    height = 320;
  const surface = requireFixture(kit.MakeSurface(width, height), "expected a surface");
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const ROW = 22;
  const made = new Map<number, Box>();
  const row = (i: number) => {
    let box = made.get(i);
    if (!box) {
      box = new Box()
        .absolute()
        .left(0)
        .top(i * ROW)
        .w(240)
        .h(ROW)
        .background(i % 2 ? Color.rgb(240, 240, 250) : Color.rgb(250, 245, 235))
        .child(new Text(`Row ${String(i)}`));
      made.set(i, box);
    }
    return box;
  };
  // The rows near the view, as a windowed list keeps them.
  const near = (top: number) => {
    const first = Math.max(0, Math.floor(top / ROW) - 2);
    return Array.from({ length: 13 }, (_, k) => row(first + k));
  };
  const content = new Box()
    .relative()
    .w(240)
    .h(ROW * 200)
    .flexNone()
    .children(near(0));
  const scroller = new Box()
    .w(260)
    .h(180)
    .scrollY()
    .background(Color.rgb(255, 255, 255))
    .child(content);
  const root = new Window({ frame: { name: "Turnover", width: 320, height: 260 } }).child(
    new Box().flexCol().p(8).child(scroller),
  );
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
        viewportWidth: width,
        viewportHeight: height,
        containingWidth: width,
        containingHeight: height,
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
    paint(canvas, scene, layout, sliders, progress, cull, ...rest);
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
      "expected pixels",
    );
  };
  try {
    root.reveal(false);
    // Settled: text measured, the raster recorded and its snapshot taken.
    for (let i = 0; i < 4; i++) {
      pixels();
      await Bun.sleep(0);
    }
    let partial = 0;
    for (let top = 15; top <= 15 * 12; top += 15) {
      culls.length = 0;
      scroller.scrollTo(0, top);
      content.children(near(top));
      mounted.flush();
      const shifted = pixels();
      const painted = culls.filter((each) => each !== undefined);
      if (painted.length && painted.length === culls.length) {
        partial++;
        const area = painted.reduce((sum, each) => sum + each.rect.width * each.rect.height, 0);
        expect(area).toBeLessThan((260 * 180) / 2);
      }
      tree.invalidate();
      expect({ top, maximum: maximumPixelDelta(shifted, pixels()) }).toEqual({ top, maximum: 0 });
      pixels();
      await Bun.sleep(0);
      pixels();
    }
    expect(partial).toBe(12);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

/** Twelve rows with an image each, in the window's body or in a 100px
 *  scroller. Each image arrives in turn; for each, how many paints the next
 *  frame made, whether they were all culled to damage, and whether that
 *  frame matched a full paint. */
async function imageRows(
  scroller: boolean,
): Promise<{ painted: number; partial: boolean; exact: boolean }[]> {
  const width = 420,
    height = 420;
  const pixelSurface = requireFixture(kit.MakeSurface(4, 4), "expected a surface");
  const ink = new kit.Paint();
  ink.setColor(kit.Color(30, 120, 200, 1));
  pixelSurface.getCanvas().clear(kit.WHITE);
  pixelSurface.getCanvas().drawRect(kit.LTRBRect(1, 1, 3, 3), ink);
  const snapshotImage = pixelSurface.makeImageSnapshot();
  const png = requireFixture(snapshotImage.encodeToBytes(), "expected PNG bytes");
  snapshotImage.delete();
  ink.delete();
  pixelSurface.dispose();
  const surface = requireFixture(kit.MakeSurface(width, height), "expected a surface");
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const pending = new Map<string, () => void>();
  const rows = Array.from({ length: 12 }, (_, i) =>
    new Box()
      .flexRow()
      .h(24)
      .flexNone()
      .children([
        new ImageWidget(`${scroller ? "scroller" : "body"}-row-${String(i)}.png`).w(16).h(16),
        new Text(`Row ${String(i)}`),
      ]),
  );
  const list = scroller
    ? new Box().w(260).h(100).scrollY().child(new Box().flexCol().flexNone().children(rows))
    : new Box().flexCol().children(rows);
  const root = new Window({ frame: { name: "Images", width: 320, height: 360 } }).child(
    new Box().flexCol().p(8).children([list]),
  );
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
            resolve(png);
          }),
        ),
    },
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: width,
        viewportHeight: height,
        containingWidth: width,
        containingHeight: height,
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
    paint(canvas, scene, layout, sliders, progress, cull, ...rest);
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
      "expected pixels",
    );
  };
  try {
    root.reveal(false);
    // A new window's first frame waits for its images (the first-paint
    // hold); this one is shown without them, once the hold runs out.
    pixels();
    await Bun.sleep(FIRST_PAINT_HOLD_MS);
    for (let i = 0; i < 4; i++) {
      pixels();
      await Bun.sleep(0);
    }
    expect(tree.firstPaintHeld).toBe(false);
    expect(pending.size).toBe(12);
    const results: { painted: number; partial: boolean; exact: boolean }[] = [];
    for (const [path, resolve] of pending) {
      resolve();
      pending.delete(path);
      for (let i = 0; i < 8; i++) await Bun.sleep(0);
      culls.length = 0;
      const arrived = pixels();
      const painted = culls.length,
        partial = culls.length > 0 && culls.every((each) => each !== undefined);
      tree.invalidate();
      results.push({ painted, partial, exact: maximumPixelDelta(arrived, pixels()) === 0 });
      for (let i = 0; i < 3; i++) {
        pixels();
        await Bun.sleep(0);
      }
    }
    return results;
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
}

test("an image that arrives repaints its own box in a cached window", async () => {
  for (const result of await imageRows(false))
    expect(result).toEqual({ painted: 1, partial: true, exact: true });
});

test("an image that arrives in a row beyond a scroller's viewport paints nothing", async () => {
  // 100px shows rows 0-3 (24px each) and part of row 4; rows 5 on are
  // wholly beyond it.
  for (const [index, result] of (await imageRows(true)).entries())
    expect({ index, ...result }).toEqual(
      index <= 4
        ? { index, painted: 1, partial: true, exact: true }
        : { index, painted: 0, partial: false, exact: true },
    );
});

/** A 60-row list in a 260×180 scroller, placed by `build` (which may add
 *  neighbours), at `scale`: what a scroll copies must be what a full paint
 *  draws. */
function shiftWindow(build: (rows: Box[]) => { stage: Box; scroller: Box }, scale = 1) {
  const width = Math.ceil(420 * scale);
  const height = Math.ceil(320 * scale);
  const surface = requireFixture(kit.MakeSurface(width, height), "expected a surface");
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const rows = Array.from({ length: 60 }, (_, i) =>
    new Box()
      .flexRow()
      .h(22)
      .flexNone()
      .padX(4)
      .children([
        new Box()
          .w(14)
          .h(14)
          .flexNone()
          .background(Color.rgb((i * 37) % 255, 90, 160)),
        new Text(`Row ${String(i)}`),
      ]),
  );
  const { stage, scroller } = build(rows);
  const root = new Window({ frame: { name: "Shift", width: 320, height: 260 } }).child(stage);
  root.move(11, 9);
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
        viewportWidth: 420,
        viewportHeight: 320,
        containingWidth: 420,
        containingHeight: 320,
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
    paint(canvas, scene, layout, sliders, progress, cull, ...rest);
  };
  let repainted: Array<PaintCull | undefined> = [];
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
      "expected pixels",
    );
  };
  /** Draw until the raster and its extent snapshot are current. */
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      pixels();
      await Bun.sleep(0);
    }
  };
  /** Scroll to `top` (after `change`, in the same frame): whether the
   *  frame copied, and how far it is from a full paint. */
  const step = (top: number, change?: () => void) => {
    const copied = scrollCopiedFrames();
    change?.();
    scroller.scrollTo(0, top);
    mounted.flush();
    culls.length = 0;
    const shifted = pixels();
    repainted = [...culls];
    const copy = scrollCopiedFrames() > copied;
    tree.invalidate();
    return { copy, maximum: maximumPixelDelta(shifted, pixels()) };
  };
  return {
    root,
    tree,
    settle,
    step,
    /** Whether the last scrolled frame painted (window) point `x`, `y`:
     *  inside one of its repaint rects, or the frame painted whole. */
    repaintedAt: (x: number, y: number) =>
      repainted.some(
        (cull) =>
          cull === undefined ||
          (x >= cull.rect.left &&
            x < cull.rect.right &&
            y >= cull.rect.top &&
            y < cull.rect.bottom),
      ),
    dispose: () => {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("a sibling under a transparent scroller is not copied with its content", async () => {
  // The stage's fill is under everything; the red box, an earlier child, is
  // over that fill and under the list, so it must stay where it is.
  for (const top of [22, 7.5]) {
    const h = shiftWindow((rows) => {
      const scroller = new Box().w(260).h(180).scrollY().flexCol().children(rows);
      const under = new Box()
        .absolute()
        .left(60)
        .top(70)
        .w(60)
        .h(30)
        .background(Color.rgb(200, 30, 30));
      const stage = new Box()
        .relative()
        .flexCol()
        .p(8)
        .background(Color.rgb(255, 255, 255))
        .children([new Text("Under"), under, scroller]);
      return { stage, scroller };
    });
    try {
      h.root.reveal(false);
      await h.settle();
      // A half-pixel step never copies: the control.
      expect({ top, ...h.step(top) }).toEqual({ top, copy: false, maximum: 0 });
    } finally {
      h.dispose();
    }
  }
});

test("an overlay that leaves the view in the scrolled frame leaves no copy of itself", async () => {
  // A popover over the list, dismissed by the wheel that scrolls it: its
  // pixels were in the raster the copy moves.
  const leaves: Array<[string, (overlay: Box, stage: Box, kept: Array<Box | Text>) => void]> = [
    ["hidden", (overlay) => overlay.hidden(true)],
    // Below the list: moved onto it, it would be a later sibling over the
    // view, which refuses the copy.
    ["moved", (overlay) => overlay.left(20).top(210)],
    ["removed", (_overlay, stage, kept) => stage.replaceChildren(kept)],
  ];
  for (const [how, leave] of leaves)
    for (const top of [22, 7.5]) {
      let overlay = new Box();
      let stage = new Box();
      let kept: Array<Box | Text> = [];
      const title = new Text("Over");
      const h = shiftWindow((rows) => {
        rows.forEach((row, i) =>
          row.background(i % 2 ? Color.rgb(240, 240, 250) : Color.rgb(250, 245, 235)),
        );
        const scroller = new Box().w(260).h(180).scrollY().flexCol().children(rows);
        overlay = new Box()
          .absolute()
          .left(60)
          .top(70)
          .w(60)
          .h(30)
          .background(Color.rgb(200, 30, 30));
        stage = new Box()
          .relative()
          .flexCol()
          .p(8)
          .background(Color.rgb(255, 255, 255))
          .children([title, scroller, overlay]);
        kept = [title, scroller];
        return { stage, scroller };
      });
      try {
        h.root.reveal(false);
        await h.settle();
        // The overlay gone, the view copies again; a half-pixel step
        // repaints in full (the control).
        expect({
          how,
          top,
          ...h.step(top, () => {
            leave(overlay, stage, kept);
          }),
        }).toEqual({
          how,
          top,
          copy: top === 22,
          maximum: 0,
        });
      } finally {
        h.dispose();
      }
    }
});

test("a repaint whose rect cuts a scroll bar's arrow or a rounded box draws them as a full paint does", async () => {
  // A software raster clips a path's edges to the clip whenever the path is
  // not inside it, so a stroke or a rounded corner that a damage rect cuts
  // used to rasterize differently from a full paint, inside the rect too
  // (measured: up to 8 levels at the down arrow, 45 at the corner). A GPU
  // raster does not (Metal and WebGL: 0). The hidden box's rect ends at
  // each row across the arrow; the rounded box's neighbour touches it.
  const cuts: Array<[string, (stage: Box) => Box]> = [
    ...[191, 192, 193, 194].map((bottom): [string, (stage: Box) => Box] => [
      `arrow ${String(bottom)}`,
      () =>
        new Box()
          .absolute()
          .left(200)
          .top(150)
          .w(100)
          .h(bottom - 150)
          .background(Color.rgb(200, 30, 30)),
    ]),
    ...[-1, 1].map((gap): [string, (stage: Box) => Box] => [
      `rounded ${String(gap)}`,
      (stage) => {
        stage.child(
          new Box()
            .absolute()
            .left(40)
            .top(205)
            .w(80)
            .h(40)
            .rounded(12)
            .background(Color.rgb(30, 90, 200)),
        );
        return new Box()
          .absolute()
          .left(120 + gap)
          .top(190)
          .w(60)
          .h(60)
          .background(Color.rgb(200, 30, 30));
      },
    ]),
  ];
  const results: unknown[] = [];
  const expected: unknown[] = [];
  for (const scale of [1, 1.5, 2])
    for (const [cut, place] of cuts)
      for (const top of [0, 22]) {
        let hidden = new Box();
        const h = shiftWindow((rows) => {
          const scroller = new Box().w(260).h(180).scrollY().flexCol().children(rows);
          const stage = new Box()
            .relative()
            .flexCol()
            .p(8)
            .background(Color.rgb(255, 255, 255))
            .children([new Text("Cut"), scroller]);
          hidden = place(stage);
          stage.child(hidden);
          return { stage, scroller };
        }, scale);
        try {
          h.root.reveal(false);
          await h.settle();
          results.push({
            scale,
            cut,
            top,
            ...h.step(top, () => {
              hidden.hidden(true);
            }),
          });
          // 22 px is whole device pixels at every scale here: it copies.
          expected.push({ scale, cut, top, copy: top === 22, maximum: 0 });
        } finally {
          h.dispose();
        }
      }
  expect(results).toEqual(expected);
});

test("an inset outline beside a scroll bar is repainted where it is drawn", async () => {
  // A list's dashed inset outline stops at its bar, not its border box:
  // its right side lies inside the copied view.
  for (const top of [7, 11, 7.5]) {
    const h = shiftWindow((rows) => {
      const scroller = new Box()
        .w(260)
        .h(180)
        .scrollY()
        .flexCol()
        .background(Color.rgb(255, 255, 255))
        .outline(Color.rgb(0, 0, 255), 1, -2, "dashed")
        .children(rows);
      const stage = new Box()
        .flexCol()
        .p(8)
        .children([new Text("Ring"), scroller]);
      return { stage, scroller };
    });
    try {
      h.root.reveal(false);
      await h.settle();
      expect({ top, ...h.step(top) }).toEqual({ top, copy: top !== 7.5, maximum: 0 });
    } finally {
      h.dispose();
    }
  }
});

test("an outer outline of an ancestor that does not clip is repainted over the view", async () => {
  // The list is wider than its box, which does not clip it: the box's
  // dashed outer outline crosses the list's view, and a copy would move
  // its dashes.
  for (const top of [22, 7.5]) {
    const h = shiftWindow((rows) => {
      const scroller = new Box()
        .w(260)
        .h(180)
        .flexNone()
        .scrollY()
        .flexCol()
        .background(Color.rgb(255, 255, 255))
        .children(rows);
      const narrow = new Box()
        .w(120)
        .h(180)
        .outline(Color.rgb(0, 0, 255), 2, 1, "dashed")
        .children([scroller]);
      const stage = new Box()
        .flexCol()
        .p(8)
        .background(Color.rgb(255, 255, 255))
        .children([new Text("Ring"), narrow]);
      return { stage, scroller };
    });
    try {
      h.root.reveal(false);
      await h.settle();
      expect({ top, ...h.step(top) }).toEqual({ top, copy: top === 22, maximum: 0 });
    } finally {
      h.dispose();
    }
  }
});

test("a neighbour that only abuts the scrolled view is not repainted with each scroll", async () => {
  // An earlier sibling under the list, beside its view. Its own paint
  // stops at its box, so its extent is the box: no band of it is repainted
  // beside the copy. What the painter may draw past its edge (a rounded
  // corner's antialiasing, text, a box off whole units) keeps the edge pad,
  // and that band is repainted every frame. Each copied frame must equal a
  // full paint; a half-pixel step (7.5, off whole device pixels below
  // scale 2) does not copy, the control. Scale
  // 1.5 puts the box's edge inside a device pixel (the window sits at an
  // odd offset): that pixel is the copy's, which repaints it whole.
  const rails: Array<[string, () => Box | Text, boolean]> = [
    [
      "square",
      () =>
        new Box()
          .w(40)
          .h(180)
          .flexNone()
          .background(Color.rgb(90, 90, 90)),
      true,
    ],
    [
      "rounded",
      () =>
        new Box()
          .w(40)
          .h(180)
          .flexNone()
          .rounded(4)
          .background(Color.rgb(90, 90, 90)),
      false,
    ],
    [
      "fractional",
      () =>
        new Box()
          .w(40.5)
          .h(180)
          .flexNone()
          .background(Color.rgb(90, 90, 90)),
      false,
    ],
    [
      "text",
      () =>
        new Text("Rail")
          .w(40)
          .h(180)
          .flexNone()
          .background(Color.rgb(90, 90, 90)),
      false,
    ],
  ];
  for (const [rail, make, exact] of rails)
    for (const scale of rail === "square" ? [1, 1.5, 2] : [1])
      for (const top of [22, 7.5]) {
        let scroller = new Box();
        const h = shiftWindow((rows) => {
          scroller = new Box().w(260).h(180).flexNone().scrollY().flexCol().children(rows);
          const stage = new Box()
            .flexRow()
            .p(8)
            .background(Color.rgb(255, 255, 255))
            .children([make(), scroller]);
          return { stage, scroller };
        }, scale);
        try {
          h.root.reveal(false);
          await h.settle();
          const view = h.tree.layout.get(scroller.id).rect;
          const result = h.step(top);
          // A step of whole device pixels copies; any other never does.
          const copy = Number.isInteger(top * scale);
          expect({ rail, scale, top, ...result }).toEqual({
            rail,
            scale,
            top,
            copy,
            maximum: 0,
          });
          // The view's edge beside the rail, well above the strip the scroll
          // exposes at its bottom.
          if (copy)
            expect({
              rail,
              scale,
              band: h.repaintedAt(view.left + 1, view.top + view.height / 2),
            }).toEqual({ rail, scale, band: !exact });
        } finally {
          h.dispose();
        }
      }
});

test("fractional wheel scrolling snaps to backing pixels, copies the raster, and preserves total travel", async () => {
  for (const scale of [1, 1.5, 2]) {
    const h = harness(scale, false);
    try {
      h.root.reveal(false);
      for (let i = 0; i < 3; i++) {
        h.pixels();
        await Bun.sleep(0);
      }
      const view = h.tree.layout.get(h.scroller.id).rect;
      const x = h.tree.left + view.left + 20;
      const y = h.tree.top + view.top + 20;
      // Trackpad-like line deltas (multiples of 0.1 lines * 16 px = 1.6 px):
      // fractional backing pixels at scale 1, 1.5, and 2.
      const lines = [0.9, 1.8, 2.4, 3.3, 4.8, 1.8];
      let expectedTotal = 0;
      for (const line of lines) {
        expectedTotal += line * 16;
        const copiedBefore = scrollCopiedFrames();
        expect(
          h.renderer.wheel(h.tree, {
            x,
            y,
            deltaX: 0,
            deltaY: line,
            unit: "line",
            lineStep: 16,
          }),
        ).toBe(true);
        const shifted = h.pixels();
        expect({ scale, line, copied: scrollCopiedFrames() - copiedBefore }).toEqual({
          scale,
          line,
          copied: 1,
        });
        h.tree.invalidate();
        const full = h.pixels();
        expect({ scale, line, maximum: maximumPixelDelta(shifted, full) }).toEqual({
          scale,
          line,
          maximum: 0,
        });
        for (let i = 0; i < 2; i++) {
          h.pixels();
          await Bun.sleep(0);
        }
      }
      // Total travel matches the unsnapped sum within half a backing pixel.
      const offsetAfterDown = h.tree.scrollOffsets.get(h.scroller.id)?.top ?? 0;
      expect(Math.abs(offsetAfterDown - expectedTotal)).toBeLessThanOrEqual(0.5 / scale + 1e-6);

      // Tiny sub-pixel deltas accumulate across events until they cross half a backing pixel.
      const beforeTiny = h.tree.scrollOffsets.get(h.scroller.id)?.top ?? 0;
      const tiny = 0.2 / scale;
      for (let i = 0; i < 10; i++)
        h.renderer.wheel(h.tree, { x, y, deltaX: 0, deltaY: tiny, unit: "pixel" });
      const afterTiny = h.tree.scrollOffsets.get(h.scroller.id)?.top ?? 0;
      expect(Math.abs(afterTiny - (beforeTiny + 10 * tiny))).toBeLessThanOrEqual(
        0.5 / scale + 1e-6,
      );

      // Reversing direction does not carry the old direction's remainder.
      const beforeUp = h.tree.scrollOffsets.get(h.scroller.id)?.top ?? 0;
      expect(h.renderer.wheel(h.tree, { x, y, deltaX: 0, deltaY: -10, unit: "pixel" })).toBe(true);
      const afterUp = h.tree.scrollOffsets.get(h.scroller.id)?.top ?? 0;
      expect(Math.abs(beforeUp - afterUp - 10)).toBeLessThan(1e-6);
    } finally {
      h.dispose();
    }
  }
});

test("a picture recorded on a busy turn is indexed before a setImmediate next turn", async () => {
  const h = harness(2, false);
  try {
    h.root.reveal(false);
    // Warm fonts/layout, then invalidate to trigger a fresh full record.
    h.pixels();
    await Bun.sleep(0);
    h.tree.invalidate();
    h.pixels();
    // Simulate a busy native run loop starting its next turn via setImmediate
    // (before any setTimeout timer floor elapses).
    await new Promise<void>((done) => setImmediate(done));
    const copiedBefore = scrollCopiedFrames();
    h.scroller.scrollTo(0, 20);
    const shifted = h.pixels();
    expect(scrollCopiedFrames()).toBe(copiedBefore + 1);
    h.tree.invalidate();
    expect(maximumPixelDelta(shifted, h.pixels())).toBe(0);
  } finally {
    h.dispose();
  }
});
