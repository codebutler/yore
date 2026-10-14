import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../widget-kernel.ts";
import type { WidgetEvent, WidgetId } from "../../../platform/renderer/types.ts";
import type { DiffImage, ImageDiffValue } from "../image-diff-model.ts";
import { Button } from "./button.ts";
import { Canvas } from "./canvas.ts";
import { ImageDiffView } from "./image-diff-view.ts";
import { Segmented } from "./segmented.ts";
import { Select } from "./select.ts";
import { Slider } from "./slider.ts";
import { Text } from "./text.ts";
import { admitSkiaSnapshots } from "../../../platform/renderer/skia-capability-admission.ts";

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
const bounds = { left: 0, top: 0, right: 32, bottom: 32, width: 32, height: 32 };

function press(id: WidgetId): Extract<WidgetEvent, { type: "press" }> {
  return { type: "press", id, button: 0, clientX: 4, clientY: 4, clickCount: 1, bounds, modifiers };
}

const image = (width: number, height: number, set: [number, number][] = []): DiffImage => {
  const rgba = new Uint8Array(width * height * 4);
  for (const [x, y] of set) rgba.set([255, 0, 0, 255], (y * width + x) * 4);
  return { width, height, rgba, png: new Uint8Array() };
};

/** A 64×64 difference with two changed areas (top-left, bottom-right). */
const different = (): ImageDiffValue => ({
  expected: image(64, 64),
  actual: image(64, 64, [[1, 1]]),
  diff: image(64, 64, [
    [1, 1],
    [50, 50],
  ]),
  differing: 312,
});

function all(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(all)];
}

function setup(value: ImageDiffValue) {
  const log: string[] = [];
  const view = new ImageDiffView()
    .value(value)
    .onAccept(() => log.push("accept"))
    .onReject(() => log.push("reject"));
  const renderer = new RecordingRenderer();
  view.mount(renderer, "root");
  const find = <T extends WidgetNode>(kind: abstract new (...args: never[]) => T) =>
    all(view).filter((n): n is T => n instanceof kind);
  const button = (label: string) =>
    find(Button).find((b) => b.getText() === label || b.state.semantics.label === label)!;
  const click = (b: WidgetNode) => renderer.emit(press(b.id));
  return { view, renderer, log, find, button, click };
}

test("the header counts the differing pixels and offers the five modes", () => {
  const { view, find } = setup(different());
  const texts = find(Text).map((t) => t.getText());
  expect(texts).toContain("312 pixels differ");
  expect(find(Segmented)[0].getSegmentLabels()).toEqual([
    "Side by side",
    "Difference",
    "Onion skin",
    "Swipe",
    "Zoom",
  ]);
  expect(view.getMode()).toBe("side");
  // Side by side: Expected, Actual and Difference, each a canvas.
  expect(find(Canvas)).toHaveLength(3);
  expect(texts).toEqual(expect.arrayContaining(["Expected", "Actual", "Difference"]));
});

test("Onion skin shows its opacity slider; Zoom its zoom and readout", () => {
  const { view, find } = setup(different());
  expect(find(Slider)).toHaveLength(0);
  view.mode("onion");
  expect(view.getMode()).toBe("onion");
  expect(find(Slider)).toHaveLength(1);
  expect(find(Canvas)).toHaveLength(1);
  view.mode("zoom");
  expect(find(Slider)).toHaveLength(0);
  expect(find(Select)).toHaveLength(1);
  expect(find(Canvas)).toHaveLength(2);
});

test("Next and Previous Change step through the changed areas", () => {
  const { view, button, click } = setup(different());
  expect(view.selectedRegion()).toBeNull();
  const next = button("Next Change");
  const prev = button("Previous Change");
  click(next);
  expect(view.selectedRegion()).toEqual({ x: 0, y: 0, width: 16, height: 16 });
  click(next);
  expect(view.selectedRegion()).toEqual({ x: 48, y: 48, width: 16, height: 16 });
  click(next);
  expect(view.selectedRegion()).toEqual({ x: 0, y: 0, width: 16, height: 16 });
  click(prev);
  expect(view.selectedRegion()).toEqual({ x: 48, y: 48, width: 16, height: 16 });
});

test("Accept and Reject report through their handlers; the Accept label is the caller's", () => {
  const { view, log, button, click } = setup(different());
  view.acceptLabel("Keep");
  click(button("Keep"));
  click(button("Reject"));
  expect(log).toEqual(["accept", "reject"]);
});

test("a new snapshot shows the picture alone, in Side by side or Zoom", () => {
  const actual = image(8, 8);
  const { view, find, button } = setup({ expected: null, actual, diff: null, differing: 0 });
  expect(view.getModes()).toEqual(["side", "zoom"]);
  expect(find(Segmented)[0].getSegmentLabels()).toEqual(["Side by side", "Zoom"]);
  expect(find(Canvas)).toHaveLength(1);
  expect(find(Text).map((t) => t.getText())).toContain("New snapshot");
  view.mode("onion");
  expect(view.getMode()).toBe("side");
  expect(button("Next Change").isEnabled()).toBe(false);
});

test("a change of size says both sizes and offers no blending", () => {
  const { view, find } = setup({
    expected: image(4, 4),
    actual: image(4, 3),
    diff: null,
    differing: 0,
  });
  const label = find(Text).find((t) => t.getText() === "Expected 4×4, actual 4×3");
  expect(label?.state.layout.hidden).toBeFalsy();
  expect(view.getModes()).toEqual(["side", "zoom"]);
  expect(find(Canvas)).toHaveLength(2);
});

test("every picture is written once the view is on screen", async () => {
  const { renderer } = setup(different());
  for (let i = 0; i < 5; i++) await Promise.resolve();
  const writes = renderer.commands.filter(
    (c) => c.type === "canvas-surface" && c.action.type === "write-pixels",
  );
  expect(writes).toHaveLength(3);
});

test("Skia admits every mode's pictures (fixed drawing surfaces, not blits)", () => {
  const { view, find } = setup(different());
  for (const mode of ["side", "difference", "onion", "swipe", "zoom"] as const) {
    view.mode(mode);
    for (const canvas of find(Canvas))
      expect(admitSkiaSnapshots([canvas.snapshot()], "inserted-subtree").type).toBe(
        "admitted-for-current-checks",
      );
  }
});
