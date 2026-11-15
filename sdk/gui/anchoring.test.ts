import { required as requiredFixtureValue } from "../std/testing/required.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { expect, test } from "bun:test";
import {
  projectAxis,
  resolveAnchoring,
  type AnchoredPlacement,
  type AxisAnchor,
} from "./anchoring.ts";
import { Sizing } from "./sizing.ts";
import { Color } from "../std/color.ts";
import { Box } from "./internal/widgets/box.ts";
import { Text } from "./internal/widgets/text.ts";
import { RetainedScene } from "../platform/renderer/retained-scene.ts";
import { SceneLayout, type SceneLayoutEnvironment } from "../platform/renderer/scene-layout.ts";

const NO_BORDERS = { top: 0, right: 0, bottom: 0, left: 0 };

function placement(
  horizontal: AxisAnchor,
  vertical: AxisAnchor,
  rect = { x: 20, y: 30, width: 60, height: 24 },
): AnchoredPlacement {
  return { ...rect, frameWidth: 200, frameHeight: 100, horizontal, vertical };
}

test("each anchor lowers to the offsets the layout keeps", () => {
  const lower = (h: AxisAnchor, v: AxisAnchor, fill = { x: false, y: false }) =>
    resolveAnchoring(placement(h, v), fill, NO_BORDERS);
  expect(lower("start", "start")).toEqual({
    left: { unit: "px", value: 20 },
    right: { unit: "auto" },
    centerLeft: undefined,
    top: { unit: "px", value: 30 },
    bottom: { unit: "auto" },
    centerTop: undefined,
  });
  // 200 - 20 - 60 = 120 to the right edge; 100 - 30 - 24 = 46 to the bottom.
  expect(lower("end", "end")).toMatchObject({
    left: { unit: "auto" },
    right: { unit: "px", value: 120 },
    top: { unit: "auto" },
    bottom: { unit: "px", value: 46 },
  });
  // Where it started relative to the middle (20 - 100, 30 - 50).
  expect(lower("center", "center")).toMatchObject({
    left: { unit: "auto" },
    centerLeft: -80,
    top: { unit: "auto" },
    centerTop: -20,
  });
  expect(lower("end", "start", { x: true, y: false })).toMatchObject({
    left: { unit: "px", value: 20 },
    right: { unit: "px", value: 120 },
  });
  // Inside a 2px border the frame is 196 x 96 inside.
  expect(
    resolveAnchoring(
      placement("end", "center"),
      { x: false, y: false },
      {
        top: 2,
        right: 2,
        bottom: 2,
        left: 2,
      },
    ),
  ).toMatchObject({ right: { unit: "px", value: 116 }, centerTop: -18 });
});

