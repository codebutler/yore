// A new window's first frame is complete: it is held back from presentation
// until the masks and images it shows have loaded, or a short deadline
// passes (`SkiaTree.updateFirstPaintHold`). The deadline runs on a clock the
// test advances (`SkiaTarget.deadlines`), never on wall time, so a runner that
// stalls between turns cannot release a window early (#2917).
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { SkiaText } from "./skia-text.ts";
import { FIRST_PAINT_HOLD_MS, SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

// A 4×4 opaque mask.
const maskSurface = requireFixture(kit.MakeSurface(4, 4), "expected a mask surface");
maskSurface.getCanvas().clear(kit.BLACK);
const maskImage = maskSurface.makeImageSnapshot();
const maskBytes = requireFixture(maskImage.encodeToBytes(), "expected mask bytes");
maskImage.delete();
maskSurface.dispose();

const TILE = Color.rgb(200, 30, 40);

/** A deadline clock that moves only when the test advances it. */
function manualDeadlines() {
  let now = 0;
  const timers = new Set<{ readonly at: number; readonly fn: () => void }>();
  return {
    now: () => now,
    after(ms: number, fn: () => void) {
      const timer = { at: now + ms, fn };
      timers.add(timer);
      return () => {
        timers.delete(timer);
      };
    },
    /** Moves the clock on, running each timer that falls due. */
    advance(ms: number) {
      now += ms;
      for (const timer of [...timers].sort((a, b) => a.at - b.at))
        if (timer.at <= now && timers.delete(timer)) timer.fn();
    },
  };
}

/** Blocks the thread for `ms` of wall time, as a loaded runner stalls. */
function stall(ms: number) {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    // spin
  }
}

/** A window of `tiles` masked tiles at (`left`, `top`) on a 480×360 surface,
 *  whose mask reads wait for the test (`arrive`, `fail`). */
