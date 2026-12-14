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
import { RecordingRenderer } from "../../gui/widget-kernel.ts";
import { RetainedScene } from "./retained-scene.ts";
import { SceneLayout, type SceneLayoutEnvironment } from "./scene-layout.ts";
import { required } from "../../std/testing/required.ts";
import { plainEqual } from "./plain-equal.ts";
import { SkiaWidgetMotion } from "./skia-widget-motion.ts";
import { themePalette } from "../theme-palette.ts";
import { calculatedLength, fillLength, percent } from "../../gui/internal/widgets/widget.ts";
import type { WidgetPaintContext } from "./widget-defaults.ts";
import type { RenderSnapshot, WidgetId } from "./types.ts";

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
    .children(Array.from({ length: 12 }, (_, i) => new Text(`Category ${String(i)}`)));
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
    // Only a hovered node answers other than at rest; the scroll offsets are
    // the inputs a flush cannot see change node by node.
    changes: {
      unrested: state.hovered,
      measuredOutside: new Set(state.scroll.keys()),
      inputs: [...state.scroll],
    },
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
  const { scene, cells, scroller } = grid(2000);
  const state = { width: 640, hovered: new Set<WidgetId>(), scroll: new Map() };
  const layout = new SceneLayout();
  try {
    let t = performance.now();
    layout.flush(scene, environment(state));
    const coldMs = performance.now() - t;
    const cold = layout.lastFlushStyled;
    state.hovered = new Set([cells[700].id]);
    t = performance.now();
    layout.flush(scene, environment(state));
    const hoverMs = performance.now() - t;
    const hovered = layout.lastFlushStyled;
    expect(layout.lastFlushInlineDependencyVisits).toBe(0);
    console.log(
      `[scene-layout-incremental] ${String(scene.size)} nodes: cold ${coldMs.toFixed(1)} ms ` +
        `(${String(cold)} styled), hover ${hoverMs.toFixed(1)} ms (${String(hovered)} styled, ` +
        `${String(layout.lastFlushVisited)} visited)`,
    );
    expect(cold).toBeGreaterThanOrEqual(scene.size);
    // The tile and the text inheriting its paint, per pass.
    expect(hovered).toBeLessThanOrEqual(2 * 2 * layout.lastFlushPasses);
    // And nothing else is visited: the hover is found, not searched for.
    expect(layout.lastFlushVisited).toBeLessThanOrEqual(2 * 2 * layout.lastFlushPasses);
    // A container the hover enters is hovered, but its children read only
    // its layout and paint: the grid's 2,000 tiles keep their styles (the
    // grid restyles, and the tile the hover left with its text).
    state.hovered = new Set([scroller.id]);
    layout.flush(scene, environment(state));
    expect(layout.lastFlushStyled).toBeLessThanOrEqual(3 * layout.lastFlushPasses);
    expect(layout.lastFlushVisited).toBeLessThanOrEqual(3 * layout.lastFlushPasses);
  } finally {
    layout.dispose();
  }
});

test("a changed outside answer visits the nodes measured from outside, not the tree", () => {
  // The inputs say only that some answer may differ (an image loaded, a
  // scroll): the nodes in measuredOutside are the only ones that may.
  const { scene, scroller } = grid(2000);
  const state = { width: 640, hovered: new Set<WidgetId>(), scroll: new Map() };
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment(state));
    state.scroll.set(scroller.id, { left: 0, top: 120 });
    layout.flush(scene, environment(state));
    expect(layout.lastFlushVisited).toBeLessThanOrEqual(2 * layout.lastFlushPasses);
    const fresh = new SceneLayout();
    try {
      fresh.flush(scene, environment(state));
      expect(differences(scene, layout, fresh)).toEqual([]);
    } finally {
      fresh.dispose();
    }
  } finally {
    layout.dispose();
  }
});

