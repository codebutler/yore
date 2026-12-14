import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { recordingEnvironment } from "../../test-environment.ts";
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

test("TileGrid.onTileRecycle reuses leaving tile frames without child-list or create/dispose churn", async () => {
  const needed: string[] = [];
  const recycled: { id: string; tile: Widget }[] = [];
  const binding = new Map<Widget, string>();
  const byId = new Map<string, Widget>();
  const bind = (id: string, tile: Widget) => {
    const prev = binding.get(tile);
    if (prev !== undefined && byId.get(prev) === tile) byId.delete(prev);
    binding.set(tile, id);
    byId.set(id, tile);
  };
  const grid = new TileGrid()
    .tileSize(32, 32)
    .tileGap(0)
    .tileInset(0)
    .overscan(128)
    .onTileNeeded((id, tile) => {
      needed.push(id);
      bind(id, tile);
    })
    .onTileRecycle((id, tile) => {
      recycled.push({ id, tile });
      bind(id, tile);
    });
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "tile-recycle");
  try {
    // 1 column × 10 visible rows (320 px) + 1 partial row + 4 overscan rows each side.
    renderer.emit({ type: "resize", id: grid.id, width: 32, height: 320 });
    grid.keys(keys(1000));
    await prefetched();
    mounted.flush();
    const spacer = grid.childNodes[0];
    const initialNeeded = needed.length;
    const initialFrames = new Set(spacer.childNodes);
    const tile0 = requiredFixtureValue(byId.get("0"), "expected tile 0");
    const tile1 = requiredFixtureValue(byId.get("1"), "expected tile 1");

    // Warm up the leading overscan (rows 0..3 stay in overscan until row 4 leaves at top=160).
    for (let row = 1; row <= 6; row++) {
      renderer.emit({
        type: "scroll",
        id: grid.id,
        top: row * 32,
        left: 0,
        width: 32,
        height: 32000,
      });
    }
    await prefetched();
    mounted.flush();
    expect(tile0.lifecycle).toBe("mounted");
    expect(tile1.lifecycle).toBe("mounted");
    // Farthest-away tiles (0, 1) were recycled rather than disposed.
    expect(recycled.some((entry) => entry.tile === tile0)).toBe(true);
    expect(recycled.some((entry) => entry.tile === tile1)).toBe(true);

    // Steady scroll down by 1 row at a time (32 px × 4 <= 128 px overscan, so no lead growth):
    // every entering row recycles a leaving tile with zero new allocations and
    // zero spacer children patches.
    const steadyNeeded = needed.length;
    const steadyFrames = new Set(spacer.childNodes);
    renderer.batches.length = 0;
    recycled.length = 0;
    for (let row = 7; row <= 14; row++) {
      renderer.emit({
        type: "scroll",
        id: grid.id,
        top: row * 32,
        left: 0,
        width: 32,
        height: 32000,
      });
    }
    mounted.flush();
    expect(needed.length).toBe(steadyNeeded);
    expect(recycled.length).toBe(8);
    expect(spacer.childNodes.every((frame) => steadyFrames.has(frame))).toBe(true);
    const patches = renderer.batches.flat();
    expect(patches.filter((p) => p.type === "children" && p.id === spacer.id)).toHaveLength(0);
    // Every visible row 14..23 is bound to a mounted tile positioned at row * 32.
    for (let row = 14; row <= 23; row++) {
      const tile = requiredFixtureValue(byId.get(String(row)), `expected tile ${String(row)}`);
      expect(tile.lifecycle).toBe("mounted");
      const frame = requiredFixtureValue(tile.parent, `expected frame for tile ${String(row)}`);
      expect(widgetKernel(frame).state.layout.top).toEqual({ unit: "px", value: row * 32 });
    }

    // Reverse direction (scroll up): farthest bottom tile (row 28) is recycled first, still zero churn.
    renderer.batches.length = 0;
    recycled.length = 0;
    const highTile = requiredFixtureValue(byId.get("28"), "expected high tile 28");
    renderer.emit({ type: "scroll", id: grid.id, top: 13 * 32, left: 0, width: 32, height: 32000 });
    mounted.flush();
    expect(needed.length).toBe(steadyNeeded);
    expect(recycled.length).toBe(1);
    expect(recycled[0]?.tile).toBe(highTile);
    expect(
      renderer.batches.flat().filter((p) => p.type === "children" && p.id === spacer.id),
    ).toHaveLength(0);

    // Big jump (20 viewports): recycles from the previous viewport, parks leftovers while
    // scrolling, and retires excess leaving tiles on quiet follow-up renders.
    const beforeJumpNeeded = needed.length;
    renderer.emit({ type: "scroll", id: grid.id, top: 6400, left: 0, width: 32, height: 32000 });
    expect(needed.length).toBe(beforeJumpNeeded);
    for (let row = 200; row <= 209; row++) {
      expect(byId.get(String(row))?.lifecycle).toBe("mounted");
    }
    await prefetched();
    const settledTops = spacer.childNodes.map(
      (frame) => (widgetKernel(frame).state.layout.top as { value: number }).value / 32,
    );
    expect(Math.min(...settledTops)).toBeGreaterThanOrEqual(196);

    // Replacing keys or clearing disposes all pooled tiles cleanly.
    expect(initialNeeded).toBeGreaterThan(0);
    expect(initialFrames.size).toBe(initialNeeded);
    grid.keys([]);
    for (const tile of binding.keys()) expect(tile.lifecycle).toBe("disposed");
    expect(spacer.childNodes).toHaveLength(0);
  } finally {
    mounted.dispose();
  }
});

