// The style pass is incremental (#1991): a change restyles what it changed
// and what inherits from it, not the whole tree, and the result is exactly
// what a fresh layout of the same inputs makes.
import { expect, test } from "bun:test";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { Image } from "../../gui/internal/widgets/image.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { windowFrameNode as frameOf } from "../../gui/internal/window-frame/frame-node.ts";
import { Style } from "../../gui/internal/style.ts";
import { Color } from "../../std/color.ts";
import { RetainedScene } from "./retained-scene.ts";
import { SceneLayout, type SceneLayoutEnvironment } from "./scene-layout.ts";
import { plainEqual } from "./plain-equal.ts";
import { SkiaWidgetMotion } from "./skia-widget-motion.ts";
import { themePalette } from "../theme-palette.ts";
import { percent } from "../../gui/internal/widgets/widget.ts";
import type { WidgetPaintContext } from "./widget-defaults.ts";
import type { WidgetId } from "./types.ts";

const metrics = (width: number) => ({
  viewportWidth: width,
  viewportHeight: 600,
  containingWidth: width,
  containingHeight: 600,
  fontSize: 14,
  characterWidth: 8,
  safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
});

/** A Glyphs-like window: a sidebar of rows and a wrapping grid of tiles that
 *  change colour on hover, inside a scroller. */
function grid(tiles: number) {
  const hover = new Style().background(Color.accent, 0.2);
  const cells = Array.from({ length: tiles }, (_, i) =>
    new Box()
      .w(32)
      .h(32)
      .hover(hover)
      .child(new Text(String.fromCharCode(65 + (i % 26)))),
  );
  const scroller = new Box().flexRow().wrap().grow().scrollY().children(cells);
  const sidebar = new Box()
    .flexCol()
    .w(160)
    .children(Array.from({ length: 12 }, (_, i) => new Text(`Category ${i}`)));
  const root = new Box().w(640).h(480).flexRow().children([sidebar, scroller]);
  return { root, cells, scroller, scene: new RetainedScene(root.snapshot()) };
}

function environment(state: {
  width: number;
  hovered: Set<WidgetId>;
  scroll: Map<WidgetId, { left: number; top: number }>;
}): SceneLayoutEnvironment {
  return {
    metrics: metrics(state.width),
    typography: { family: "ui", size: 14 },
    measureText: (text, style, width) => ({
      width: Math.min(width ?? Infinity, (text.length * Number(style.size)) / 2),
      height: Number(style.size),
    }),
    scrollOffset: (id) => state.scroll.get(id),
    interaction: (id): WidgetPaintContext => ({
      hovered: state.hovered.has(id),
      parentHovered: false,
      pressed: false,
      focused: false,
      focusVisible: false,
      focusWithin: false,
    }),
  };
}

function differences(scene: RetainedScene, a: SceneLayout, b: SceneLayout): WidgetId[] {
  const out: WidgetId[] = [];
  scene.walk((node) => {
    if (!plainEqual(a.get(node.id), b.get(node.id))) out.push(node.id);
  });
  return out;
}

test("a hover restyles the hovered tile, not the tree", () => {
  const { scene, cells } = grid(2000);
  const state = { width: 640, hovered: new Set<WidgetId>(), scroll: new Map() };
  const layout = new SceneLayout();
  try {
    let t = performance.now();
    layout.flush(scene, environment(state));
    const coldMs = performance.now() - t;
    const cold = layout.lastFlushStyled;
    state.hovered = new Set([cells[700]!.id]);
    t = performance.now();
    layout.flush(scene, environment(state));
    const hoverMs = performance.now() - t;
    const hovered = layout.lastFlushStyled;
    console.log(
      `[scene-layout-incremental] ${scene.size} nodes: cold ${coldMs.toFixed(1)} ms ` +
        `(${cold} styled), hover ${hoverMs.toFixed(1)} ms (${hovered} styled)`,
    );
    expect(cold).toBeGreaterThanOrEqual(scene.size);
    // The tile and the text inheriting its paint, per pass.
    expect(hovered).toBeLessThanOrEqual(2 * 2 * layout.lastFlushPasses);
  } finally {
    layout.dispose();
  }
});

