// The layout oracle (skia-layout-verify.ts) over the changes a flush takes
// shortcuts for: with it throwing, an incremental flush that is not the
// layout a full one makes fails the test that made it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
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