test("TileGrid.onTileRecycle with overscan(0) reuses tiles and disposes excess immediately", () => {
  const needed: string[] = [];
  const recycled: string[] = [];
  const byId = new Map<string, Widget>();
  const binding = new Map<Widget, string>();
  const bind = (id: string, tile: Widget) => {
    const prev = binding.get(tile);
    if (prev !== undefined && byId.get(prev) === tile) byId.delete(prev);
    binding.set(tile, id);
    byId.set(id, tile);
  };
  const grid = new TileGrid()
    .tileSize(32, 32)
    .tileGap(0)
    .tileInset(0)
    .overscan(0)
    .onTileNeeded((id, tile) => {
      needed.push(id);
      bind(id, tile);
    })
    .onTileRecycle((id, tile) => {
      recycled.push(id);
      bind(id, tile);
    });
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "tile-recycle-zero-overscan");
  try {
    renderer.emit({ type: "resize", id: grid.id, width: 32, height: 160 });
    grid.keys(keys(100));
    const spacer = grid.childNodes[0];
    expect(needed).toHaveLength(6); // 5 visible + 1 partial row
    expect(spacer.childNodes).toHaveLength(6);
    const tile0 = requiredFixtureValue(byId.get("0"), "expected tile 0");
    // Jump mid-list: all 6 slots recycled, zero new tiles created.
    renderer.emit({ type: "scroll", id: grid.id, top: 1600, left: 0, width: 32, height: 3200 });
    expect(needed).toHaveLength(6);
    expect(recycled).toHaveLength(6);
    expect(tile0.lifecycle).toBe("mounted");
    expect(spacer.childNodes).toHaveLength(6);
    // Jump to end where only 5 rows remain (95..99): 5 recycled, 1 excess disposed immediately.
    renderer.emit({ type: "scroll", id: grid.id, top: 3040, left: 0, width: 32, height: 3200 });
    expect(needed).toHaveLength(6);
    expect(spacer.childNodes).toHaveLength(5);
    expect([...binding.keys()].filter((tile) => tile.lifecycle === "disposed")).toHaveLength(1);
  } finally {
    mounted.dispose();
  }
});

