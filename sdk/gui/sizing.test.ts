import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { resolveSizing, Sizing, type SizingContext } from "./sizing.ts";
import { Box } from "./internal/widgets/box.ts";
import { Text } from "./internal/widgets/text.ts";
import { RecordingRenderer } from "./widget-kernel.ts";
import { RetainedScene } from "../platform/renderer/retained-scene.ts";
import { SceneLayout, type SceneLayoutEnvironment } from "../platform/renderer/scene-layout.ts";

const row: SizingContext = { container: "row", align: "center" };
const column: SizingContext = { container: "column", align: "stretch" };

test("Fill along a row shares the free space; across it stretches", () => {
  expect(resolveSizing({ width: Sizing.fill() }, row)).toMatchObject({
    grow: 1,
    shrink: 1,
    basis: { unit: "px", value: 0 },
    width: { unit: "auto" },
    minWidth: { unit: "px", value: 0 },
  });
  expect(resolveSizing({ height: Sizing.fill() }, row)).toMatchObject({
    alignSelf: "stretch",
    height: { unit: "auto" },
  });
  expect(resolveSizing({ width: Sizing.fill({ share: 2 }) }, row).grow).toBe(2);
});

test("Hug keeps content size and is never stretched across a stretching column", () => {
  expect(resolveSizing({ height: Sizing.hug() }, column)).toMatchObject({
    grow: 0,
    shrink: 0,
    basis: { unit: "auto" },
    height: { unit: "auto" },
  });
  expect(resolveSizing({ width: Sizing.hug() }, column)).toMatchObject({
    alignSelf: "start",
    width: { unit: "auto" },
  });
  // A centring container already leaves the child its own size.
  expect(resolveSizing({ height: Sizing.hug() }, row).alignSelf).toBe("auto");
});

test("Fixed is its size on either axis, with min and max", () => {
  expect(resolveSizing({ width: Sizing.fixed(80, { min: 40, max: 200 }) }, row)).toMatchObject({
    grow: 0,
    width: { unit: "px", value: 80 },
    minWidth: { unit: "px", value: 40 },
    maxWidth: { unit: "px", value: 200 },
  });
  expect(resolveSizing({ height: Sizing.fixed(30) }, row)).toMatchObject({
    alignSelf: "auto",
    height: { unit: "px", value: 30 },
    maxHeight: { unit: "none" },
  });
});

test("positioned and block contexts", () => {
  expect(resolveSizing({ width: Sizing.fill() }, { container: "absolute" }).width).toEqual({
    unit: "auto",
  });
  expect(resolveSizing({ width: Sizing.hug() }, { container: "absolute" }).width).toEqual({
    unit: "content",
  });
  expect(resolveSizing({ width: Sizing.fill() }, { container: "block" }).width).toEqual({
    unit: "fill",
  });
  expect(resolveSizing({ width: Sizing.hug() }, { container: "block" }).width).toEqual({
    unit: "content",
  });
});

test("a Fill axis outside a flow has a zero minimum", () => {
  // `block` is what a grid or plain box resolves as; Fill must not hold the
  // item at its content's minimum, or a grid track cannot shrink below it.
  for (const container of ["block", "absolute"] as const) {
    const ctx = { container };
    expect(resolveSizing({ width: Sizing.fill() }, ctx).minWidth).toEqual({ unit: "px", value: 0 });
    expect(resolveSizing({ height: Sizing.fill() }, ctx).minHeight).toEqual({
      unit: "px",
      value: 0,
    });
    expect(resolveSizing({ width: Sizing.fill({ min: 40 }) }, ctx).minWidth).toEqual({
      unit: "px",
      value: 40,
    });
    expect(resolveSizing({ width: Sizing.hug() }, ctx).minWidth).toEqual({ unit: "auto" });
  }
});

test("a Fill child of a container that Hugs that axis Hugs", () => {
  const out = resolveSizing(
    { width: Sizing.fill() },
    { container: "row", containerSizing: { width: Sizing.hug() } },
  );
  expect(out.grow).toBe(0);
  expect(out.width).toEqual({ unit: "auto" });
});

test("the kernel re-resolves when the child moves or the container turns", () => {
  const child = new Box().widthSizing("fill");
  const container = new Box().flexRow();
  container.child(child);
  const renderer = new RecordingRenderer();
  widgetKernel(container).mount(renderer, "root");
  expect(widgetKernel(child).state.layout.grow).toBe(1);
  container.flexCol();
  // Width is now across a column: stretched, not grown.
  expect(widgetKernel(child).state.layout.alignSelf).toBe("stretch");
  const other = new Box().absolute();
  other.child(child);
  container.child(child);
  expect(widgetKernel(child).state.layout.alignSelf).toBe("stretch");
  child.absolute();
  expect(widgetKernel(child).state.layout.width).toEqual({ unit: "auto" });
});

// ── Real geometry (the Yoga layout the Skia renderer uses) ─────────────────

const environment: SceneLayoutEnvironment = {
  metrics: {
    viewportWidth: 800,
    viewportHeight: 600,
    containingWidth: 800,
    containingHeight: 600,
    fontSize: 20,
    characterWidth: 10,
    safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
  },
  typography: { family: "ui", size: 20 },
  // 10px per character, one 20px line.
  measureText: (text, _style, width) => ({
    width: Math.min(width ?? Infinity, text.length * 10),
    height: 20,
  }),
};