test("a scroll alone lays nothing out: the layout is scroll-free, shifted when read", () => {
  const { scene, cells, scroller } = grid(2000);
  const state = { width: 640, hovered: new Set<WidgetId>(), scroll: new Map() };
  const env = (): SceneLayoutEnvironment => ({
    ...environment(state),
    changes: { unrested: state.hovered, measuredOutside: new Set([scroller.id]), inputs: [] },
  });
  const layout = new SceneLayout();
  try {
    layout.flush(scene, env());
    const cell = cells[40]?.id ?? 0;
    const before = layout.get(cell);
    const geometry = layout.geometryRevision;
    state.scroll.set(scroller.id, { left: 0, top: 120 });
    layout.flush(scene, env());
    expect(layout.lastFlushVisited).toBe(0);
    // The stored node is the one laid out before; a read places it.
    expect(layout.scrollFree(cell)).toBe(before);
    expect(layout.get(cell).rect.top).toBe(before.rect.top - 120);
    expect(layout.get(scroller.id)).toBe(layout.scrollFree(scroller.id));
    expect(layout.geometryRevision).toBe(geometry + 1);
    const fresh = new SceneLayout();
    try {
      fresh.flush(scene, env());
      expect(differences(scene, layout, fresh)).toEqual([]);
    } finally {
      fresh.dispose();
    }
  } finally {
    layout.dispose();
  }
});

test("a node that stops being measured from outside is still visited", () => {
  // An image whose entry the environment drops without a scene patch (its
  // answer now undefined) is no longer in measuredOutside, but its answer
  // changed: the flush that sees the new inputs must still restyle it.
  const image = new Image().w(48);
  const root = new Box().w(640).h(480).flexCol().child(image);
  const scene = new RetainedScene(root.snapshot());
  const state = { width: 640, hovered: new Set<WidgetId>(), scroll: new Map() };
  let size: { width: number; height: number } | undefined = { width: 48, height: 32 };
  const env = (): SceneLayoutEnvironment => ({
    ...environment(state),
    imageSize: (id) => (id === image.id ? size : undefined),
    changes: {
      unrested: state.hovered,
      measuredOutside: new Set(size ? [image.id] : []),
      inputs: [size ?? null],
    },
  });
  const layout = new SceneLayout();
  try {
    layout.flush(scene, env());
    size = undefined;
    layout.flush(scene, env());
    const fresh = new SceneLayout();
    try {
      fresh.flush(scene, env());
      expect(differences(scene, layout, fresh)).toEqual([]);
    } finally {
      fresh.dispose();
    }
  } finally {
    layout.dispose();
  }
});

test("a filter restyles what it changes, not the tiles it keeps", () => {
  // Glyphs' search: the kernel re-sends every kept tile's snapshot with the
  // grid's children patch and disposes the rest. The grid shrinks, so every
  // kept tile's containing block changes, but no tile has a length that
  // reads it (#2014).
  const { scene, cells, scroller } = grid(2000);
  const state = { width: 640, hovered: new Set<WidgetId>(), scroll: new Map() };
  const layout = new SceneLayout();
  const env = () => environment(state);
  const exact = (name: string) => {
    const fresh = new SceneLayout();
    try {
      fresh.flush(scene, env());
      expect({ name, differ: differences(scene, layout, fresh) }).toEqual({ name, differ: [] });
    } finally {
      fresh.dispose();
    }
  };
  try {
    layout.flush(scene, env());
    const kept = cells.filter((_, i) => i % 3 === 0);
    scene.apply([
      { type: "children", id: scroller.id, children: kept.map((cell) => cell.snapshot()) },
      ...cells
        .filter((_, i) => i % 3 !== 0)
        .map((cell) => ({ type: "dispose" as const, id: cell.id })),
    ]);
    layout.flush(scene, env());
    const filtered = layout.lastFlushStyled;
    exact("filtered");
    // A second filter on what is left: the same, from the other side.
    scene.apply([
      {
        type: "children",
        id: scroller.id,
        children: kept.slice(100).map((cell) => cell.snapshot()),
      },
    ]);
    layout.flush(scene, env());
    const narrowed = layout.lastFlushStyled;
    exact("narrowed");
    console.log(
      `[scene-layout-incremental] filter ${String(cells.length)} → ${String(kept.length)} tiles: ${String(filtered)} styled; ` +
        `→ ${String(kept.length - 100)}: ${String(narrowed)} styled`,
    );
    // The grid, the sidebar's neighbour it is, and the first and last kept
    // tiles (their sibling flags), per pass.
    expect(filtered).toBeLessThanOrEqual(8 * layout.lastFlushPasses);
    expect(narrowed).toBeLessThanOrEqual(8 * layout.lastFlushPasses);
  } finally {
    layout.dispose();
  }
});