test("an incremental layout equals a fresh one after every kind of change", () => {
  const { scene, cells, scroller } = grid(300);
  const state = { width: 640, hovered: new Set<WidgetId>(), scroll: new Map() };
  const layout = new SceneLayout();
  const changes: Array<[string, () => void]> = [
    ["hover", () => (state.hovered = new Set([cells[10]!.id]))],
    ["hover moves", () => (state.hovered = new Set([cells[11]!.id]))],
    ["text", () => scene.apply([{ type: "content", id: cells[3]!.id, changes: {} }])],
    [
      "a tile grows",
      () =>
        scene.apply([
          { type: "layout", id: cells[5]!.id, changes: { width: { unit: "px", value: 64 } } },
        ]),
    ],
    [
      "inherited typography",
      () =>
        scene.apply([
          {
            type: "paint",
            id: scroller.id,
            changes: { typography: { family: "ui", size: 20 } },
          },
        ]),
    ],
    ["scroll", () => state.scroll.set(scroller.id, { left: 0, top: 50 })],
    ["host resize", () => (state.width = 500)],
    [
      "a tile leaves",
      () =>
        scene.apply([
          {
            type: "children",
            id: scroller.id,
            children: cells.slice(1).map((cell) => cell.snapshot()),
          },
        ]),
    ],
    ["unhover", () => (state.hovered = new Set())],
  ];
  try {
    layout.flush(scene, environment(state));
    for (const [name, change] of changes) {
      change();
      layout.flush(scene, environment(state));
      const fresh = new SceneLayout();
      try {
        fresh.flush(scene, environment(state));
        expect({ name, differ: differences(scene, layout, fresh) }).toEqual({ name, differ: [] });
      } finally {
        fresh.dispose();
      }
    }
  } finally {
    layout.dispose();
  }
});

test("a window with inline runs, a float, an image and nested scrollers stays exact under random changes", () => {
  const inlineRuns = [new Text("one ").style("inline"), new Text("two three").style("inline")];
  const paragraph = new Box().children(inlineRuns);
  const float = new Box().w(40).h(40).floatSide("left");
  const flow = new Box().textFlow().children([float, new Text("Text that wraps beside a float.")]);
  const image = new Image().w(48);
  const innerRows = Array.from({ length: 8 }, (_, i) => new Text(`inner ${i}`));
  const inner = new Box().h(60).scrollY().children(innerRows);
  const buttons = Array.from({ length: 6 }, (_, i) =>
    new Box()
      .p(4)
      .hover(new Style().background(Color.accent, 0.2))
      .child(new Text(`B${i}`)),
  );
  const outer = new Box()
    .flexCol()
    .grow()
    .scrollY()
    .children([paragraph, flow, image, inner, new Box().flexRow().children(buttons)]);
  const window = new Window({ frame: { name: "Mixed", width: 360, height: 300 } }).child(outer);
  const scene = new RetainedScene(frameOf(window).snapshot());
  const state = {
    width: 640,
    hovered: new Set<WidgetId>(),
    scroll: new Map<WidgetId, { left: number; top: number }>(),
    image: { width: 120, height: 80 },
  };
  const env = (): SceneLayoutEnvironment => ({
    ...environment(state),
    imageSize: (id) => (id === image.id ? state.image : undefined),
    inlineParagraph: (value, style, width, _styled, ranges) => ({
      height: Number(style.size),
      ranges: ranges.map(({ start, end }) => [
        {
          left: Math.min(width, (start * Number(style.size)) / 2),
          top: 0,
          width: ((end - start) * Number(style.size)) / 2,
          height: Number(style.size),
        },
      ]),
      placeholders: [],
    }),
  });
  let seed = 7;
  const random = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const changes: Array<() => void> = [
    () => (state.hovered = new Set([buttons[random(buttons.length)]!.id])),
    () => (state.hovered = new Set()),
    () => state.scroll.set(outer.id, { left: 0, top: random(80) }),
    () => state.scroll.set(inner.id, { left: 0, top: random(60) }),
    () => (state.width = 500 + random(300)),
    () => (state.image = { width: 60 + random(100), height: 40 + random(60) }),
    () =>
      scene.apply([
        { type: "content", id: inlineRuns[1]!.id, changes: { text: "two ".repeat(1 + random(6)) } },
      ]),
    () =>
      scene.apply([
        {
          type: "layout",
          id: float.id,
          changes: { height: { unit: "px", value: 20 + random(60) } },
        },
      ]),
    () =>
      scene.apply([
        {
          type: "paint",
          id: outer.id,
          changes: { typography: { family: "ui", size: 12 + random(8) } },
        },
      ]),
    () =>
      scene.apply([
        {
          type: "children",
          id: inner.id,
          children: innerRows.slice(0, 2 + random(6)).map((row) => row.snapshot()),
        },
      ]),
  ];
  const layout = new SceneLayout();
  let reused = 0;
  try {
    layout.flush(scene, env());
    for (let step = 0; step < 60; step++) {
      const change = random(changes.length);
      changes[change]!();
      layout.flush(scene, env());
      if (layout.lastFlushStyled < scene.size) reused++;
      const fresh = new SceneLayout();
      try {
        fresh.flush(scene, env());
        expect({ step, change, differ: differences(scene, layout, fresh) }).toEqual({
          step,
          change,
          differ: [],
        });
      } finally {
        fresh.dispose();
      }
    }
    // Not vacuous: most steps reused most styles.
    expect(reused).toBeGreaterThan(30);
  } finally {
    layout.dispose();
  }
});