function laidOut(root: Box, widgets: readonly Box[] | readonly Text[]) {
  const scene = new RetainedScene(widgetKernel(root).snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    return widgets.map((w) => {
      const r = layout.get(w.id).rect;
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    });
  } finally {
    layout.dispose();
  }
}

test("layout: Fill siblings share a row's free space; Hug takes its text; Fixed its size", () => {
  const fixed = new Box().widthSizing(Sizing.fixed(100)).heightSizing(Sizing.fixed(20));
  const hug = new Text("abcd").widthSizing("hug").heightSizing("hug");
  const a = new Box().widthSizing("fill").heightSizing("fill");
  const b = new Box().widthSizing(Sizing.fill({ share: 2 })).heightSizing(Sizing.fixed(10));
  const root = new Box().flexRow().items("start").gap(10).w(500).h(60);
  root.children([fixed, hug, a, b]);
  const [f, h, fa, fb] = laidOut(root, [fixed, hug, a, b]);
  expect(f).toMatchObject({ w: 100, h: 20 });
  expect(h).toMatchObject({ w: 40, h: 20 });
  // 500 - 100 - 40 - 3 gaps of 10 = 330, split 1:2.
  expect(fa).toMatchObject({ w: 110, h: 60 });
  expect(fb).toMatchObject({ w: 220, h: 10 });
});

test("layout: min and max clamp Fill", () => {
  const a = new Box().widthSizing(Sizing.fill({ max: 50 })).heightSizing(Sizing.fixed(10));
  const b = new Box().widthSizing(Sizing.fill({ min: 300 })).heightSizing(Sizing.fixed(10));
  const root = new Box().flexRow().w(400).h(20);
  root.children([a, b]);
  const [ra, rb] = laidOut(root, [a, b]);
  expect(ra.w).toBe(50);
  expect(rb.w).toBe(350);
});

test("layout: a Hug container sizes to its children; nested Fill fills a Fill column", () => {
  const button1 = new Text("one").widthSizing("hug").heightSizing("hug");
  const button2 = new Text("three").widthSizing("hug").heightSizing("hug");
  const buttons = new Box().flexRow().gap(4).p(2).widthSizing("hug").heightSizing("hug");
  buttons.children([button1, button2]);
  const field = new Box().widthSizing("fill").heightSizing(Sizing.fixed(24));
  const list = new Box().widthSizing("fill").heightSizing("fill");
  const column = new Box().flexCol().items("start").gap(6).widthSizing("fill").heightSizing("fill");
  column.children([field, buttons, list]);
  const root = new Box().flexRow().w(300).h(200);
  root.child(column);
  const [c, f, bs, l] = laidOut(root, [column, field, buttons, list]);
  expect(c).toMatchObject({ w: 300, h: 200 });
  expect(f).toMatchObject({ w: 300, h: 24 });
  // 30 + 4 + 50 wide, 20 tall, plus padding 2 all round.
  expect(bs).toMatchObject({ w: 88, h: 24 });
  expect(l).toMatchObject({ w: 300, h: 200 - 24 - 24 - 12 });
});

test("layout: a Fill child of a Hug row Hugs instead of collapsing", () => {
  const text = new Text("hello").widthSizing("fill").heightSizing("hug");
  const hugRow = new Box().flexRow().widthSizing("hug").heightSizing("hug");
  hugRow.child(text);
  const root = new Box().flexRow().items("start").w(300).h(100);
  root.child(hugRow);
  const [r, t] = laidOut(root, [hugRow, text]);
  expect(t.w).toBe(50);
  expect(r.w).toBe(50);
});

test("layout: a Hug child of a stretching grid keeps its content height, as in a column", () => {
  // Wrench's designer and run window disagreed here: the run window's Hug
  // Button is the grid item and was stretched to its `fr` row, while the
  // designer's wrapper kept the Button at its content height.
  const hug = new Text("one").widthSizing("fill").heightSizing("hug");
  const fill = new Text("two").widthSizing("fill").heightSizing("fill");
  const leftover = new Text("three").widthSizing("fill").heightSizing("fill");
  const grid = new Box().flow("grid").gridColumns(1).gridRowSizes("1 1").items("stretch").w(100);
  grid.h(200);
  grid.children([hug, fill, leftover]);
  const root = new Box().flexRow().items("start").w(300).h(300);
  root.child(grid);
  const [h, f, l] = laidOut(root, [hug, fill, leftover]);
  // Two `fr` rows share what the leftover (content-sized) row leaves.
  expect(l).toMatchObject({ y: 180, h: 20 });
  expect(f).toMatchObject({ y: 90, h: 90 });
  // The Hug item sits at its row's start at its own height.
  expect(h).toMatchObject({ y: 0, h: 20 });
});

test("resolveSizing: Hug across a stretching grid's rows starts instead of stretching", () => {
  expect(
    resolveSizing({ height: Sizing.hug() }, { container: "grid", align: "stretch" }),
  ).toMatchObject({
    alignSelf: "start",
    height: { unit: "auto" },
  });
  expect(
    resolveSizing({ height: Sizing.hug() }, { container: "grid", align: "center" }).alignSelf,
  ).toBe("auto");
  expect(resolveSizing({ height: Sizing.fill() }, { container: "grid" }).minHeight).toEqual({
    unit: "px",
    value: 0,
  });
});
