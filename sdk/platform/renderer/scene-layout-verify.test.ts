// The layout oracle (skia-layout-verify.ts) over the changes a flush takes
// shortcuts for: with it throwing, an incremental flush that is not the
// layout a full one makes fails the test that made it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Image } from "../../gui/internal/widgets/image.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { windowFrameNode as frameOf } from "../../gui/internal/window-frame/frame-node.ts";
import { RetainedScene } from "./retained-scene.ts";
import { SceneLayout, type SceneLayoutEnvironment } from "./scene-layout.ts";
import { layoutVerifyCounts, setLayoutVerify } from "./skia-layout-verify.ts";
import type { WidgetPaintContext } from "./widget-defaults.ts";
import type { WidgetId } from "./types.ts";

beforeAll(() => {
  setLayoutVerify("throw");
});
afterAll(() => {
  setLayoutVerify(null);
});

const REST: WidgetPaintContext = {
  hovered: false,
  parentHovered: false,
  pressed: false,
  focused: false,
  focusVisible: false,
  focusWithin: false,
};

function environment(state: {
  width: number;
  scroll: Map<WidgetId, { left: number; top: number }>;
}): SceneLayoutEnvironment {
  return {
    metrics: {
      viewportWidth: state.width,
      viewportHeight: 600,
      containingWidth: state.width,
      containingHeight: 600,
      fontSize: 14,
      characterWidth: 8,
      safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
    },
    typography: { family: "ui", size: 14 },
    measureText: (text, style, width) => ({
      width: Math.min(width ?? Infinity, (text.length * Number(style.size)) / 2),
      height: Number(style.size),
    }),
    scrollOffset: (id) => state.scroll.get(id),
    interaction: () => REST,
    changes: {
      unrested: new Set(),
      measuredOutside: new Set(state.scroll.keys()),
      inputs: [...state.scroll],
    },
  };
}

const tile = (i: number) =>
  new Box()
    .w(32)
    .h(32)
    .child(new Text(String.fromCharCode(65 + (i % 26))));

/** A sidebar beside a wrapping, scrolling grid of tiles. */
function window(tiles: number) {
  const cells = Array.from({ length: tiles }, (_, i) => tile(i));
  const scroller = new Box().flexRow().wrap().grow().scrollY().children(cells);
  const labels = Array.from({ length: 6 }, (_, i) => new Text(`Category ${String(i)}`));
  const sidebar = new Box().flexCol().w(160).children(labels);
  const root = new Box().fill().flexRow().children([sidebar, scroller]);
  return { root, cells, labels, scroller, sidebar, scene: new RetainedScene(root.snapshot()) };
}

/** Run `steps`, flushing after each, and say how many flushes were checked. */
function checked(
  scene: RetainedScene,
  state: { width: number; scroll: Map<WidgetId, { left: number; top: number }> },
  steps: readonly (() => void)[],
): number {
  const before = layoutVerifyCounts();
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment(state));
    for (const step of steps) {
      step();
      layout.flush(scene, environment(state));
    }
  } finally {
    layout.dispose();
  }
  const after = layoutVerifyCounts();
  expect(after.mismatches).toBe(before.mismatches);
  return after.flushes - before.flushes;
}

test("a list that turns rows over is laid out as a full layout lays it out", () => {
  const { scene, cells, scroller } = window(400);
  const state = { width: 640, scroll: new Map<WidgetId, { left: number; top: number }>() };
  let first = 0;
  const shown = () => cells.slice(first, first + 200);
  scene.apply([{ type: "children", id: scroller.id, children: shown().map((c) => c.snapshot()) }]);
  const turn = (by: number) => () => {
    const gone = shown();
    first += by;
    const next = shown();
    const kept = new Set(next);
    scene.apply([
      { type: "children", id: scroller.id, children: next.map((c) => c.snapshot()) },
      ...gone.filter((c) => !kept.has(c)).map((c) => ({ type: "dispose" as const, id: c.id })),
    ]);
    state.scroll.set(scroller.id, { left: 0, top: first * 2 });
  };
  expect(
    checked(scene, state, [turn(15), turn(15), turn(60), turn(-45), turn(-45), turn(200)]),
  ).toBe(7);
});