test("projection: the start, end and middle rules, and a stretch clamped by its min", () => {
  const axis = { start: 20, size: 60, frame: 200 };
  expect(projectAxis({ ...axis, anchor: "start" }, { fill: false }, 300)).toEqual({
    start: 20,
    size: 60,
  });
  expect(projectAxis({ ...axis, anchor: "end" }, { fill: false }, 300)).toEqual({
    start: 120,
    size: 60,
  });
  expect(projectAxis({ ...axis, anchor: "center" }, { fill: false }, 300)).toEqual({
    start: 70,
    size: 60,
  });
  // An odd frame: on a whole pixel, half-way up.
  expect(projectAxis({ ...axis, anchor: "center" }, { fill: false }, 201).start).toBe(21);
  expect(projectAxis({ ...axis, anchor: "center" }, { fill: false }, 199).start).toBe(20);
  expect(projectAxis({ ...axis, anchor: "start" }, { fill: true }, 300)).toEqual({
    start: 20,
    size: 160,
  });
  expect(projectAxis({ ...axis, anchor: "start" }, { fill: true, min: 40 }, 150)).toEqual({
    start: 20,
    size: 40,
  });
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
  measureText: (text, _style, width) => ({
    width: Math.min(width ?? Infinity, text.length * 10),
    height: 20,
  }),
};

type Got = { x: number; y: number; w: number; h: number };

/** One layout, flushed again after each frame size: what the layout caches
 *  between flushes (#2014) must not keep an anchored widget where it was. */
function sizes(root: Box, widgets: readonly (Box | Text)[], frames: readonly [number, number][]) {
  const layout = new SceneLayout();
  const out: Got[][] = [];
  try {
    for (const [w, h] of frames) {
      root.w(w).h(h);
      const scene = new RetainedScene(widgetKernel(root).snapshot());
      layout.flush(scene, environment);
      out.push(
        widgets.map((widget) => {
          const r = layout.get(widget.id).rect;
          return { x: r.left, y: r.top, w: r.width, h: r.height };
        }),
      );
    }
  } finally {
    layout.dispose();
  }
  return out;
}

const ANCHORS: readonly AxisAnchor[] = ["start", "end", "center"];

test("layout: every combination follows its frame as the old re-anchoring did", () => {
  const root = new Box().relative();
  const boxes: Box[] = [];
  const combos: [AxisAnchor, AxisAnchor][] = [];
  for (const h of ANCHORS)
    for (const v of ANCHORS) {
      const box = new Box().width(60).height(24);
      root.child(box);
      box.anchored(placement(h, v));
      boxes.push(box);
      combos.push([h, v]);
    }
  const frames: [number, number][] = [
    [200, 100],
    [300, 160],
    [150, 80],
    // Odd sizes: a centred widget lands on a whole pixel, half-way up.
    [201, 101],
    [199, 99],
  ];
  const laid = sizes(root, boxes, frames);
  // The old re-anchoring's rule (layout.ts anchoredRect): an end edge moves
  // with the frame, the middle by half of it, rounded.
  const expected = (anchor: AxisAnchor, start: number, grown: number) =>
    anchor === "start" ? start : anchor === "end" ? start + grown : Math.round(start + grown / 2);
  combos.forEach(([h, v], i) => {
    frames.forEach(([w, ht], f) => {
      expect(laid[f][i]).toEqual({
        x: expected(h, 20, w - 200),
        y: expected(v, 30, ht - 100),
        w: 60,
        h: 24,
      });
    });
    // The read-back follows the same rule, before any layout reports.
    expect(boxes[i].getLeft()).toBe(expected(h, 20, -1));
    expect(boxes[i].getTop()).toBe(expected(v, 30, -1));
  });
});

test("layout: a Fill axis stretches with its frame and stops at its min", () => {
  const root = new Box().relative();
  const both = new Box()
    .widthSizing(Sizing.fill({ min: 40 }))
    .heightSizing(Sizing.fill({ min: 16 }));
  const across = new Box().widthSizing(Sizing.fill({ min: 40 })).height(24);
  root.children([both, across]);
  both.anchored(placement("start", "start", { x: 10, y: 10, width: 180, height: 80 }));
  across.anchored(placement("start", "end", { x: 20, y: 66, width: 160, height: 24 }));
  const [rest, wide, tiny] = sizes(
    root,
    [both, across],
    [
      [200, 100],
      [400, 300],
      [60, 40],
    ],
  );
  expect(rest).toEqual([
    { x: 10, y: 10, w: 180, h: 80 },
    { x: 20, y: 66, w: 160, h: 24 },
  ]);
  expect(wide).toEqual([
    { x: 10, y: 10, w: 380, h: 280 },
    { x: 20, y: 266, w: 360, h: 24 },
  ]);
  // Below the minimum the widget keeps its start edge and its min size.
  expect(tiny).toEqual([
    { x: 10, y: 10, w: 40, h: 20 },
    { x: 20, y: 6, w: 40, h: 24 },
  ]);
  expect(both.getWidth()).toBe(40);
  expect(across.getWidth()).toBe(40);
});

test("layout: a Hug widget anchored to the end keeps its end distance", () => {
  const root = new Box().relative();
  const label = new Text("abcd").widthSizing("hug").heightSizing("hug");
  root.child(label);
  // Placed at 20, 60 wide: its right edge is at 80, and its text is 40 wide.
  label.anchored(placement("end", "start"));
  const [rest, wide] = sizes(
    root,
    [label],
    [
      [200, 100],
      [300, 100],
    ],
  );
  expect(rest[0]).toMatchObject({ x: 40, w: 40 });
  expect(wide[0]).toMatchObject({ x: 140, w: 40 });
});

test("layout: offsets are measured inside the frame's border", () => {
  const frame = new Box()
    .relative()
    .border(
      requiredFixtureValue(
        Color.parse("#000000"),
        'layout: offsets are measured inside the frame\'s border requires Color.parse("#000000")',
      ),
      2,
    );
  const child = new Box().width(60).height(24);
  frame.child(child);
  // 200 outer = 196 inside; the right distance is the one it had there.
  child.anchored(placement("end", "end"));
  const [rest, wide] = sizes(
    frame,
    [child],
    [
      [200, 100],
      [260, 100],
    ],
  );
  // Laid out inside the 2px border: x is from the frame's outer left.
  expect(rest[0]).toMatchObject({ x: 22, y: 32 });
  expect(wide[0]).toMatchObject({ x: 82, y: 32 });
});

test("a move after the frame changed keeps the anchor from the new place", () => {
  const frame = new Box().relative().width(200).height(100);
  const button = new Box().width(60).height(24);
  frame.child(button);
  button.anchored(placement("end", "start"));
  frame.width(300);
  expect(button.getLeft()).toBe(120);
  // Code moves it: it is 100 from the right edge of the 300 frame now…
  button.left(140);
  expect(button.getLeft()).toBe(140);
  expect(widgetKernel(button).state.layout.right).toEqual({ unit: "px", value: 100 });
  // …and keeps that distance as the frame shrinks.
  frame.width(250);
  expect(button.getLeft()).toBe(90);
  // A new width grows it from where it starts; the right distance follows.
  button.width(80);
  expect(button.getLeft()).toBe(90);
  expect(widgetKernel(button).state.layout.right).toEqual({ unit: "px", value: 80 });
  // A raw right offset is the program's: the anchoring stops.
  button.right(10);
  expect(widgetKernel(button).state.layout.right).toEqual({ unit: "px", value: 10 });
  frame.width(400);
  expect(widgetKernel(button).state.layout.right).toEqual({ unit: "px", value: 10 });
});

test("switching an anchored axis to Fill stretches from where it is now", () => {
  const frame = new Box().relative().width(200).height(100);
  const box = new Box().width(60).height(24);
  frame.child(box);
  box.anchored(placement("start", "start"));
  frame.width(300);
  box.widthSizing("fill");
  // Its margins at this size: 20 on the left, 300 - 20 - 60 = 220 on the right.
  expect(widgetKernel(box).state.layout.left).toEqual({ unit: "px", value: 20 });
  expect(widgetKernel(box).state.layout.right).toEqual({ unit: "px", value: 220 });
  frame.width(400);
  expect(box.getWidth()).toBe(160);
});
