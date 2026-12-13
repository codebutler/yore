import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { signal, computed, effect } from "../../../std/signal.ts";
import { TileGrid } from "./tile-grid.ts";
import type { Widget } from "./widget.ts";

const keys = (count: number) => Array.from({ length: count }, (_, i) => String(i));

/** A render builds two rows of prefetch; the rest follow a task apart. */
const prefetched = async () => {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 45));
};

test("TileGrid realizes all visible subpixel rows and reveals the correct model index", () => {
  const made = new Map<string, Widget>();
  const grid = new TileGrid()
    .tileSize(32, 0.5)
    .tileGap(0)
    .tileInset(0)
    .overscan(0)
    .onTileNeeded((id, tile) => made.set(id, tile))
    .keys(keys(1000));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "subpixel-tiles");
  try {
    renderer.emit({ type: "resize", id: grid.id, width: 32, height: 100 });
    const spacer = grid.childNodes[0];
    expect(grid.columnCount()).toBe(1);
    // Room for a row more than the viewport: the row a scroll would show
    // next is already there, so the window's two ends turn over together.
    expect(spacer.childNodes).toHaveLength(201);
    expect(made.get("199")?.lifecycle).toBe("mounted");
    expect(widgetKernel(spacer).state.layout.height).toEqual({ unit: "px", value: 500 });
    renderer.emit({ type: "scroll", id: grid.id, top: 50.25, left: 0, width: 32, height: 500 });
    expect(spacer.childNodes).toHaveLength(201); // Partial rows at both edges.
    expect(made.get("99")?.lifecycle).toBe("disposed");
    expect(made.get("100")?.lifecycle).toBe("mounted");
    expect(made.get("300")?.lifecycle).toBe("mounted");
    expect(grid.revealIndex(999)).toBe(true);
    expect(made.get("999")?.lifecycle).toBe("mounted");
    expect(spacer.childNodes).toHaveLength(200);
  } finally {
    mounted.dispose();
  }
});

test("TileGrid scroll does not repatch retained geometry, but resize and size repair do", async () => {
  const grid = new TileGrid().overscan(36).keys(keys(1000));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "tile-placement");
  renderer.emit({ type: "resize", id: grid.id, width: 320, height: 200 });
  const spacer = grid.childNodes[0];
  const retained = spacer.childNodes[24];
  const content = retained.childNodes[0] as Widget;
  mounted.flush();
  renderer.batches.length = 0;
  renderer.emit({ type: "scroll", id: grid.id, top: 80, left: 0, width: 320, height: 4500 });
  expect(retained.lifecycle).toBe("mounted");
  expect(
    renderer.batches
      .flat()
      .filter(
        (patch) => patch.type === "layout" && (patch.id === retained.id || patch.id === content.id),
      ),
  ).toHaveLength(0);

  // Repeat the same viewport: no structural or placement work remains.
  await prefetched();
  mounted.flush();
  renderer.batches.length = 0;
  renderer.emit({ type: "scroll", id: grid.id, top: 80, left: 0, width: 320, height: 4500 });
  expect(renderer.batches.flat()).toHaveLength(0);

  renderer.emit({ type: "resize", id: grid.id, width: 156, height: 200 });
  mounted.flush();
  expect(grid.columnCount()).toBe(4);
  expect(widgetKernel(retained).state.layout.top).toEqual({ unit: "px", value: 224 });
  grid.tileSize(30, 28);
  mounted.flush();
  expect(widgetKernel(retained).state.layout.width).toEqual({ unit: "px", value: 30 });
  expect(widgetKernel(content).state.layout.height).toEqual({ unit: "px", value: 28 });
  content.wFull().h(99);
  renderer.emit({ type: "scroll", id: grid.id, top: 80, left: 0, width: 320, height: 4500 });
  expect(widgetKernel(content).state.layout.width).toEqual({ unit: "px", value: 30 });
  expect(widgetKernel(content).state.layout.height).toEqual({ unit: "px", value: 28 });
  mounted.dispose();
});