test("nodes that move, leave and come back are laid out as a full layout lays them out", () => {
  const { scene, cells, labels, scroller, sidebar, root } = window(60);
  const state = { width: 640, scroll: new Map<WidgetId, { left: number; top: number }>() };
  const snapshots = (list: readonly (Box | Text)[]) => list.map((c) => c.snapshot());
  const extra = tile(7);
  const steps = [
    // A tile moves to the sidebar (another holder, another depth).
    () => {
      scene.apply([
        { type: "children", id: scroller.id, children: snapshots(cells.slice(1)) },
        {
          type: "children",
          id: sidebar.id,
          children: snapshots([...labels, cells[0]]),
        },
      ]);
    },
    // The grid's order is reversed: every child kept, none in place.
    () => {
      scene.apply([
        { type: "children", id: scroller.id, children: snapshots(cells.slice(1).reverse()) },
      ]);
    },
    // The whole grid leaves the window, and its subtree with it.
    () => {
      scene.apply([{ type: "children", id: root.id, children: [sidebar.snapshot()] }]);
    },
    // It comes back in front of the sidebar, with one more tile.
    () => {
      scene.apply([
        {
          type: "children",
          id: root.id,
          children: [scroller.snapshot(), sidebar.snapshot()],
        },
        {
          type: "children",
          id: scroller.id,
          children: [...snapshots(cells.slice(1)), extra.snapshot()],
        },
      ]);
    },
    // A tile is dropped, then disposed a flush later, detached.
    () => {
      scene.apply([{ type: "children", id: scroller.id, children: snapshots(cells.slice(1)) }]);
    },
    () => {
      scene.apply([{ type: "dispose", id: extra.id }]);
    },
    () => {
      state.width = 480;
    },
  ];
  expect(checked(scene, state, steps)).toBe(8);
});

test("a box with text of its own that gains and loses children keeps the right text box", () => {
  const label = new Box().flexRow().w(120).h(40).text("Label");
  const root = new Box().fill().flexCol().children([label]);
  const scene = new RetainedScene(root.snapshot());
  const state = { width: 320, scroll: new Map<WidgetId, { left: number; top: number }>() };
  const inner = new Box().w(10).h(10);
  const steps = [
    () => {
      scene.apply([{ type: "children", id: label.id, children: [inner.snapshot()] }]);
    },
    () => {
      scene.apply([{ type: "children", id: label.id, children: [] }]);
    },
  ];
  expect(checked(scene, state, steps)).toBe(3);
});

test("a turnover lays out the boxes Yoga laid out anew, not the tree", () => {
  const { scene, cells, scroller } = window(400);
  const state = { width: 640, scroll: new Map<WidgetId, { left: number; top: number }>() };
  // The last twenty tiles are replaced: the tiles before them stay put.
  const shown = (last: number) =>
    [...cells.slice(0, 180), ...cells.slice(last, last + 20)].map((c) => c.snapshot());
  scene.apply([{ type: "children", id: scroller.id, children: shown(180) }]);
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment(state));
    let nodes = 0;
    scene.walk(() => nodes++);
    scene.apply([
      { type: "children", id: scroller.id, children: shown(200) },
      ...cells.slice(180, 200).map((c) => ({ type: "dispose" as const, id: c.id })),
    ]);
    layout.flush(scene, environment(state));
    const { laid, reason } = layout.lastFlushLay;
    console.log(
      `[scene-layout-verify] turnover of 20 in 200 tiles: ${String(laid)} of ${String(nodes)} nodes laid out (${reason})`,
    );
    expect(reason).toBe("changed");
    // The scroller's tiles (Yoga lays each out again with its parent) and
    // the new tiles' labels; not the kept tiles' labels, nor the sidebar.
    expect(laid).toBeLessThan(nodes * 0.7 * layout.lastFlushPasses);
  } finally {
    layout.dispose();
  }
});

/** A window whose parts each take one of the routes a pass in place has:
 *  an inline paragraph Yoga moves, a subtree that hides, an absolute box
 *  under a static one, a scroller whose content grows, all inside a Window
 *  body (which has a viewport box of its own). */