function heldWindow(options: { tiles?: number; left?: number; top?: number } = {}) {
  const surface = requireFixture(kit.MakeSurface(480, 360), "expected a surface");
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const deadlines = manualDeadlines();
  const reads = new Map<string, { resolve: (bytes: Uint8Array) => void; reject: () => void }>();
  const tiles = Array.from({ length: options.tiles ?? 6 }, (_, i) =>
    new Box()
      .w(24)
      .h(24)
      .flexNone()
      .m(4)
      .foreground(TILE)
      .mask(`tile-${String(i)}.png`),
  );
  const content = new Box()
    .flexRow()
    .wrap()
    .p(6)
    .background(Color.rgb(10, 120, 90))
    .children([new Text("Tiles"), ...tiles]);
  const root = new Window({ frame: { name: "Held", width: 240, height: 160 } }).child(content);
  root.move(options.left ?? 0, options.top ?? 0);
  let invalidations = 0;
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    deadlines,
    invalidate: () => {
      invalidations++;
    },
    assets: {
      read: (path: string) =>
        new Promise<Uint8Array>((resolve, reject) =>
          reads.set(path, {
            resolve,
            reject: () => {
              reject(new Error(`${path} is missing`));
            },
          }),
        ),
    },
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 480,
        viewportHeight: 360,
        containingWidth: 480,
        containingHeight: 360,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.frameId());
  const pixel = (x: number, y: number) =>
    requireFixture(
      surface.getCanvas().readPixels(Math.round(x), Math.round(y), {
        width: 1,
        height: 1,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Premul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "expected a pixel",
    );
  const draw = () => {
    surface.getCanvas().clear(kit.TRANSPARENT);
    renderer.draw(tree);
  };
  /** Draws a frame; whether the first tile's middle shows its colour. */
  const tileShown = () => {
    draw();
    const rect = tree.rect(requireFixture(tiles[0], "expected a tile").id);
    const [r, g, b] = pixel(rect.left + 12, rect.top + 12);
    // An inactive window composites slightly translucent: near, not equal.
    return r > 150 && g < 90 && b < 100;
  };
  /** Draws a frame; whether it drew the window at all. */
  const windowDrawn = () => {
    draw();
    const rect = tree.rect(content.id);
    const [r, g, b] = pixel(rect.left + 2, rect.top + 2);
    return r < 60 && g > 100 && b < 120;
  };
  const turns = async (n = 20) => {
    for (let i = 0; i < n; i++) await Bun.sleep(0);
  };
  return {
    root,
    mounted,
    tree,
    reads,
    tileShown,
    windowDrawn,
    turns,
    deadlines,
    invalidations: () => invalidations,
    async arriveAll() {
      // The reads start from the mask jobs' queue.
      await turns();
      for (const [path, read] of reads) {
        reads.delete(path);
        read.resolve(maskBytes);
      }
      await turns();
    },
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("a window whose masks are loading is held back, then shown with them", async () => {
  const w = heldWindow();
  try {
    w.root.reveal(false);
    expect(w.windowDrawn()).toBe(false);
    expect(w.tree.firstPaintHeld).toBe(true);
    await w.turns();
    expect(w.reads.size).toBe(6);
    expect(w.windowDrawn()).toBe(false);
    await w.arriveAll();
    // Its first frame draws every tile.
    expect(w.tileShown()).toBe(true);
    expect(w.tree.firstPaintHeld).toBe(false);
  } finally {
    w.dispose();
  }
});

test("a runner that stalls past the deadline's length does not release a held window", async () => {
  const w = heldWindow();
  try {
    w.root.reveal(false);
    expect(w.windowDrawn()).toBe(false);
    await w.turns();
    // More wall time than the whole hold, between two turns.
    stall(FIRST_PAINT_HOLD_MS + 60);
    await w.turns();
    expect(w.windowDrawn()).toBe(false);
    expect(w.tree.firstPaintHeld).toBe(true);
    await w.arriveAll();
    expect(w.tileShown()).toBe(true);
  } finally {
    w.dispose();
  }
});

test("a window away from the surface's origin is held for the masks it shows", async () => {
  const w = heldWindow({ left: 200, top: 160 });
  try {
    w.root.reveal(false);
    expect(w.windowDrawn()).toBe(false);
    expect(w.tree.firstPaintHeld).toBe(true);
    await w.arriveAll();
    expect(w.tileShown()).toBe(true);
  } finally {
    w.dispose();
  }
});

test("a window with nothing loading is shown on its first frame", () => {
  const w = heldWindow({ tiles: 0 });
  try {
    w.root.reveal(false);
    expect(w.windowDrawn()).toBe(true);
    expect(w.tree.firstPaintHeld).toBe(false);
  } finally {
    w.dispose();
  }
});

test("a hold never outlives its deadline: the window shows, asking for a frame", () => {
  const w = heldWindow();
  try {
    w.root.reveal(false);
    expect(w.windowDrawn()).toBe(false);
    const asked = w.invalidations();
    w.deadlines.advance(FIRST_PAINT_HOLD_MS - 1);
    expect(w.windowDrawn()).toBe(false);
    w.deadlines.advance(1);
    expect(w.tree.firstPaintHeld).toBe(false);
    expect(w.invalidations()).toBeGreaterThan(asked);
    expect(w.windowDrawn()).toBe(true);
    expect(w.tileShown()).toBe(false);
  } finally {
    w.dispose();
  }
});

test("a mask that fails to load does not hold the window", async () => {
  const w = heldWindow({ tiles: 1 });
  try {
    w.root.reveal(false);
    expect(w.windowDrawn()).toBe(false);
    await w.turns();
    for (const read of w.reads.values()) read.reject();
    w.reads.clear();
    await w.turns();
    expect(w.windowDrawn()).toBe(true);
    expect(w.tree.firstPaintHeld).toBe(false);
  } finally {
    w.dispose();
  }
});

test("a window hidden while held is not shown by its deadline, and holds again when shown", async () => {
  const w = heldWindow();
  try {
    w.root.reveal(false);
    expect(w.windowDrawn()).toBe(false);
    w.root.visible(false);
    w.mounted.flush();
    expect(w.tree.firstPaintHeld).toBe(false);
    w.deadlines.advance(FIRST_PAINT_HOLD_MS + 20);
    w.root.visible(true);
    w.mounted.flush();
    expect(w.tree.firstPaintHeld).toBe(true);
    expect(w.windowDrawn()).toBe(false);
    await w.arriveAll();
    expect(w.tileShown()).toBe(true);
  } finally {
    w.dispose();
  }
});

test("a window closed while held lets its deadline go", () => {
  const w = heldWindow();
  w.root.reveal(false);
  expect(w.windowDrawn()).toBe(false);
  w.dispose();
  w.deadlines.advance(FIRST_PAINT_HOLD_MS + 20);
  expect(w.tree.firstPaintHeld).toBe(false);
});