test("TileGrid bounds realization, retains overlapping content and reveals model keys", () => {
  const made = new Map<string, Widget>();
  const grid = new TileGrid()
    .overscan(36)
    .onTileNeeded((id, tile) => made.set(id, tile))
    .keys(keys(100_000));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "tile-window");
  renderer.emit({ type: "resize", id: grid.id, width: 320, height: 200 });
  expect(grid.columnCount()).toBe(8);
  expect(made.size).toBeLessThanOrEqual(8 * 8);
  const first = requiredFixtureValue(
    made.get("0"),
    'TileGrid bounds realization, retains overlapping content and reveals model keys requires made.get("0")',
  );
  const overlap = requiredFixtureValue(
    made.get("24"),
    'TileGrid bounds realization, retains overlapping content and reveals model keys requires made.get("24")',
  );
  renderer.emit({ type: "scroll", id: grid.id, top: 80, left: 0, width: 320, height: 450012 });
  expect(made.get("24")).toBe(overlap);
  expect(overlap.lifecycle).toBe("mounted");
  expect(first.lifecycle).toBe("disposed");
  expect(grid.reveal("99999")).toBe(true);
  expect(made.get("99999")?.lifecycle).toBe("mounted");
  expect(grid.revealIndex(-1)).toBe(false);
  expect(grid.revealIndex(100_000)).toBe(false);
  expect(grid.revealIndex(2.5)).toBe(false);
  expect(grid.reveal("missing")).toBe(false);
  grid.keys([]);
  expect(made.get("99999")?.lifecycle).toBe("disposed");
  expect(grid.childNodes[0].childNodes).toHaveLength(0);
  mounted.dispose();
});

test("TileGrid fixed geometry uses client width and exact fit boundaries", () => {
  const grid = new TileGrid().overscan(0).keys(keys(100));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "tile-geometry");
  const spacer = grid.childNodes[0];
  for (const [width, columns] of [
    [119, 2],
    [120, 3],
    [121, 3],
    [156, 4],
  ]) {
    renderer.emit({ type: "resize", id: spacer.id, width: width, height: 1000 });
    expect(grid.columnCount()).toBe(columns);
    const frames = spacer.childNodes;
    expect(widgetKernel(frames[0]).state.layout.left).toEqual({ unit: "px", value: 8 });
    expect(widgetKernel(frames[columns]).state.layout.top).toEqual({ unit: "px", value: 44 });
    expect(widgetKernel(frames[columns - 1]).state.layout.left).toEqual({
      unit: "px",
      value: 8 + (columns - 1) * 36,
    });
    expect(widgetKernel(spacer).state.layout.height).toEqual({
      unit: "px",
      value: 12 + Math.ceil(100 / columns) * 36,
    });
  }
  expect(() => grid.keys(["duplicate", "duplicate"])).toThrow("duplicate");
  expect(grid.reveal("99")).toBe(true);
  for (const value of [-1, Infinity, NaN]) expect(() => grid.overscan(value)).toThrow();
  expect(() => grid.tileSize(0, 32)).toThrow();
  mounted.dispose();
});

test("TileGrid requests viewport resources before overscan after a distant scroll", async () => {
  const made: string[] = [];
  const grid = new TileGrid().onTileNeeded((id) => made.push(id)).keys(keys(100_000));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "tile-priority");
  made.length = 0;
  renderer.emit({ type: "scroll", id: grid.id, top: 3600, left: 0, width: 320, height: 450012 });
  expect(made[0]).toBe("792");
  // The jump's own turn builds what it shows and two rows of prefetch.
  expect(made).not.toContain("752");
  expect(made.length).toBeLessThan(15 * 8);
  await prefetched();
  const overscan = made.indexOf("752");
  expect(overscan).toBeGreaterThan(made.indexOf("840"));
  mounted.dispose();
});