test("TileGrid.onTileRecycle owns a fresh reactive root per recycle and disposes prior recycle effects", () => {
  const selected = signal("");
  const runsById = new Map<string, number>();
  const recycledTiles: Widget[] = [];
  const byId = new Map<string, Widget>();
  const grid = new TileGrid()
    .tileSize(32, 32)
    .tileGap(0)
    .tileInset(0)
    .overscan(0)
    .onTileNeeded((id, tile) => {
      byId.set(id, tile);
    })
    .onTileRecycle((id, tile) => {
      byId.set(id, tile);
      recycledTiles.push(tile);
      const isSelected = computed(() => selected.get() === id);
      tile.bindSelected(isSelected);
      effect(() => {
        selected.get();
        runsById.set(id, (runsById.get(id) ?? 0) + 1);
      });
    });
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "tile-recycle-reactive");
  try {
    renderer.emit({ type: "resize", id: grid.id, width: 32, height: 64 });
    grid.keys(keys(100));
    // First recycle: rows 0..2 move to rows 20..22.
    renderer.emit({ type: "scroll", id: grid.id, top: 20 * 32, left: 0, width: 32, height: 3200 });
    const tile = requiredFixtureValue(byId.get("20"), "expected recycled tile for 20");
    selected.set("20");
    expect(widgetKernel(tile).state.semantics.selected).toBe(true);

    // Second recycle: same tile moves to row 50 (or one of 50..52).
    recycledTiles.length = 0;
    renderer.emit({ type: "scroll", id: grid.id, top: 50 * 32, left: 0, width: 32, height: 3200 });
    const secondId = ["50", "51", "52"].find((id) => byId.get(id) === tile);
    expect(secondId).toBeDefined();
    if (!secondId) throw new Error("expected tile to be recycled into 50..52");

    selected.set("none");
    const runs20Before = runsById.get("20") ?? 0;
    const runsSecondBefore = runsById.get(secondId) ?? 0;

    // Selecting the old id ("20") must NOT re-run the old effect or highlight the tile.
    selected.set("20");
    expect(runsById.get("20")).toBe(runs20Before);
    expect(widgetKernel(tile).state.semantics.selected).toBe(false);

    // Selecting the new id updates the tile via the new recycle root's computed.
    selected.set(secondId);
    expect(runsById.get("20")).toBe(runs20Before);
    expect(runsById.get(secondId)).toBeGreaterThan(runsSecondBefore);
    expect(widgetKernel(tile).state.semantics.selected).toBe(true);

    // Disposing the grid/tiles also disposes the active recycle root.
    const runsSecondAfter = runsById.get(secondId) ?? 0;
    grid.keys([]);
    selected.set("other");
    expect(runsById.get(secondId)).toBe(runsSecondAfter);
  } finally {
    mounted.dispose();
  }
});

