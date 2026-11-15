import { required as requireFixture } from "../../std/testing/required.ts";
import { afterEach, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
import {
  beginPaintTraceFrame,
  CAUSES_PER_FRAME,
  endPaintTraceFrame,
  noteFrameCause,
  notePaint,
  PAINT_TRACE_FRAMES,
  paintTraceEnabled,
  resetPaintTraceFlag,
  setPaintTraceEnabled,
  type PaintTraceFrame,
} from "./skia-paint-trace.ts";
import { bindStorageHost } from "../storage-host.ts";

interface PaintTraceGlobal {
  dump(): unknown;
  frames(): PaintTraceFrame[];
  reset(): void;
}
const trace = () =>
  requireFixture(
    (globalThis as { yoreSkiaPaint?: PaintTraceGlobal }).yoreSkiaPaint,
    "skia-paint-trace.test.ts:26: expected (globalThis as { yoreSkiaPaint?: PaintTraceGlobal }).yoreSkiaPaint",
  );

afterEach(() => {
  if (paintTraceEnabled()) trace().reset();
  setPaintTraceEnabled(false);
});

test("notePaint records per-frame outcomes in a bounded ring", () => {
  setPaintTraceEnabled(true);
  trace().reset();
  noteFrameCause("apply");
  beginPaintTraceFrame();
  notePaint(1, "window", "reused");
  notePaint(2, "displayList", "recorded");
  // A cause raised while the frame is drawing schedules the next frame.
  noteFrameCause("tree.invalidate");
  endPaintTraceFrame();
  const first = requireFixture(trace().frames()[0], "expected first paint-trace frame");
  expect(first.causes.map((cause) => cause.cause)).toEqual(["apply"]);
  expect(first.paints).toEqual([
    { root: 1, kind: "window", outcome: "reused" },
    { root: 2, kind: "displayList", outcome: "recorded" },
  ]);
  beginPaintTraceFrame();
  notePaint(1, "window", "held");
  endPaintTraceFrame();
  expect(
    trace()
      .frames()[1]
      .causes.map((cause) => cause.cause),
  ).toEqual(["tree.invalidate"]);
  expect(trace().frames()[1].causes[0].during).toBe(true);

  for (let i = 0; i < PAINT_TRACE_FRAMES + 10; i++) {
    beginPaintTraceFrame();
    notePaint(1, "window", "repainted");
    endPaintTraceFrame();
  }
  const frames = trace().frames();
  expect(frames).toHaveLength(PAINT_TRACE_FRAMES);
  // Oldest first, numbered in the order drawn.
  expect(
    requireFixture(frames.at(-1), "skia-paint-trace.test.ts:67: expected frames.at(-1)").frame -
      frames[0].frame,
  ).toBe(PAINT_TRACE_FRAMES - 1);
  expect(frames.every((frame) => frame.paints[0].outcome === "repainted")).toBe(true);
  // A snapshot: editing it does not reach the ring.
  frames[0].paints.length = 0;
  expect(trace().frames()[0].paints).toHaveLength(1);
});

test("flag off records nothing, reads no clock and builds no detail or cause", () => {
  setPaintTraceEnabled(true);
  trace().reset();
  setPaintTraceEnabled(false);
  const clock = spyOn(performance, "now");
  const date = spyOn(Date, "now");
  let built = 0;
  const detail = () => {
    built++;
    return "built";
  };
  try {
    noteFrameCause(() => {
      built++;
      return "apply";
    });
    beginPaintTraceFrame();
    notePaint(7, "displayList", { direct: "painter-animating" }, detail);
    endPaintTraceFrame();
    expect(clock).not.toHaveBeenCalled();
    expect(date).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
    date.mockRestore();
  }
  expect(built).toBe(0);
  setPaintTraceEnabled(true);
  expect(trace().frames()).toEqual([]);
});

/** A named caller, so its frame can be found in a captured stack. */
function askForAFrameFromHere(): void {
  noteFrameCause("from a named caller");
}

test("a frame cause carries its caller's stack frames", () => {
  setPaintTraceEnabled(true);
  trace().reset();
  askForAFrameFromHere();
  beginPaintTraceFrame();
  endPaintTraceFrame();
  const firstFrame = requireFixture(trace().frames()[0], "expected frame with caller cause");
  const cause = requireFixture(firstFrame.causes[0], "expected caller cause");
  expect(cause.cause).toBe("from a named caller");
  expect(cause.during).toBeUndefined();
  // The trace module's own frames are left out: the first frame is the
  // caller, then the frames above it (none here are in the renderer).
  const stack = requireFixture(cause.stack, "expected caller stack");
  expect(stack.length).toBeGreaterThan(0);
  expect(stack.length).toBeLessThanOrEqual(3);
  expect(stack[0]).toContain("askForAFrameFromHere");
  expect(stack[0]).toContain("skia-paint-trace.test.ts");
  expect(stack.some((frame) => /skia-paint-trace\.ts/.test(frame))).toBe(false);
});

test("a frame keeps at most CAUSES_PER_FRAME causes and counts the rest", () => {
  setPaintTraceEnabled(true);
  trace().reset();
  for (let i = 0; i < CAUSES_PER_FRAME + 7; i++) noteFrameCause(`cause ${String(i)}`);
  beginPaintTraceFrame();
  endPaintTraceFrame();
  const frame = requireFixture(trace().frames()[0], "expected causes frame");
  expect(frame.causes).toHaveLength(CAUSES_PER_FRAME);
  expect(requireFixture(frame.causes.at(-1), "expected final retained cause").cause).toBe(
    `cause ${String(CAUSES_PER_FRAME - 1)}`,
  );
  expect(frame.droppedCauses).toBe(7);
  // A dropped cause builds nothing: its thunk is not called.
  let built = 0;
  for (let i = 0; i < CAUSES_PER_FRAME; i++) noteFrameCause("fill");
  noteFrameCause(() => {
    built++;
    return "late";
  });
  beginPaintTraceFrame();
  endPaintTraceFrame();
  expect(built).toBe(0);
  expect(requireFixture(trace().frames()[1], "expected dropped-cause frame").droppedCauses).toBe(1);
  // The count starts again with the next frame.
  noteFrameCause("next");
  beginPaintTraceFrame();
  endPaintTraceFrame();
  expect(
    requireFixture(trace().frames()[2], "expected next cause frame").causes.map((c) => c.cause),
  ).toEqual(["next"]);
  expect(requireFixture(trace().frames()[2], "expected next frame").droppedCauses).toBe(0);
});

test("a direct outcome carries its reason and responsible nodes", () => {
  setPaintTraceEnabled(true);
  trace().reset();
  beginPaintTraceFrame();
  notePaint(3, "displayList", { direct: "painter-animating" }, () => "spin #41 icon");
  notePaint(4, "displayList", { direct: "samples-surfaces" }, "canvas #9");
  notePaint(5, "window", { direct: "misses" });
  endPaintTraceFrame();
  const frame = requireFixture(trace().frames()[0], "expected direct-outcome frame");
  expect(frame.paints).toEqual([
    { root: 3, kind: "displayList", outcome: "direct:painter-animating", detail: "spin #41 icon" },
    { root: 4, kind: "displayList", outcome: "direct:samples-surfaces", detail: "canvas #9" },
    { root: 5, kind: "window", outcome: "direct:misses" },
  ]);
  const log = spyOn(console, "log").mockImplementation(() => {});
  let summary: {
    roots: Record<string, { outcomes: Record<string, number>; details: Record<string, number> }>;
  };
  try {
    summary = trace().dump() as typeof summary;
  } finally {
    log.mockRestore();
  }
  expect(summary.roots["3"].outcomes).toEqual({ "direct:painter-animating": 1 });
  expect(summary.roots["3"].details).toEqual({ "spin #41 icon": 1 });
});

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

test("the renderer reports a display list's record, reuse and an animation's partial reuse", () => {
  setPaintTraceEnabled(true);
  trace().reset();
  const surface = requireFixture(
    kit.MakeSurface(200, 80),
    "skia-paint-trace.test.ts:141: expected kit.MakeSurface(200, 80)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face });
  const renderer = new SkiaWidgetRenderer();
  const caption = new Text("First");
  const dot = new Box().w(8).h(8);
  const root = new Box().w(200).h(80).child(caption).child(dot);
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: false,
    clock: { now: () => 0 },
    environment: {
      typography: { family: "ui" as const, size: 14 },
      metrics: {
        viewportWidth: 200,
        viewportHeight: 80,
        containingWidth: 200,
        containingHeight: 80,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  };
  const mounted = root.mount(renderer, target);
  const tree = renderer.tree(root.id);
  const draw = () => {
    tree.flush();
    renderer.draw(tree);
  };
  try {
    draw();
    draw();
    caption.text("Second");
    mounted.flush();
    draw();
    dot.attentionPulse(1400);
    mounted.flush();
    draw();
    draw();
    const outcomes = trace()
      .frames()
      .map((frame) => frame.paints.map((paint) => [paint.outcome, paint.detail ?? ""]));
    expect(outcomes.slice(0, 3)).toEqual([
      [["recorded", "first record"]],
      [["reused", ""]],
      [["recorded", "changed: scene,layout"]],
    ]);
    // The pulse is seen by the paint that records it; from then on the root
    // keeps its list and repaints only the pulsing dot's extent.
    expect(outcomes.at(-2)).toEqual([["recorded", "changed: scene,layout"]]);
    expect(outcomes.at(-1)).toEqual([["reused", "animating extents: 1"]]);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("a storage read that throws is retried once a frame, not latched off", () => {
  setPaintTraceEnabled(false);
  resetPaintTraceFlag();
  const failing = { on: true };
  let reads = 0;
  const local = {
    get: (key: string) => {
      reads++;
      if (failing.on) throw new Error("storage denied");
      return key === "yore.skia.paintTraceDebug" ? "1" : null;
    },
    set: () => {},
    delete: () => {},
    clear: () => {},
    entries: () => [] as [string, string][],
  };
  const unbind = bindStorageHost({
    local,
    session: { ...local, get: () => null },
    onLocalChange: () => () => {},
  });
  try {
    expect(paintTraceEnabled()).toBe(false);
    expect(reads).toBe(1);
    // The hot path asks many times a frame: it does not read again.
    for (let i = 0; i < 100; i++) expect(paintTraceEnabled()).toBe(false);
    noteFrameCause("apply");
    expect(reads).toBe(1);
    // The next frame reads again; it still throws.
    beginPaintTraceFrame();
    endPaintTraceFrame();
    expect(reads).toBe(2);
    expect(paintTraceEnabled()).toBe(false);
    expect(reads).toBe(2);
    // Storage recovers: the next frame finds the flag.
    failing.on = false;
    expect(paintTraceEnabled()).toBe(false);
    beginPaintTraceFrame();
    endPaintTraceFrame();
    expect(reads).toBe(3);
    expect(paintTraceEnabled()).toBe(true);
    // A reset reads at once, throttle or not.
    failing.on = true;
    resetPaintTraceFlag();
    expect(paintTraceEnabled()).toBe(false);
    failing.on = false;
    resetPaintTraceFlag();
    expect(paintTraceEnabled()).toBe(true);
  } finally {
    unbind();
    setPaintTraceEnabled(false);
  }
});

test("with no storage bound the trace is off until storage is bound", () => {
  resetPaintTraceFlag();
  expect(paintTraceEnabled()).toBe(false);
  const unbind = bindStorageHost({
    local: {
      get: (key: string) => (key === "yore.skia.paintTraceDebug" ? "1" : null),
      set: () => {},
      delete: () => {},
      clear: () => {},
      entries: () => [],
    },
    session: {
      get: () => null,
      set: () => {},
      delete: () => {},
      clear: () => {},
      entries: () => [],
    },
    onLocalChange: () => () => {},
  });
  try {
    expect(paintTraceEnabled()).toBe(true);
  } finally {
    unbind();
    setPaintTraceEnabled(false);
  }
});