test("an incremental layout equals a fresh one after every kind of change", () => {
  const { scene, cells, scroller } = grid(300);
  const state = { width: 640, hovered: new Set<WidgetId>(), scroll: new Map() };
  const layout = new SceneLayout();
  const changes: Array<[string, () => void]> = [
    ["hover", () => (state.hovered = new Set([cells[10].id]))],
    ["hover moves", () => (state.hovered = new Set([cells[11].id]))],
    [
      "text",
      () => {
        scene.apply([{ type: "content", id: cells[3].id, changes: {} }]);
      },
    ],
    [
      "a tile grows",
      () => {
        scene.apply([
          { type: "layout", id: cells[5].id, changes: { width: { unit: "px", value: 64 } } },
        ]);
      },
    ],
    [
      "inherited typography",
      () => {
        scene.apply([
          {
            type: "paint",
            id: scroller.id,
            changes: { typography: { family: "ui", size: 20 } },
          },
        ]);
      },
    ],
    ["scroll", () => state.scroll.set(scroller.id, { left: 0, top: 50 })],
    ["host resize", () => (state.width = 500)],
    [
      "a tile leaves",
      () => {
        scene.apply([
          {
            type: "children",
            id: scroller.id,
            children: cells.slice(1).map((cell) => cell.snapshot()),
          },
        ]);
      },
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

/** Glyphs' windowed grid: a scroller over a spacer of absolutely placed
 *  tiles, realized only near the view, turning rows over as it scrolls. */
function windowedGrid() {
  const columns = 8,
    row = 40,
    rows = 400,
    view = 480;
  const tiles = new Map<number, Box>();
  const tile = (index: number) => {
    let frame = tiles.get(index);
    if (!frame) {
      frame = new Box()
        .absolute()
        .left(8 + (index % columns) * 40)
        .top(8 + Math.floor(index / columns) * row)
        .w(36)
        .h(36)
        .child(
          new Box()
            .w(36)
            .h(36)
            .child(new Text(String(index))),
        );
      tiles.set(index, frame);
    }
    return frame;
  };
  const shown = (top: number) => {
    const first = Math.max(0, Math.floor((top - 200) / row));
    const last = Math.min(rows, Math.ceil((top + view + 200) / row));
    return Array.from({ length: (last - first) * columns }, (_, i) => first * columns + i);
  };
  const spacer = new Box()
    .relative()
    .h(rows * row + 16)
    .children(shown(0).map(tile));
  const scroller = new Box().w(340).h(view).scrollY().relative().child(spacer);
  const scene = new RetainedScene(new Box().w(640).h(view).child(scroller).snapshot());
  /** Scrolls to `top`: the scene's patches for the rows that turn over. */
  const scrollTo = (top: number, previous: number) => {
    const before = new Set(shown(previous));
    const after = shown(top);
    scene.apply([
      { type: "children", id: spacer.id, children: after.map((i) => tile(i).snapshot()) },
      ...[...before]
        .filter((i) => !after.includes(i))
        .map((i) => {
          const frame = tile(i);
          tiles.delete(i);
          return { type: "dispose" as const, id: frame.id };
        }),
    ]);
  };
  return { scene, scroller, scrollTo };
}

test("a windowed grid's scroll restyles the rows it turns over, and stays exact", () => {
  const { scene, scroller, scrollTo } = windowedGrid();
  const state = { width: 640, hovered: new Set<WidgetId>(), scroll: new Map() };
  // The renderer's shape: the offsets apart from the other inputs.
  const env = (): SceneLayoutEnvironment => ({
    ...environment(state),
    changes: {
      unrested: state.hovered,
      measuredOutside: new Set(state.scroll.keys()),
      inputs: [],
    },
  });
  const layout = new SceneLayout();
  try {
    layout.flush(scene, env());
    let top = 0;
    for (let step = 0; step < 40; step++) {
      const next = top + 48;
      scrollTo(next, top);
      top = next;
      state.scroll.set(scroller.id, { left: 0, top });
      layout.flush(scene, env());
      // The spacer, its tiles' sibling order, and the rows that turned over
      // (a frame, its tile and the tile's text), never the whole grid.
      expect(layout.lastFlushVisited).toBeLessThan(scene.size / 2);
      // A new frame's tile places in px: it needs no second pass to read
      // the frame's size.
      expect(layout.lastFlushPasses).toBe(1);
      if (step % 8 === 7) {
        const fresh = new SceneLayout();
        try {
          fresh.flush(scene, env());
          expect({ step, differ: differences(scene, layout, fresh) }).toEqual({
            step,
            differ: [],
          });
        } finally {
          fresh.dispose();
        }
      }
    }
  } finally {
    layout.dispose();
  }
});

test("a growing sibling that joins a hugging row changes its other grower's basis", () => {
  // A menu's row: a column as wide as its widest row, each row stretched
  // across it. Its only growing child takes its content as its basis; with
  // two, the zero bases split the row. The child that stays reads its new
  // sibling, so the sparse pass must visit it.
  const label = new Text("A long menu label").grow();
  const hint = new Text("Ctrl+K");
  const row = new Box().flexRow().children([label, hint]);
  const column = new Box().flexCol().child(row);
  const menu = new Box().absolute().left(10).top(10).child(column);
  const scene = new RetainedScene(new Box().w(640).h(480).relative().child(menu).snapshot());
  const state = { width: 640, hovered: new Set<WidgetId>(), scroll: new Map() };
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment(state));
    const exact = (name: string) => {
      const fresh = new SceneLayout();
      try {
        fresh.flush(scene, environment(state));
        expect({ name, differ: differences(scene, layout, fresh) }).toEqual({ name, differ: [] });
      } finally {
        fresh.dispose();
      }
    };
    // The hint starts to grow: the label is no longer the only grower.
    scene.apply([
      { type: "layout", id: hint.id, changes: { grow: 1, basis: { unit: "px", value: 0 } } },
    ]);
    layout.flush(scene, environment(state));
    exact("sibling grows");
    scene.apply([{ type: "layout", id: hint.id, changes: { grow: 0, basis: { unit: "auto" } } }]);
    layout.flush(scene, environment(state));
    exact("sibling stops growing");
    const second = new Text("More").grow();
    scene.apply([
      {
        type: "children",
        id: row.id,
        children: [label.snapshot(), second.snapshot(), hint.snapshot()],
      },
    ]);
    layout.flush(scene, environment(state));
    exact("a grower joins");
  } finally {
    layout.dispose();
  }
});

/** A window with inline runs, a float, an image, nested scrollers, a
 *  released owner and a hidden subtree, laid out after every kind of change
 *  and mixes of them. With a `flow` container no flush may skip a node;
 *  without one, most flushes visit only what changed (#2014). */
function mixedWindow(withFlow: boolean) {
  const inlineRuns = [new Text("one ").style("inline"), new Text("two three").style("inline")];
  const paragraph = new Box().children(inlineRuns);
  const float = new Box().w(40).h(40).floatSide("left");
  const flow = (withFlow ? new Box().textFlow() : new Box().flexCol()).children([
    float,
    new Text("Text that wraps beside a float."),
  ]);
  const image = new Image().w(48);
  const innerRows = Array.from({ length: 8 }, (_, i) => new Text(`inner ${String(i)}`));
  const inner = new Box().h(60).scrollY().children(innerRows);
  const buttons = Array.from({ length: 6 }, (_, i) =>
    new Box()
      .p(4)
      .hover(new Style().background(Color.accent, 0.2))
      .child(new Text(`B${String(i)}`)),
  );
  const row = new Box().flexRow().children(buttons);
  // Lengths that resolve against the containing block — a calculation the
  // layout resolves itself, a percentage and a fill Yoga resolves — inside a
  // container whose width changes, beside one that reads nothing.
  const sizedChildren = [
    new Box().w(calculatedLength(percent(50), "subtract", { unit: "px", value: 10 })).h(10),
    new Box().w(percent(30)).h(10),
    new Box().w(fillLength()).h(percent(50)),
    new Text("fixed").w(40),
  ];
  const sized = new Box().w(200).h(40).flexRow().wrap().children(sizedChildren);
  // A child that wanders between an owner that leaves the tree and comes
  // back, and a subtree that is hidden and shown.
  const wanderer = new Box().w(30).h(12).child(new Text("w"));
  const holder = new Box().w(60).h(20).child(wanderer);
  const den = new Box().w(60).h(20);
  const shelter = new Box().hidden(true).child(den);
  const outer = new Box()
    .flexCol()
    .grow()
    .scrollY()
    .children([paragraph, flow, image, inner, row, sized, holder, shelter]);
  const window = new Window({ frame: { name: "Mixed", width: 360, height: 300 } }).child(outer);
  const scene = new RetainedScene(frameOf(window).snapshot());
  const state = {
    width: 640,
    hovered: new Set<WidgetId>(),
    scroll: new Map<WidgetId, { left: number; top: number }>(),
    image: { width: 120, height: 80 },
    typography: 14,
    active: true,
    glyphWidth: 0.5,
  };
  // Most flushes say what changed (and may visit only that); some do not,
  // so a full flush follows a sparse one and the other way round.
  let told = true;
  const env = (): SceneLayoutEnvironment => ({
    ...environment(state),
    changes: told
      ? {
          unrested: state.hovered,
          measuredOutside: new Set([...state.scroll.keys(), image.id]),
          inputs: [[...state.scroll], state.image],
        }
      : undefined,
    typography: { family: "ui", size: state.typography },
    frameActive: state.active,
    measureText: (text, style, width) => ({
      width: Math.min(width ?? Infinity, text.length * Number(style.size) * state.glyphWidth),
      height: Number(style.size),
    }),
    imageSize: (id) => (id === image.id ? state.image : undefined),
    inlineParagraph: (value, style, width, _styled, ranges) => ({
      height: Number(style.size),
      ranges: ranges.map(({ start, end }) => [
        {
          left: Math.min(width, start * Number(style.size) * state.glyphWidth),
          top: 0,
          width: (end - start) * Number(style.size) * state.glyphWidth,
          height: Number(style.size),
        },
      ]),
      placeholders: [],
    }),
  });
  // An integer-safe LCG: Math.imul keeps the product exact, so the low bits
  // `% n` reads are real (a float product lost them, and four kinds never ran).
  let seed = 7;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % n;
  };
  const other = (n: number, current: number) => (current + 1 + random(n - 1)) % n;
  const layout = new SceneLayout();
  // Snapshots of what the scene holds now (the widgets themselves never move).
  const held = (id: WidgetId): RenderSnapshot => {
    const node = scene.get(id);
    return { id, kind: node.kind, state: node.state, children: node.children.map(held) };
  };
  const rowChildren = () => scene.get(row.id).children;
  // Every kind changes what it touches, and says so.
  const kinds: Array<[string, () => boolean]> = [
    [
      "hover",
      () => {
        const current = buttons.findIndex((b) => state.hovered.has(b.id));
        state.hovered = new Set([buttons[other(buttons.length, Math.max(0, current))].id]);
        return true;
      },
    ],
    [
      "unhover",
      () => {
        const had = state.hovered.size > 0;
        state.hovered = had ? new Set() : new Set([buttons[0].id]);
        return true;
      },
    ],
    [
      "outer scroll",
      () => {
        const top = state.scroll.get(outer.id)?.top ?? 0;
        state.scroll.set(outer.id, { left: 0, top: (top + 1 + random(80)) % 81 });
        return true;
      },
    ],
    [
      "inner scroll",
      () => {
        const top = state.scroll.get(inner.id)?.top ?? 0;
        state.scroll.set(inner.id, { left: 0, top: (top + 1 + random(60)) % 61 });
        return true;
      },
    ],
    ["host resize", () => ((state.width = state.width === 640 ? 500 : 640), true)],
    [
      "image size",
      () => (
        (state.image = { width: state.image.width + 1 + random(40), height: 40 + random(60) }),
        true
      ),
    ],
    [
      "inline text",
      () => {
        const before = scene.revision;
        scene.apply([
          {
            type: "content",
            id: inlineRuns[1].id,
            changes: { text: `two ${"x".repeat(1 + random(20))} ${String(scene.revision)}` },
          },
        ]);
        return scene.revision !== before;
      },
    ],
    [
      "float height",
      () => {
        const before = scene.revision;
        const height = scene.get(float.id).state.layout.height;
        const value = height?.unit === "px" ? height.value : 40;
        scene.apply([
          {
            type: "layout",
            id: float.id,
            changes: { height: { unit: "px", value: 20 + ((value - 20 + 1 + random(59)) % 60) } },
          },
        ]);
        return scene.revision !== before;
      },
    ],
    [
      "inherited typography",
      () => {
        const before = scene.revision;
        const size = scene.get(outer.id).state.paint.typography?.size;
        scene.apply([
          {
            type: "paint",
            id: outer.id,
            changes: { typography: { family: "ui", size: size === 18 ? 13 : 18 } },
          },
        ]);
        return scene.revision !== before;
      },
    ],
    [
      "inherited colour",
      () => {
        const before = scene.revision;
        const foreground = scene.get(outer.id).state.paint.foreground;
        scene.apply([
          {
            type: "paint",
            id: outer.id,
            changes: {
              foreground: plainEqual(foreground, { token: "accent" })
                ? { token: "foreground" }
                : { token: "accent" },
            },
          },
        ]);
        return scene.revision !== before;
      },
    ],
    [
      "inner rows",
      () => {
        const before = scene.revision;
        const count = scene.get(inner.id).children.length;
        scene.apply([
          {
            type: "children",
            id: inner.id,
            children: innerRows
              .slice(0, 2 + ((count - 2 + 1 + random(5)) % 6))
              .map((r) => r.snapshot()),
          },
        ]);
        return scene.revision !== before;
      },
    ],
    [
      "release and return",
      () => {
        // The owner leaves the tree with whatever it holds, or comes back.
        const before = scene.revision;
        const children = scene.get(outer.id).children;
        if (children.includes(holder.id))
          scene.apply([{ type: "release", id: holder.id, preserve: true }]);
        else
          scene.apply([
            { type: "children", id: outer.id, children: [...children.map(held), held(holder.id)] },
          ]);
        return scene.revision !== before;
      },
    ],
    [
      "wander",
      () => {
        // To the other owner, out of its current one (detached or not):
        // into the hidden subtree, or back to the owner that may be gone.
        const before = scene.revision;
        const to = scene.get(wanderer.id).parent === den.id ? holder : den;
        scene.apply([
          {
            type: "children",
            id: to.id,
            children: [...scene.get(to.id).children.map(held), held(wanderer.id)],
          },
        ]);
        return scene.revision !== before;
      },
    ],
    [
      "shelter",
      () => {
        const before = scene.revision;
        scene.apply([
          {
            type: "layout",
            id: shelter.id,
            changes: { hidden: !scene.get(shelter.id).state.layout.hidden },
          },
        ]);
        return scene.revision !== before;
      },
    ],
    [
      "container width",
      () => {
        const before = scene.revision;
        const width = scene.get(sized.id).state.layout.width;
        const value = width?.unit === "px" ? width.value : 200;
        scene.apply([
          {
            type: "layout",
            id: sized.id,
            changes: {
              width: { unit: "px", value: 120 + ((value - 120 + 1 + random(140)) % 160) },
            },
          },
        ]);
        return scene.revision !== before;
      },
    ],
    [
      "filter",
      () => {
        // The kernel's filter: a children patch that re-sends every button it
        // keeps (fresh snapshots of unchanged widgets) and drops the rest.
        const before = scene.revision;
        const kept = buttons.slice(0, 5).filter(() => random(3) > 0);
        if (!kept.length) kept.push(buttons[random(5)]);
        if (rowChildren().includes(buttons[5].id)) kept.push(buttons[5]);
        scene.apply([{ type: "children", id: row.id, children: kept.map((b) => b.snapshot()) }]);
        return scene.revision !== before;
      },
    ],
    [
      "reorder",
      () => {
        const before = scene.revision;
        const snapshots = [...rowChildren()].reverse().map(held);
        scene.apply([{ type: "children", id: row.id, children: snapshots }]);
        return scene.revision !== before;
      },
    ],
    [
      "reparent",
      () => {
        const before = scene.revision;
        const moving = buttons[5];
        const inRow = rowChildren().includes(moving.id);
        const without = (ids: readonly WidgetId[]) => ids.filter((id) => id !== moving.id);
        // Out of its parent first (it stays in the scene, detached), then in
        // at the other: the kernel's reparent, as two patches.
        const [from, to] = inRow ? [row.id, outer.id] : [outer.id, row.id];
        const childrenOf = (id: WidgetId) => scene.get(id).children;
        scene.apply([
          { type: "children", id: from, children: without(childrenOf(from)).map(held) },
        ]);
        scene.apply([
          { type: "children", id: to, children: [...childrenOf(to).map(held), held(moving.id)] },
        ]);
        return scene.revision !== before;
      },
    ],
    [
      "environment typography",
      () => ((state.typography = state.typography === 14 ? 16 : 14), true),
    ],
    ["frame active", () => ((state.active = !state.active), true)],
    [
      "font invalidation",
      () => {
        // The faces changed: the measurer answers differently and says so.
        state.glyphWidth = state.glyphWidth === 0.5 ? 0.6 : 0.5;
        layout.invalidateTextMeasurements();
        return true;
      },
    ],
  ];
  const ran = new Map<string, number>();
  let reused = 0,
    mixed = 0,
    sparse = 0;
  try {
    layout.flush(scene, env());
    let deltaSteps = 0;
    for (let step = 0; step < 320; step++) {
      const beforeNodeRev = layout.nodeRevision;
      const beforeScrollFree = new Map<WidgetId, ReturnType<SceneLayout["scrollFree"]>>();
      scene.walk((node) => {
        if (layout.has(node.id)) beforeScrollFree.set(node.id, layout.scrollFree(node.id));
      });
      // Every kind once, in order, then at random: one kind a flush, or two
      // to four together (structural and style changes in one flush).
      const count = step < kinds.length || random(3) > 0 ? 1 : 2 + random(3);
      const names: string[] = [];
      for (let i = 0; i < count; i++) {
        const [name, change] = required(
          kinds[step < kinds.length ? step : random(kinds.length)],
          "expected randomized scene-layout change",
        );
        expect({ name, changed: change() }).toEqual({ name, changed: true });
        ran.set(name, (ran.get(name) ?? 0) + 1);
        names.push(name);
      }
      const name = names.join(" + ");
      if (count > 1) mixed++;
      told = random(5) > 0;
      layout.flush(scene, env());
      const reported = layout.changesSince(beforeNodeRev);
      if (reported !== null) {
        deltaSteps++;
        const missed: WidgetId[] = [];
        scene.walk((node) => {
          const after = layout.has(node.id) ? layout.scrollFree(node.id) : undefined;
          if (after !== beforeScrollFree.get(node.id) && !reported.has(node.id))
            missed.push(node.id);
        });
        for (const id of beforeScrollFree.keys())
          if (!layout.has(id) && !reported.has(id)) missed.push(id);
        expect({ step, name, missed }).toEqual({ step, name, missed: [] });
      }
      // Against the nodes laid out, not the scene (which keeps released
      // ones): a full pass visits every attached node.
      let attached = 0;
      scene.walk(() => attached++);
      if (layout.lastFlushStyled < attached) reused++;
      if (layout.lastFlushVisited < attached) sparse++;
      const fresh = new SceneLayout();
      try {
        fresh.flush(scene, env());
        expect({ step, name, differ: differences(scene, layout, fresh) }).toEqual({
          step,
          name,
          differ: [],
        });
      } finally {
        fresh.dispose();
      }
    }
    for (const [name] of kinds)
      expect({ name, ran: (ran.get(name) ?? 0) >= 5 }).toEqual({ name, ran: true });
    // Not vacuous: most steps reused most styles, many mixed kinds, and
    // without a flow container most flushes visited only what changed.
    expect(reused).toBeGreaterThan(160);
    expect(mixed).toBeGreaterThan(60);
    if (withFlow) expect(sparse).toBe(0);
    else {
      expect(sparse).toBeGreaterThan(60);
      expect(deltaSteps).toBeGreaterThan(60);
    }
    return sparse;
  } finally {
    layout.dispose();
  }
}

test("a window with a flow container stays exact under every kind of change", () => {
  mixedWindow(true);
});

test("a window without one visits only what changed, and stays exact under every kind of change", () => {
  const sparse = mixedWindow(false);
  console.log(`[scene-layout-incremental] sparse flushes: ${String(sparse)} of 320`);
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
    // calculated percentage width reads from the previous pass: a second pass.
    .hover(new Style().background(Color.hex("#ff0000")).border(Color.hex("#000000"), 6))
    .motion(["background"], 200, "linear")
    .child(new Box().w(calculatedLength(percent(50), "subtract", { unit: "px", value: 2 })).h(10));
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

test("a retained child moved out of a released owner into a hidden subtree lays out finite", () => {
  // The kernel's batches, applied as they come: `a` leaves the tree with its
  // child, then the child moves into a hidden subtree. A released owner kept
  // its Yoga child, which then had two owners and laid out as NaN (#2014).
  const child = new Box().w(40).h(20).child(new Text("abc"));
  const a = new Box().w(100).h(100).child(child);
  const b = new Box().w(100).h(100);
  const hidden = new Box().hidden(true).child(b);
  const root = new Box().w(400).h(400).flexRow().children([a, hidden]);
  const renderer = new RecordingRenderer();
  const mounted = root.mount(renderer, "test");
  const scene = new RetainedScene(root.snapshot());
  const state = { width: 640, hovered: new Set<WidgetId>(), scroll: new Map() };
  const layout = new SceneLayout();
  const step = () => {
    root.flush();
    for (const patches of renderer.batches.splice(0)) scene.apply(patches);
    layout.flush(scene, environment(state));
    const fresh = new SceneLayout();
    try {
      fresh.flush(scene, environment(state));
      const attached: WidgetId[] = [];
      scene.walk((node) => attached.push(node.id));
      for (const id of attached)
        expect({ id, rect: layout.get(id).rect }).toEqual({ id, rect: fresh.get(id).rect });
    } finally {
      fresh.dispose();
    }
  };
  try {
    step();
    root.remove(a);
    step();
    b.child(child);
    step();
    expect(layout.get(child.id).rect).toMatchObject({ width: 0, height: 0 });
    // Back out of the hidden subtree into a visible owner: laid out again.
    root.child(child);
    step();
    expect(layout.get(child.id).rect).toMatchObject({ width: 40, height: 20 });
  } finally {
    layout.dispose();
    mounted.unmount();
  }
});

test("nested inline intrinsic sizing tracks a distant ancestor through constrained and content widths", () => {
  const first = new Text("Ready").style("inline");
  const second = new Text(" · 12 items").style("inline");
  const group = new Text().style("inline").children([first, second]);
  const paragraph = new Box().child(group);
  const inner = new Box().child(paragraph);
  const middle = new Box().child(inner);
  const ancestor = new Box().flexCol().child(middle);
  const root = new Box().w(400).h(200).flexRow().child(ancestor);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  const state = { width: 400, hovered: new Set<WidgetId>(), scroll: new Map() };
  const env: SceneLayoutEnvironment = {
    ...environment(state),
    inlineParagraph: (_value, _style, _width, _styled, ranges) => ({
      height: 14,
      ranges: ranges.map(({ start, end }) => [
        { left: start * 7, top: 0, width: (end - start) * 7, height: 14 },
      ]),
      placeholders: [],
    }),
  };
  const snapshot = (id: WidgetId): RenderSnapshot => {
    const node = scene.get(id);
    return { id, kind: node.kind, state: node.state, children: node.children.map(snapshot) };
  };
  try {
    for (const width of [undefined, 220, undefined, 180, undefined]) {
      scene.apply([
        {
          type: "layout",
          id: ancestor.id,
          changes: { width: width === undefined ? undefined : { unit: "px", value: width } },
        },
      ]);
      layout.flush(scene, env);
      const fresh = new SceneLayout();
      const copy = new RetainedScene(snapshot(scene.rootId));
      try {
        fresh.flush(copy, env);
        expect(differences(scene, layout, fresh)).toEqual([]);
        expect(layout.get(paragraph.id).rect.width).toBeGreaterThan(0);
        expect(Boolean(layout.get(paragraph.id).inlineParagraph)).toBe(width !== undefined);
      } finally {
        fresh.dispose();
        copy.dispose();
      }
    }
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("changesSince reports in-place node updates and removals, and returns null after a full pass", () => {
  const a = new Box().w(80).h(20);
  const b = new Box().w(80).h(20);
  const c = new Box().w(80).h(20);
  const root = new Box().w(300).h(200).flexCol().children([a, b, c]);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  const state = { width: 300, hovered: new Set<WidgetId>(), scroll: new Map() };
  try {
    layout.flush(scene, environment(state));
    const rev0 = layout.nodeRevision;
    expect(layout.changesSince(rev0)?.size).toBe(0);

    // Restyle only `b` (paint-only change): in-place pass reports `b` without touching `a` or `c`.
    scene.apply([{ type: "paint", id: b.id, changes: { background: Color.hex("#ff0000") } }]);
    layout.flush(scene, environment(state));
    const afterPaint = layout.changesSince(rev0);
    expect(afterPaint).not.toBeNull();
    expect(afterPaint?.has(b.id)).toBe(true);
    expect(afterPaint?.has(a.id)).toBe(false);
    expect(afterPaint?.has(c.id)).toBe(false);

    // Remove `c`: in-place pass reports `c` (left) in the combined delta from `rev0`.
    const rev1 = layout.nodeRevision;
    scene.apply([{ type: "dispose", id: c.id }]);
    layout.flush(scene, environment(state));
    const afterDispose = layout.changesSince(rev1);
    expect(afterDispose).not.toBeNull();
    expect(afterDispose?.has(c.id)).toBe(true);
    const combined = layout.changesSince(rev0);
    expect(combined?.has(b.id)).toBe(true);
    expect(combined?.has(c.id)).toBe(true);

    // Changing the viewport width triggers a full pass: `changesSince` returns null.
    const rev2 = layout.nodeRevision;
    state.width = 400;
    layout.flush(scene, environment(state));
    expect(layout.changesSince(rev2)).toBeNull();
    expect(layout.changesSince(rev0)).toBeNull();
  } finally {
    layout.dispose();
    scene.dispose();
  }
});