test("TileGrid.onTileRecycle throwing disposes the failed tile, falls back to onTileNeeded, and keeps retained frames tracked", () => {
  const needed: string[] = [];
  const byId = new Map<string, Widget>();
  const allTiles = new Set<Widget>();
  let shouldThrowOn: string | null = "5";
  const grid = new TileGrid()
    .tileSize(32, 32)
    .tileGap(0)
    .tileInset(0)
    .overscan(0)
    .onTileNeeded((id, tile) => {
      needed.push(id);
      byId.set(id, tile);
      allTiles.add(tile);
    })
    .onTileRecycle((id, tile) => {
      if (id === shouldThrowOn) {
        shouldThrowOn = null;
        throw new Error("boom in recycle");
      }
      byId.set(id, tile);
    });
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "tile-recycle-throw");
  const origError = console.error;
  console.error = () => {};
  try {
    // 1 column × 3 visible rows (96 px) + 1 partial row = 4 frames (rows 0..3).
    renderer.emit({ type: "resize", id: grid.id, width: 32, height: 96 });
    grid.keys(keys(50));
    const spacer = grid.childNodes[0];
    expect(spacer.childNodes).toHaveLength(4);
    const tile0 = requiredFixtureValue(byId.get("0"), "expected tile 0");
    const tile1 = requiredFixtureValue(byId.get("1"), "expected tile 1");
    const retained2 = requiredFixtureValue(byId.get("2"), "expected retained tile 2");
    const retained3 = requiredFixtureValue(byId.get("3"), "expected retained tile 3");
    const neededBefore = needed.length;

    // Scroll down 2 rows (rows 2..5): rows 0 and 1 leave; row 4 recycles tile0,
    // row 5 tries to recycle tile1 and throws -> tile1 is disposed and row 5
    // falls back to onTileNeeded, while retained tiles 2 and 3 remain tracked.
    renderer.emit({ type: "scroll", id: grid.id, top: 64, left: 0, width: 32, height: 1600 });
    expect(tile0.lifecycle).toBe("mounted");
    expect(tile1.lifecycle).toBe("disposed");
    expect(retained2.lifecycle).toBe("mounted");
    expect(retained3.lifecycle).toBe("mounted");
    expect(needed.slice(neededBefore)).toEqual(["5"]);
    expect(byId.get("5")?.lifecycle).toBe("mounted");
    expect(spacer.childNodes).toHaveLength(4);

    // Subsequent scroll and clear still track and dispose every tile cleanly.
    renderer.emit({ type: "scroll", id: grid.id, top: 640, left: 0, width: 32, height: 1600 });
    expect(spacer.childNodes).toHaveLength(4);
    grid.keys([]);
    expect(grid.childNodes[0]?.childNodes).toHaveLength(0);
    for (const tile of allTiles) expect(tile.lifecycle).toBe("disposed");
  } finally {
    console.error = origError;
    mounted.dispose();
  }
});

test("TileGrid.onTileRecycle disposes and falls back to onTileNeeded if cancelInput disposes the tile", () => {
  const needed: string[] = [];
  const byId = new Map<string, Widget>();
  const grid = new TileGrid()
    .tileSize(32, 32)
    .tileGap(0)
    .tileInset(0)
    .overscan(0)
    .onTileNeeded((id, tile) => {
      needed.push(id);
      byId.set(id, tile);
      if (id === "0") {
        tile.tabIndex(0).onFocusChange((focused) => {
          if (!focused) tile.dispose();
        });
      }
    })
    .onTileRecycle((id, tile) => {
      byId.set(id, tile);
    });
  const host = recordingEnvironment(32);
  const mounted = host.environment.mount(grid);
  try {
    host.renderer.emit({ type: "resize", id: grid.id, width: 32, height: 64 });
    grid.keys(keys(50));
    const spacer = grid.childNodes[0];
    expect(spacer.childNodes).toHaveLength(3);
    const tile0 = requiredFixtureValue(byId.get("0"), "expected tile 0");
    const frame0 = requiredFixtureValue(tile0.parent, "expected frame 0");
    mounted.flush();
    requiredFixtureValue(
      host.renderer.mounts[0]?.inputs,
      "expected renderer mount inputs",
    ).observeFocus({ id: tile0.id, focused: true });
    const neededBefore = needed.length;

    // Scroll 1 row down: row 0 is popped for row 3, cancelInput blurs tile0 which disposes it;
    // frame0 must be removed from spacer and disposed, and row 3 rebuilt via onTileNeeded.
    host.renderer.emit({ type: "scroll", id: grid.id, top: 32, left: 0, width: 32, height: 1600 });
    expect(tile0.lifecycle).toBe("disposed");
    expect(frame0.lifecycle).toBe("disposed");
    expect(spacer.childNodes).not.toContain(frame0);
    expect(spacer.childNodes).toHaveLength(3);
    expect(needed.slice(neededBefore)).toEqual(["3"]);
    expect(byId.get("3")?.lifecycle).toBe("mounted");
  } finally {
    mounted.dispose();
    host.environment.dispose();
  }
});