test("TileGrid retains a partially visible row after its inset with no overscan", () => {
  const made = new Map<string, Widget>();
  const grid = new TileGrid()
    .overscan(0)
    .onTileNeeded((id, tile) => made.set(id, tile))
    .keys(keys(1000));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "tile-inset");
  const first = requiredFixtureValue(
    made.get("0"),
    'TileGrid retains a partially visible row after its inset with no overscan requires made.get("0")',
  );
  renderer.emit({ type: "scroll", id: grid.id, top: 37, left: 0, width: 320, height: 5000 });
  expect(first.lifecycle).toBe("mounted"); // Row zero ends at 8 + 32 = 40.
  renderer.emit({ type: "scroll", id: grid.id, top: 44, left: 0, width: 320, height: 5000 });
  expect(first.lifecycle).toBe("disposed");
  mounted.dispose();
});

test("TileGrid owns reactive tile scopes across model changes and disposes old bindings", () => {
  const items = signal(["a", "b"]);
  const selected = signal("a");
  const made = new Map<string, Widget>();
  const grid = new TileGrid().onTileNeeded((id, tile) => {
    tile.bindSelected(computed(() => selected.get() === id));
    made.set(id, tile);
  });
  const stop = effect(() => grid.keys(items.get()));
  const old = requiredFixtureValue(
    made.get("a"),
    'TileGrid owns reactive tile scopes across model changes and disposes old bindings requires made.get("a")',
  );
  items.set(["c", "d"]);
  selected.set("d");
  expect(
    widgetKernel(
      requiredFixtureValue(
        made.get("d"),
        'TileGrid owns reactive tile scopes across model changes and disposes old bindings requires made.get("d")',
      ),
    ).state.semantics.selected,
  ).toBe(true);
  expect(old.lifecycle).toBe("disposed");
  stop();
  // The caller's effect ending does not destroy content retained by the grid.
  selected.set("c");
  expect(
    widgetKernel(
      requiredFixtureValue(
        made.get("c"),
        'TileGrid owns reactive tile scopes across model changes and disposes old bindings requires made.get("c")',
      ),
    ).state.semantics.selected,
  ).toBe(true);
  grid.dispose();
});

test("TileGrid prefetches further ahead of a fast scroll, in its direction, and eases off", async () => {
  // 32 px tiles with no gap: rows are 32 px apart; a 320 px viewport.
  const grid = new TileGrid().tileSize(32, 32).tileGap(0).tileInset(0).overscan(64);
  grid.keys(keys(4000));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "tile-lead");
  const rows = () => {
    const tops = grid.childNodes[0].childNodes.map(
      (frame) => (widgetKernel(frame).state.layout.top as { value: number }).value / 32,
    );
    return { first: Math.min(...tops), last: Math.max(...tops) };
  };
  const scroll = (top: number) => {
    renderer.emit({ type: "scroll", id: grid.id, top, left: 0, width: 32, height: 128000 });
  };
  try {
    renderer.emit({ type: "resize", id: grid.id, width: 32, height: 320 });
    // A step of 16 px reaches 64 px in four steps: inside the overscan.
    scroll(16);
    scroll(32);
    await prefetched();
    // Rows 1-10 are visible (and room for 11, a partial row at any offset),
    // with the overscan's two rows each side.
    expect(rows()).toEqual({ first: 0, last: 13 });
    // A step of 128 px reaches 512 px: 448 px past the overscan, capped at
    // the viewport (320 px, 10 rows), after the visible rows only.
    scroll(160);
    await prefetched();
    expect(rows()).toEqual({ first: 3, last: 27 });
    // A slower step eases the lead off by a quarter (240 px, 8 rows).
    scroll(176);
    await prefetched();
    expect(rows()).toEqual({ first: 3, last: 25 });
    // Reversing puts the lead before the visible rows.
    scroll(48);
    await prefetched();
    expect(rows()).toEqual({ first: 0, last: 13 });
    // No overscan, no lead.
    grid.overscan(0);
    scroll(2048);
    expect(rows()).toEqual({ first: 64, last: 74 });
  } finally {
    mounted.dispose();
  }
});