test("a transition started earlier in a flush is presented, not skipped, in a later pass", () => {
  // The hovered tile starts a background transition in pass 1; a child sized
  // in percent makes the flush take another pass. A remembered style must
  // not stand in for presentation then: the tile shows the transition's
  // start, not its end, and reaches the end as time passes.
  const motion = new SkiaWidgetMotion();
  let now = 1000;
  const tile = new Box()
    .w(120)
    .h(40)
    // The hover border narrows the tile's content box, which the child's
    // percent width reads from the previous pass: a second pass.
    .hover(new Style().background(Color.hex("#ff0000")).border(Color.hex("#000000"), 6))
    .motion(["background"], 200, "linear")
    .child(new Box().w(percent(50)).h(10));
  const root = new Box().w(320).h(200).flexCol().child(tile);
  const scene = new RetainedScene(root.snapshot());
  const state = { width: 320, hovered: new Set<WidgetId>(), scroll: new Map() };
  const palette = themePalette("light");
  const env = (): SceneLayoutEnvironment => ({
    ...environment(state),
    present: (_id, layout, paint) =>
      motion.present(
        _id,
        layout,
        paint,
        now,
        false,
        () => palette,
        () => "light",
      ),
    motionActive: () => motion.active,
  });
  const layout = new SceneLayout();
  try {
    layout.flush(scene, env());
    const before = layout.get(tile.id).paint.background;
    state.hovered = new Set([tile.id]);
    layout.flush(scene, env());
    expect(layout.lastFlushPasses).toBeGreaterThan(1);
    // At the moment the hover starts the tile shows the transition's start —
    // the new colour at no opacity — not its end.
    expect(before).toBeUndefined();
    expect(layout.get(tile.id).paint.background).toEqual({ rgb: [255, 0, 0], opacity: 0 });
    now += 100;
    layout.flush(scene, env());
    const halfway = layout.get(tile.id).paint.background;
    expect(halfway).not.toEqual(before);
    for (let i = 0; i < 3; i++) {
      now += 400;
      layout.flush(scene, env());
    }
    expect(motion.active).toBe(false);
    expect(layout.get(tile.id).paint.background).not.toEqual(halfway);
  } finally {
    layout.dispose();
  }
});