function routes(shaped: boolean) {
  // First in the body: hidden, its box has no size at the same origin, so
  // only its hidden state says what it holds changed.
  const first = new Box().flexRow().children([new Box().w(40).h(20).child(new Box().w(10).h(10))]);
  const spacer = new Box().h(20);
  const paragraph = new Box().children([
    new Text("one ").style("inline"),
    new Text("two three").style("inline"),
  ]);
  const hiddenLeaf = new Box().w(20).h(10).child(new Text("x"));
  const mover = new Box().w(40).h(20).child(hiddenLeaf);
  const hides = new Box().flexRow().children([mover]);
  const shelter = new Box().hidden(true);
  const pinned = new Box().absolute().right(4).bottom(4).w(10).h(10);
  const anchor = new Box().h(30).child(new Box().child(pinned));
  const row = new Box().h(40);
  const scroller = new Box()
    .h(60)
    .scrollY()
    .children([row, new Text("tail")]);
  const body = new Box()
    .flexCol()
    .children([first, spacer, paragraph, hides, shelter, anchor, scroller]);
  const window = new Window({ frame: { name: "Routes", width: 320, height: 300 } }).child(body);
  const scene = new RetainedScene(frameOf(window).snapshot());
  const state = { width: 640, scroll: new Map<WidgetId, { left: number; top: number }>() };
  const env = (): SceneLayoutEnvironment => ({
    ...environment(state),
    ...(shaped
      ? {
          inlineParagraph: (_value, style, width, _styled, ranges) => ({
            height: Number(style.size),
            ranges: ranges.map(({ start, end }) => [
              {
                left: Math.min(width, start * 7),
                top: 0,
                width: (end - start) * 7,
                height: Number(style.size),
              },
            ]),
            placeholders: [],
          }),
        }
      : {}),
  });
  const px = (value: number) => ({ unit: "px" as const, value });
  const patches = (list: Parameters<RetainedScene["apply"]>[0]) => () => {
    scene.apply(list);
  };
  const steps: [string, () => void][] = [
    // Yoga moves the paragraph (and all below it); nothing in it is restyled.
    [
      "a box above an inline paragraph grows",
      patches([{ type: "layout", id: spacer.id, changes: { height: px(36) } }]),
    ],
    ["a subtree hides", patches([{ type: "layout", id: hides.id, changes: { hidden: true } }])],
    ["and shows", patches([{ type: "layout", id: hides.id, changes: { hidden: undefined } }])],
    [
      "the body's first box hides where it stands",
      patches([{ type: "layout", id: first.id, changes: { hidden: true } }]),
    ],
    ["and shows", patches([{ type: "layout", id: first.id, changes: { hidden: undefined } }])],
    // A box moves, with what it holds, into a hidden subtree and back: its
    // descendants are neither restyled nor laid out by Yoga.
    [
      "a subtree moves into a hidden one",
      patches([
        { type: "children", id: hides.id, children: [] },
        { type: "children", id: shelter.id, children: [mover.snapshot()] },
      ]),
    ],
    [
      "and back out",
      patches([
        { type: "children", id: shelter.id, children: [] },
        { type: "children", id: hides.id, children: [mover.snapshot()] },
      ]),
    ],
    // The absolute box is placed against a containing block two boxes up.
    [
      "an absolute box's containing block grows",
      patches([{ type: "layout", id: anchor.id, changes: { height: px(50) } }]),
    ],
    // The scroller is not restyled: its content now overflows it.
    [
      "a scroller's content grows past it",
      patches([{ type: "layout", id: row.id, changes: { height: px(90) } }]),
    ],
    ["and shrinks back", patches([{ type: "layout", id: row.id, changes: { height: px(20) } }])],
    // The Window body's viewport box is laid out again.
    [
      "the window grows",
      patches([{ type: "layout", id: frameOf(window).id, changes: { height: px(340) } }]),
    ],
  ];
  return { scene, env, steps };
}

