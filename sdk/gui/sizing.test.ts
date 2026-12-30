import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { resolveSizing, Sizing, type SizingContext } from "./sizing.ts";
import { Color } from "../std/color.ts";
import { Box } from "./internal/widgets/box.ts";
import { Text } from "./internal/widgets/text.ts";
import { Image } from "./internal/widgets/image.ts";
import { WebView } from "./internal/widgets/web-view.ts";
import { MarkdownView } from "./internal/widgets/markdown-view.ts";
import { RecordingRenderer } from "./widget-kernel.ts";
import { required as requiredFixtureValue } from "../std/testing/required.ts";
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
    minWidth: { unit: "min-content" },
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

test("a Fill axis outside a flow has a content minimum", () => {
  // Content remains legible even when the container is narrower than it.
  for (const container of ["block", "absolute"] as const) {
    const ctx = { container };
    expect(resolveSizing({ width: Sizing.fill() }, ctx).minWidth).toEqual({ unit: "min-content" });
    expect(resolveSizing({ height: Sizing.fill() }, ctx).minHeight).toEqual({
      unit: "min-content",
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

test("a Fill child still Fills across the flow of a container that Hugs", () => {
  const out = resolveSizing(
    { height: Sizing.fill() },
    { container: "row", align: "center", containerSizing: { height: Sizing.hug() } },
  );
  expect(out.alignSelf).toBe("stretch");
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
  intrinsicText: (text, style) => ({
    minWidth:
      (style.nowrap ? text.length : Math.max(0, ...text.split(/\s+/).map((word) => word.length))) *
      10,
    maxWidth: text.length * 10,
  }),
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

test("layout: a Fill bar beside text in a Hug row is as tall as the row", () => {
  const bar = new Box().widthSizing(Sizing.fixed(3)).heightSizing("fill");
  const said = new Box().widthSizing(Sizing.fixed(100)).heightSizing(Sizing.fixed(40));
  const hugRow = new Box().flexRow().heightSizing("hug").children([bar, said]);
  const root = new Box().flexCol().w(300).h(200).child(hugRow);
  const [r, b] = laidOut(root, [hugRow, bar]);
  expect(r.h).toBe(40);
  expect(b).toMatchObject({ w: 3, h: 40 });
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
    unit: "min-content",
  });
});

test("layout: Fill controls retain text, padding and borders in tight rows, columns and grids", () => {
  for (const mode of ["row", "column", "grid"] as const) {
    const label = new Text("LongCaption").nowrap();
    const control = new Box()
      .flexRow()
      .p(4)
      .border(Color.foreground)
      .widthSizing("fill")
      .heightSizing("fill");
    control.child(label);
    const root = new Box().flow(mode).w(20).h(10).child(control);
    const [rect] = laidOut(root, [control]);
    const measured = requiredFixtureValue(rect, "fill control rect");
    expect(measured.w).toBe(120);
    expect(measured.h).toBe(30);
  }
});

test("layout: explicit Fill minima permit a scrolling viewport to shrink", () => {
  const content = new Text("LongCaption").nowrap();
  const viewport = new Box()
    .flexCol()
    .widthSizing(Sizing.fill({ min: 0 }))
    .heightSizing(Sizing.fill({ min: 0 }))
    .overflow("auto")
    .child(content);
  const root = new Box().flexRow().w(20).h(10).child(viewport);
  expect(laidOut(root, [viewport])[0]).toMatchObject({ w: 20, h: 10 });
});

test("layout: a Fill viewport that scrolls itself has no content floor", () => {
  // A long list (Tasks with thousands of rows) Fills a column above a status
  // bar: it scrolls, so it must shrink to the room left, not push the bar out.
  const rows = Array.from({ length: 50 }, (_, i) => new Text(`Row ${String(i)}`).h(20));
  const list = new Box().flexCol().scrollY().heightSizing("fill").widthSizing("fill");
  for (const row of rows) list.child(row);
  const footer = new Box().h(26).child(new Text("5000 tasks left"));
  const root = new Box().flexCol().w(100).h(200).child(list).child(footer);
  const [listRect, footerRect] = laidOut(root, [list, footer]);
  expect(listRect).toMatchObject({ h: 174 });
  expect(footerRect).toMatchObject({ y: 174, h: 26 });
});

test("Fill text cut with an ellipsis has no content floor across, whichever is set first", () => {
  // DOM's min-content of a no-wrap line is the whole line: a floor there
  // pushed a long task title's due date out of its row.
  const minWidth = (t: Text) =>
    (t as unknown as { state: { layout: { minWidth?: unknown } } }).state.layout.minWidth;
  const before = new Text("A long title").nowrap().ellipsis().widthSizing("fill");
  const after = new Text("A long title").nowrap().widthSizing("fill");
  new Box().flexRow().child(before).child(after);
  expect(minWidth(before)).toEqual({ unit: "px", value: 0 });
  expect(minWidth(after)).toEqual({ unit: "min-content" });
  after.ellipsis();
  expect(minWidth(after)).toEqual({ unit: "px", value: 0 });
  after.ellipsis(false);
  expect(minWidth(after)).toEqual({ unit: "min-content" });
});

test("layout: a row holding a Fill ellipsis text keeps the controls after it in view", () => {
  // Mail's status bar: a long address cut with an ellipsis, then a copy
  // button. The address's whole line must not become the bar's minimum.
  const address = new Text("x".repeat(50)).nowrap().ellipsis().widthSizing("fill");
  const copy = new Box().widthSizing(Sizing.fixed(28)).heightSizing(Sizing.fixed(20));
  const bar = new Box().flexRow().widthSizing("fill").child(address).child(copy);
  const root = new Box().flexCol().w(200).h(100).child(bar);
  const [barRect, copyRect] = laidOut(root, [bar, copy]);
  expect(barRect).toMatchObject({ w: 200 });
  expect(copyRect).toMatchObject({ x: 172, w: 28 });
  // In a row that Hugs, the text Hugs too and keeps its whole line.
  const hugged = new Text("x".repeat(10)).nowrap().ellipsis().widthSizing("fill");
  const hugRow = new Box().flexRow().widthSizing("hug").child(hugged);
  const column = new Box().flexCol().items("start").w(400).h(100).child(hugRow);
  expect(laidOut(column, [hugRow])[0]).toMatchObject({ w: 100 });
});

test("layout: a Fill ellipsis text keeps its line in a row its content sizes", () => {
  // Only a row sized from outside (a declared Fill or Fixed) takes nothing
  // from the text; a row sized by older layout calls, or a Fill row whose
  // column Hugs, follows its content as it did before Sizing existed.
  const text = () => new Text("x".repeat(10)).nowrap().ellipsis().widthSizing("fill");
  const legacy = new Box().flexRow().child(text());
  const start = new Box().flexCol().items("start").w(400).h(100).child(legacy);
  expect(laidOut(start, [legacy])[0]).toMatchObject({ w: 100 });
  const fillRow = new Box().flexRow().widthSizing("fill").child(text());
  const hugColumn = new Box().flexCol().widthSizing("hug").child(fillRow);
  const outer = new Box().flexCol().items("start").w(400).h(100).child(hugColumn);
  expect(laidOut(outer, [hugColumn, fillRow])).toMatchObject([{ w: 100 }, { w: 100 }]);
  // A row stretched by its column without sizing keeps the copy button too.
  const copy = new Box().widthSizing(Sizing.fixed(28)).heightSizing(Sizing.fixed(20));
  const long = new Text("x".repeat(50)).nowrap().ellipsis().widthSizing("fill");
  const stretched = new Box().flexRow().child(long).child(copy);
  const bar = new Box().flexCol().w(200).h(100).child(stretched);
  expect(laidOut(bar, [stretched, copy])).toMatchObject([{ w: 200 }, { x: 172, w: 28 }]);
  // The column's sizing changes after the fact: the text follows it.
  hugColumn.widthSizing("fill");
  expect(laidOut(outer, [hugColumn, fillRow])).toMatchObject([{ w: 400 }, { w: 400 }]);
});

test("A Fill web view has no content floor: its page scrolls inside it", () => {
  // A browser's iframe is 300 pixels wide at min-content, which pushed
  // Beacon's composer past a narrower reader pane.
  const layout = (w: WebView) =>
    (w as unknown as { state: { layout: { minWidth?: unknown; minHeight?: unknown } } }).state
      .layout;
  const view = new WebView().widthSizing("fill").heightSizing("fill");
  new Box().flexCol().child(view);
  expect(layout(view).minWidth).toEqual({ unit: "px", value: 0 });
  expect(layout(view).minHeight).toEqual({ unit: "px", value: 0 });
});

test("A Fill document view has no content floor across: it reflows", () => {
  // A blog post's picture held Beacon's reader at its own width.
  const layout = (w: MarkdownView) =>
    (w as unknown as { state: { layout: { minWidth?: unknown; minHeight?: unknown } } }).state
      .layout;
  const view = new MarkdownView().widthSizing("fill").heightSizing("fill");
  new Box().flexRow().child(view);
  expect(layout(view).minWidth).toEqual({ unit: "px", value: 0 });
  expect(layout(view).minHeight).toEqual({ unit: "min-content" });
});

test("layout: content minima update after caption edits, removal and container resize", () => {
  const label = new Text("longword").nowrap();
  const control = new Box().flexRow().p(2).widthSizing("fill").heightSizing("fill").child(label);
  const root = new Box().flexRow().w(30).h(10).child(control);
  const renderer = new RecordingRenderer();
  root.mount(renderer, "root");
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  const flush = () => {
    root.flush();
    for (const patches of renderer.batches.splice(0)) scene.apply(patches);
    layout.flush(scene, environment);
    return layout.get(control.id).rect;
  };
  try {
    expect(flush()).toMatchObject({ width: 84, height: 24 });
    label.text("a");
    expect(flush()).toMatchObject({ width: 30, height: 24 });
    root.w(100).h(50);
    expect(flush()).toMatchObject({ width: 100, height: 50 });
    control.clearChildren();
    root.w(2).h(2);
    expect(flush()).toMatchObject({ width: 4, height: 4 });
  } finally {
    layout.dispose();
    root.dispose();
  }
});

test("layout: hidden and positioned descendants do not inflate a Fill minimum", () => {
  const control = new Box().flexRow().widthSizing("fill").heightSizing("fill");
  control.children([
    new Text("ok"),
    new Text("positioned-caption").absolute(),
    new Text("hidden-caption").hidden(true),
  ]);
  const root = new Box().flexRow().w(10).h(10).child(control);
  expect(laidOut(root, [control])[0]).toMatchObject({ w: 20, h: 20 });
});

test("layout: a Fill grid's content minimum includes tracks, gaps and nested controls", () => {
  const left = new Text("abc").widthSizing("fill");
  const right = new Text("abcde").widthSizing("fill");
  const grid = new Box()
    .flow("grid")
    .gridColumns(2)
    .gap(4)
    .p(2)
    .widthSizing("fill")
    .heightSizing("fill")
    .children([left, right]);
  const root = new Box().flexRow().w(20).h(10).child(grid);
  // Equal fractional columns each accommodate the widest caption.
  expect(laidOut(root, [grid])[0]).toMatchObject({ w: 108, h: 24 });
});

test("layout: a Fill text's block minimum follows wrapping at its allocated width", () => {
  const text = new Text("aaaa bbbb cccc").widthSizing("fill").heightSizing("fill");
  const root = new Box().flexRow().w(60).h(10).child(text);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  const wrapped: SceneLayoutEnvironment = {
    ...environment,
    measureText: (_text, _style, width) => ({
      width: width === undefined ? 140 : Math.min(140, Math.max(40, width)),
      height: width === undefined || width >= 140 ? 20 : width >= 90 ? 40 : 60,
    }),
  };
  try {
    layout.flush(scene, wrapped);
    expect(layout.get(text.id).rect).toMatchObject({ width: 60, height: 60 });
  } finally {
    layout.dispose();
  }
});

test("layout: an image's content minimum respects its definite height and aspect ratio", () => {
  // The picture itself has no floor when it fills; a box around it has.
  const image = new Image().h(25);
  const frame = new Box().flexRow().widthSizing("fill").child(image);
  const root = new Box().flexRow().w(20).h(30).child(frame);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, { ...environment, imageSize: () => ({ width: 100, height: 50 }) });
    expect(layout.get(image.id).rect).toMatchObject({ width: 50, height: 25 });
    expect(layout.get(frame.id).rect).toMatchObject({ width: 50 });
  } finally {
    layout.dispose();
  }
});

test("layout: a picture that fills is as small as its room", () => {
  const image = new Image().widthSizing("fill").h(25);
  const root = new Box().flexRow().w(20).h(30).child(image);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, { ...environment, imageSize: () => ({ width: 100, height: 50 }) });
    expect(layout.get(image.id).rect).toMatchObject({ width: 20, height: 25 });
  } finally {
    layout.dispose();
  }
});
