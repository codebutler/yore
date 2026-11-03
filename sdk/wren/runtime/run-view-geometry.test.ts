// Anchored controls in real geometry (the Yoga layout the Skia renderer
// uses): a Fill control in a slot, whose size only the layout knows, in the
// run window and in the printed form image.

import { describe, expect, test } from "bun:test";
import { BUILTIN_CONTROLS } from "./controls/registry.ts";
import { RecordingRenderer } from "../../gui/widget-kernel.ts";
import { addControl, blankForm, setProp } from "./form-model.ts";
import { buildRunView } from "./run-view.ts";
import { surfaceImageParts } from "./print-view.ts";
import type { Widget } from "../../gui/toolkit.ts";
import { RetainedScene } from "../../platform/renderer/retained-scene.ts";
import { SceneLayout, type SceneLayoutEnvironment } from "../../platform/renderer/scene-layout.ts";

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

/** `widget` laid out under `root`, in `frame`'s coordinates, and `frame`'s size. */
function laidOut(root: Widget, widget: Widget, frame: Widget) {
  const layout = new SceneLayout();
  try {
    layout.flush(new RetainedScene(root.snapshot()), environment);
    const r = layout.get(widget.id).rect;
    const f = layout.get(frame.id).rect;
    return {
      at: { x: r.left - f.left, y: r.top - f.top, w: r.width, h: r.height },
      frame: { w: f.width, h: f.height },
    };
  } finally {
    layout.dispose();
  }
}

/** A SplitView with a Fill-width Input in its second pane. */
function slotFillForm() {
  let doc = blankForm();
  doc = addControl(doc, "SplitView", {
    rect: { x: 0, y: 0, width: 300, height: 200 },
    id: "c_split",
  }).doc;
  doc = addControl(doc, "Input", {
    rect: { x: 8, y: 8, width: 60, height: 24 },
    id: "c_in",
    parent: "c_split",
    slot: "b",
  }).doc;
  return setProp(doc, "c_in", "widthSizing", "fill");
}

describe("a Fill control in a slot", () => {
  test("keeps its designed width until the slot has a size, then stretches with it", () => {
    const view = buildRunView(BUILTIN_CONTROLS, slotFillForm());
    const content = view.form.parent!.parent!;
    const input = view.controls.get("c_in")!.instance.widget;
    const split = view.controls.get("c_split")!.instance;
    const pane = split.slot!("b")!;
    // No slot size yet: at its rectangle, Fixed at its width — not
    // stretched against a frame of no size.
    const before = laidOut(content, input, pane);
    expect(before.at).toEqual({ x: 8, y: 8, w: 60, h: 24 });
    const width = before.frame.w;
    expect(width).toBeGreaterThan(68);
    // The slot reports its first size: the control is anchored to it from
    // its designed rectangle.
    const renderer = new RecordingRenderer();
    const mounted = content.mount(renderer, "test");
    renderer.emit({ type: "resize", id: pane.id, width, height: before.frame.h });
    expect(input.state.layout.right).toEqual({ unit: "px", value: width - 8 - 60 });
    expect(laidOut(content, input, pane).at).toEqual({ x: 8, y: 8, w: 60, h: 24 });
    // The slot grows: the Fill control grows by as much.
    split.widget.width(400);
    const after = laidOut(content, input, pane);
    expect(after.frame.w).toBeGreaterThan(width);
    expect(after.at).toEqual({ x: 8, y: 8, w: 60 + (after.frame.w - width), h: 24 });
    mounted.dispose();
    view.dispose();
  });
});

describe("an embedded form (a UserControl's part)", () => {
  test("a control added at run time anchors to the size the placing form gave it", () => {
    const view = buildRunView(BUILTIN_CONTROLS, blankForm());
    // Placed by another form at 500 wide (its designed size is smaller).
    view.form.width(500);
    const button = BUILTIN_CONTROLS.type("Button").build("run", {});
    const spec = {
      id: "rt_1",
      type: "Button",
      name: "",
      x: 400,
      y: 10,
      width: 80,
      height: 24,
      tabIndex: 0,
      props: { anchor: "top right" },
    };
    view.addControl(
      { spec, instance: button, rect: { x: 400, y: 10, width: 80, height: 24 } },
      null,
    );
    expect(button.widget.state.layout.right).toEqual({ unit: "px", value: 20 });
    view.dispose();
  });
});

describe("the printed form image", () => {
  test("keeps a Fill control in a slot at its designed width", () => {
    const { box, instances } = surfaceImageParts(BUILTIN_CONTROLS, slotFillForm());
    const input = instances.get("c_in")!.widget;
    const pane = instances.get("c_split")!.slot!("b")!;
    expect(laidOut(box, input, pane).at).toEqual({ x: 8, y: 8, w: 60, h: 24 });
    box.dispose();
  });
});