for (const shaped of [true, false])
  test(`every route of a pass in place agrees with a full layout (${shaped ? "paragraphs shaped" : "no paragraph shaping"})`, () => {
    const { scene, env, steps } = routes(shaped);
    const before = layoutVerifyCounts();
    const layout = new SceneLayout();
    try {
      layout.flush(scene, env());
      for (const [name, step] of steps) {
        step();
        layout.flush(scene, env());
        // Not a full pass that agrees with itself: every pass wrote in
        // place, and the first laid out what changed.
        const { passes } = layout.lastFlushLay;
        expect({ name, first: passes[0] }).toEqual({ name, first: "changed" });
        expect({ name, full: passes.filter((r) => r !== "changed" && r !== "in place") }).toEqual({
          name,
          full: [],
        });
      }
    } finally {
      layout.dispose();
    }
    const after = layoutVerifyCounts();
    expect(after.mismatches).toBe(before.mismatches);
    expect(after.flushes - before.flushes).toBe(steps.length + 1);
  });

test("inserting fixed-size tiles with fill() image children settles in one pass and matches a full layout", () => {
  const spacer = new Box().relative().w(320).h(2000).flexNone();
  const scroller = new Box().w(320).h(240).scrollY().child(spacer);
  const root = new Box().w(320).h(240).flexCol().child(scroller);
  const scene = new RetainedScene(root.snapshot());
  const state = { width: 320, scroll: new Map<WidgetId, { left: number; top: number }>() };
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment(state));
    const imgIds: WidgetId[] = [];
    const added = Array.from({ length: 20 }, (_, i) => {
      const img = new Image().fill();
      imgIds.push(img.id);
      const glyph = new Box().w(24).h(24).child(img);
      return new Box()
        .absolute()
        .left((i % 8) * 36)
        .top(Math.floor(i / 8) * 36)
        .w(32)
        .h(32)
        .child(glyph);
    });
    scene.apply([
      { type: "children", id: spacer.id, children: added.map((box) => box.snapshot()) },
    ]);
    layout.flush(scene, environment(state));
    expect(layout.lastFlushPasses).toBe(1);
    const firstImgId = imgIds[0];
    expect(firstImgId).toBeDefined();
    if (firstImgId !== undefined) {
      expect(layout.get(firstImgId).rect.width).toBe(24);
      expect(layout.get(firstImgId).rect.height).toBe(24);
    }
  } finally {
    layout.dispose();
  }
});

test("anchored absolute tile turnover and px-only moves skip unchanged siblings", () => {
  const makeTile = (i: number) =>
    new Box()
      .absolute()
      .left((i % 10) * 36)
      .top(Math.floor(i / 10) * 36)
      .w(32)
      .h(32)
      .child(new Box().w(24).h(24));
  const initial = Array.from({ length: 200 }, (_, i) => makeTile(i));
  const pct = new Box().absolute().right(8).bottom(8).w(12).h(12);
  const spacer = new Box()
    .relative()
    .flexCol()
    .w(400)
    .h(2000)
    .children([...initial, pct]);
  const root = new Box().fill().flexCol().child(spacer);
  const scene = new RetainedScene(root.snapshot());
  const state = { width: 640, scroll: new Map<WidgetId, { left: number; top: number }>() };
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment(state));
    // 1. Structural turnover of 20 tiles: kept 180 anchored absolute frames are skipped.
    const added = Array.from({ length: 20 }, (_, i) => makeTile(200 + i));
    scene.apply([
      {
        type: "children",
        id: spacer.id,
        children: [...initial.slice(20), pct, ...added].map((b) => b.snapshot()),
      },
      ...initial.slice(0, 20).map((b) => ({ type: "dispose" as const, id: b.id })),
    ]);
    layout.flush(scene, environment(state));
    expect(layout.lastFlushPasses).toBe(1);
    expect(layout.lastFlushLay.laid).toBeLessThan(60);

    // 2. Recycled px-only left/top moves on 20 tiles: kept 180 tiles are skipped.
    const recycled = initial.slice(20, 40);
    scene.apply(
      recycled.map((box, i) => ({
        type: "layout" as const,
        id: box.id,
        changes: {
          left: { unit: "px" as const, value: ((220 + i) % 10) * 36 },
          top: { unit: "px" as const, value: Math.floor((220 + i) / 10) * 36 },
        },
      })),
    );
    layout.flush(scene, environment(state));
    expect(layout.lastFlushPasses).toBe(1);
    expect(layout.lastFlushLay.laid).toBeLessThan(60);
    const firstRecycled = recycled[0];
    expect(firstRecycled).toBeDefined();
    if (firstRecycled) {
      expect(layout.get(firstRecycled.id).rect.top).toBe(22 * 36);
    }

    // 3. Resizing the relative spacer still updates right/bottom-anchored children.
    scene.apply([
      { type: "layout", id: spacer.id, changes: { width: { unit: "px", value: 500 } } },
    ]);
    layout.flush(scene, environment(state));
    expect(layout.get(pct.id).rect.right).toBe(492);
  } finally {
    layout.dispose();
  }
});