test("TileGrid turns rows over once a row as it scrolls, not twice", async () => {
  // 32 px tiles 4 px apart: rows 36 px apart; steps of 12 px, a third of a
  // row, inside the overscan (no lead). A 310 px viewport shows 9 or 10 rows
  // by offset.
  const grid = new TileGrid().tileSize(32, 32).tileGap(4).tileInset(0).overscan(72);
  grid.keys(keys(4000));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "tile-turnover");
  try {
    renderer.emit({ type: "resize", id: grid.id, width: 32, height: 310 });
    const realized = () => grid.childNodes[0].childNodes.map((frame) => frame.id).join();
    await prefetched();
    let before = realized();
    let turnovers = 0;
    for (let step = 1; step <= 90; step++) {
      renderer.emit({
        type: "scroll",
        id: grid.id,
        top: step * 12,
        left: 0,
        width: 32,
        height: 144000,
      });
      const now = realized();
      if (now !== before) turnovers++;
      before = now;
    }
    // 90 steps cross 30 rows: one turnover each (the window's start and end
    // move in the same step), where they were two.
    expect(turnovers).toBe(30);
  } finally {
    mounted.dispose();
  }
});

test("TileGrid retires the tiles a jump left behind a few rows at a time", async () => {
  // One column of 32 px rows, a 320 px viewport, two rows of overscan.
  const grid = new TileGrid().tileSize(32, 32).tileGap(0).tileInset(0).overscan(64);
  grid.keys(keys(4000));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "tile-retire");
  const tops = () =>
    grid.childNodes[0].childNodes.map(
      (frame) => (widgetKernel(frame).state.layout.top as { value: number }).value / 32,
    );
  try {
    renderer.emit({ type: "resize", id: grid.id, width: 32, height: 320 });
    await prefetched();
    const before = tops().length;
    // A jump of ten viewports: every tile leaves. Four rows go at once, the
    // rows now in view are built, and the rest wait out of view.
    renderer.emit({ type: "scroll", id: grid.id, top: 3200, left: 0, width: 32, height: 128000 });
    const after = tops();
    expect(after.filter((row) => row < 90)).toHaveLength(before - 4);
    for (let row = 100; row <= 109; row++) expect(after).toContain(row);
    await prefetched();
    expect(Math.min(...tops())).toBeGreaterThanOrEqual(98);
  } finally {
    mounted.dispose();
  }
});

test("fixed-height TileGrid frames register no resize observers and place tiles before attach", () => {
  const grid = new TileGrid().tileSize(32, 32).tileGap(4).tileInset(8).overscan(36).keys(keys(500));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "tile-batch");
  try {
    renderer.emit({ type: "resize", id: grid.id, width: 320, height: 200 });
    mounted.flush();
    const spacer = grid.childNodes[0];
    expect(spacer.childNodes.length).toBeGreaterThan(0);
    for (const frame of spacer.childNodes)
      expect(widgetKernel(frame).state.interactions.resize).toBeUndefined();
    renderer.batches.length = 0;
    renderer.emit({ type: "scroll", id: grid.id, top: 72, left: 0, width: 320, height: 4500 });
    mounted.flush();
    const patches = renderer.batches.flat();
    // Newly created tile frames are positioned before attachment, so the batch
    // carries a single children update on the spacer and no post-attach layout
    // patches for those frames.
    const childrenPatches = patches.filter((p) => p.type === "children" && p.id === spacer.id);
    expect(childrenPatches).toHaveLength(1);
    const frameIds = new Set(spacer.childNodes.map((child) => child.id));
    expect(patches.filter((p) => p.type === "layout" && frameIds.has(p.id))).toHaveLength(0);
  } finally {
    mounted.dispose();
  }
});