test("recycled tile px-move, tooltip, and maskImage updates take style fast paths and match full layout", () => {
  const tiles = Array.from({ length: 40 }, (_, i) => {
    const glyph = new Box()
      .w(24)
      .h(24)
      .mask(`img/icons/a-${String(i)}.svg`);
    const tile = new Box()
      .flexRow()
      .justify("center")
      .p(4)
      .w(32)
      .h(32)
      .tooltip(`icon-${String(i)}`)
      .child(glyph);
    const frame = new Box()
      .absolute()
      .left((i % 10) * 36)
      .top(Math.floor(i / 10) * 36)
      .w(32)
      .h(32)
      .child(tile);
    return { frame, tile, glyph };
  });
  const spacer = new Box()
    .relative()
    .flexCol()
    .w(400)
    .h(2000)
    .children(tiles.map((t) => t.frame));
  const root = new Box().fill().flexCol().child(spacer);
  const scene = new RetainedScene(root.snapshot());
  const state = { width: 640, scroll: new Map<WidgetId, { left: number; top: number }>() };
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment(state));
    // Recycle 20 tiles: move frame top, change tile tooltip, swap glyph maskImage.
    const moved = tiles.slice(0, 20);
    scene.apply(
      moved.flatMap(({ frame, tile, glyph }, i) => [
        {
          type: "layout" as const,
          id: frame.id,
          changes: { top: { unit: "px" as const, value: (10 + Math.floor(i / 10)) * 36 } },
        },
        { type: "content" as const, id: tile.id, changes: { tooltip: `next-${String(i)}` } },
        {
          type: "semantics" as const,
          id: tile.id,
          changes: { label: `next-${String(i)}`, description: `next-${String(i)}` },
        },
        {
          type: "paint" as const,
          id: glyph.id,
          changes: { maskImage: i % 2 === 0 ? `img/icons/b-${String(i)}.svg` : undefined },
        },
      ]),
    );
    layout.flush(scene, environment(state));
    expect(layout.lastFlushPasses).toBe(1);
    // All 20 frames/tiles/glyphs took the style fast paths; at most spacer was re-styled.
    expect(layout.lastFlushStyled).toBeLessThanOrEqual(1);
    const first = moved[0];
    const second = moved[1];
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (first && second) {
      expect(layout.get(first.frame.id).rect.top).toBe(360);
      expect(layout.get(first.glyph.id).paint.maskImage).toBe("img/icons/b-0.svg");
      expect(layout.get(second.glyph.id).paint.maskImage).toBeUndefined();
    }
  } finally {
    layout.dispose();
  }
});

test("a throw during an in-place flush invalidates changesSince instead of returning an empty set", () => {
  const label = new Text("hello");
  const root = new Box().fill().flexCol().child(label);
  const scene = new RetainedScene(root.snapshot());
  const state = { width: 320, scroll: new Map<WidgetId, { left: number; top: number }>() };
  let failMeasure = false;
  const env = (): SceneLayoutEnvironment => ({
    ...environment(state),
    measureText: (text, style, maxWidth) => {
      if (failMeasure) throw new Error("boom in measureText");
      return environment(state).measureText(text, style, maxWidth);
    },
  });
  const layout = new SceneLayout();
  try {
    layout.flush(scene, env());
    const beforeRev = layout.nodeRevision;
    expect(layout.changesSince(beforeRev)).toEqual(new Set());

    // Trigger a throw during an in-place flush; changesSince(beforeRev) must return null.
    failMeasure = true;
    scene.apply([{ type: "content", id: label.id, changes: { text: "world" } }]);
    expect(() => {
      layout.flush(scene, env());
    }).toThrow("boom in measureText");
    expect(layout.changesSince(beforeRev)).toBeNull();
  } finally {
    layout.dispose();
  }
});
