import { arrayContaining } from "../testing/matchers.test.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { optionalTestKernel } from "../test-widget-node.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, spyOn, test } from "bun:test";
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
import { recordingEnvironment } from "../../test-environment.ts";
import { themePalette } from "../../../platform/theme-palette.ts";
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
  widgetKernel(view).mount(renderer, "root");
  const find = <T extends WidgetNode>(kind: abstract new (...args: never[]) => T) =>
    all(view).filter((n): n is T => n instanceof kind);
  const button = (label: string) =>
    requiredFixtureValue(
      find(Button).find(
        (b) => b.getText() === label || widgetKernel(b).state.semantics.label === label,
      ),
      "sdk/gui/internal/widgets/image-diff-view.test.ts requires find(Button).find((b) => b.getText() === label || widgetKernel(b).state.semantics.label === label)",
    );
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
  const actualTexts: unknown = texts;
  expect(actualTexts).toEqual(arrayContaining(["Expected", "Actual", "Difference"]));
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

test("changed areas that came with the value are stepped through as given", () => {
  const { view, button, click } = setup({
    ...different(),
    regions: [{ x: 10, y: 20, width: 5, height: 6 }],
  });
  click(button("Next Change"));
  expect(view.selectedRegion()).toEqual({ x: 10, y: 20, width: 5, height: 6 });
  click(button("Next Change"));
  expect(view.selectedRegion()).toEqual({ x: 10, y: 20, width: 5, height: 6 });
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
  expect(optionalTestKernel(label)?.state.layout.hidden).toBeFalsy();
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
      expect(admitSkiaSnapshots([widgetKernel(canvas).snapshot()], "inserted-subtree").type).toBe(
        "admitted-for-current-checks",
      );
  }
});

/** The view on a recording environment whose accent can change, and the
 *  pixels each write-pixels command carried. */
function onEnvironment(value: ImageDiffValue) {
  const host = recordingEnvironment();
  const listeners = new Set<() => void>();
  let palette = themePalette("light");
  const initial = host.environment.services.preferences.read();
  host.environment.services.preferences.read = () => ({ ...initial, palette });
  host.environment.services.preferences.subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const view = new ImageDiffView().value(value);
  widgetKernel(view).mount(host.renderer, "root", host.environment);
  const writes = () =>
    host.renderer.commands.flatMap((c) =>
      c.type === "canvas-surface" && c.action.type === "write-pixels" ? [c.action.pixels] : [],
    );
  const settle = async () => {
    host.scheduler.flush();
    host.scheduler.advance(16);
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  const setAccent = (rgb: [number, number, number]) => {
    palette = { ...palette, accent: { ...palette.accent, rgb } };
    for (const listener of listeners) listener();
  };
  return { view, host, listeners, writes, settle, setAccent };
}

const rgbaAt = (pixels: { width: number; data: Uint8ClampedArray }, x: number, y: number) => [
  ...pixels.data.subarray((y * pixels.width + x) * 4, (y * pixels.width + x) * 4 + 4),
];

test("Difference follows the accent: a theme change repaints the tint; disposal stops it", async () => {
  const { view, listeners, writes, settle, setAccent } = onEnvironment(different());
  view.mode("difference");
  await settle();
  const first = requiredFixtureValue(
    writes().at(-1),
    "Difference follows the accent: a theme change repaints the tint; disposal stops it requires writes().at(-1)",
  );
  // (50, 50) is a changed pixel: drawn in the accent.
  const accent = themePalette("light").accent.rgb;
  expect(rgbaAt(first, 50, 50)).toEqual([...accent, 255]);
  setAccent([1, 2, 3]);
  await settle();
  expect(
    rgbaAt(
      requiredFixtureValue(
        writes().at(-1),
        "Difference follows the accent: a theme change repaints the tint; disposal stops it requires writes().at(-1)",
      ),
      50,
      50,
    ),
  ).toEqual([1, 2, 3, 255]);
  expect(listeners.size).toBe(1);
  view.dispose();
  expect(listeners.size).toBe(0);
});

test("a slider's moves are composed once a display frame", async () => {
  const { view, host, writes, settle } = onEnvironment(different());
  view.mode("onion");
  await settle();
  const before = writes().length;
  const slider = requiredFixtureValue(
    all(view).find((n): n is Slider => n instanceof Slider),
    "a slider's moves are composed once a display frame requires all(view).find((n): n is Slider => n instanceof Slider)",
  );
  // Drag the thumb: four native inputs inside one display frame.
  const inputs = requiredFixtureValue(
    host.renderer.mounts.at(-1),
    "a slider's moves are composed once a display frame requires host.renderer.mounts.at(-1)",
  ).inputs;
  const operation = inputs.beginSliderOperation(slider.id, "pointer");
  for (const observedValue of ["10", "20", "30", "40"])
    inputs.slider({
      type: "slider-native-input",
      id: slider.id,
      operation,
      cause: "pointer",
      observedValue,
    });
  await settle();
  const after = writes().slice(before);
  expect(after).toHaveLength(1);
  // Composed at the last value: 40 % of the actual (red at 1,1) over a clear expected.
  expect(rgbaAt(after[0], 1, 1)).toEqual([255, 0, 0, 102]);
});

test("Swipe draws its divider; Next Change outlines the change in every picture", async () => {
  const { view, host, writes, settle } = onEnvironment(different());
  view.mode("swipe");
  await settle();
  const accent = [...themePalette("light").accent.rgb, 255];
  // The divider at 50 % of 64 px.
  expect(
    rgbaAt(
      requiredFixtureValue(
        writes().at(-1),
        "Swipe draws its divider; Next Change outlines the change in every picture requires writes().at(-1)",
      ),
      32,
      10,
    ),
  ).toEqual(accent);
  view.mode("side");
  await settle();
  const count = writes().length;
  const next = requiredFixtureValue(
    all(view).find(
      (n) => n instanceof Button && widgetKernel(n).state.semantics.label === "Next Change",
    ),
    'Swipe draws its divider; Next Change outlines the change in every picture requires all(view).find( (n) => n instanceof Button && widgetKernel(n).state.semantics.label === "Next Change',
  );
  host.renderer.emit(press(next.id));
  await settle();
  // The 0,0 16×16 area's frame, on Expected, Actual and Difference alike.
  const after = writes().slice(count);
  expect(after).toHaveLength(3);
  for (const pixels of after) {
    expect(rgbaAt(pixels, 0, 0)).toEqual(accent);
    expect(rgbaAt(pixels, 15, 15)).toEqual(accent);
    expect(rgbaAt(pixels, 8, 8)).not.toEqual(accent);
  }
});

test("snapshot requests retain exact completion ownership when a callback disposes the view", async () => {
  const { view, host } = onEnvironment(different());
  const accept = requiredFixtureValue(
    all(view).find((node): node is Button => node instanceof Button && node.getText() === "Accept"),
    "snapshot review requires its Accept button",
  );
  const pending = Promise.withResolvers<number>();
  const failure = { snapshot: "save failed" };
  const order: string[] = [];
  const own = spyOn(host.environment.retirement, "own");
  view
    .onAccept(() => {
      order.push("save");
      view.dispose();
      return pending.promise;
    })
    .onAccept(() => order.push("after disposal"));
  try {
    host.renderer.emit(press(accept.id));
    expect(order).toEqual(["save", "after disposal"]);
    expect(own).toHaveBeenCalledWith(pending.promise);
    let finished = false;
    const retirement = host.environment.retirement.settled().then(
      () => {
        finished = true;
      },
      (error: unknown) => {
        finished = true;
        return error;
      },
    );
    await Promise.resolve();
    expect(finished).toBe(false);
    pending.reject(failure);
    expect(await retirement).toBe(failure);
  } finally {
    pending.resolve(42);
    own.mockRestore();
    view.dispose();
    host.environment.dispose();
  }
});

test("request callbacks preserve eager order, bare receivers, and forEach additions and throws", () => {
  const { view, button, click } = setup(different());
  const order: string[] = [];
  const late = () => order.push("late");
  view
    .onAccept(function (this: unknown) {
      expect(this).toBeUndefined();
      order.push("first");
      view.onAccept(late);
      return 42;
    })
    .onAccept(() => order.push("second"));
  const failure = new Error("snapshot rejection callback");
  view
    .onReject(() => {
      order.push("throw");
      throw failure;
    })
    .onReject(() => order.push("not reached"));
  try {
    click(button("Accept"));
    expect(order).toEqual(["first", "second"]);
    click(button("Accept"));
    expect(order).toEqual(["first", "second", "first", "second", "late"]);
    expect(() => click(button("Reject"))).toThrow(failure);
    expect(order.at(-1)).toBe("throw");
    expect(order).not.toContain("not reached");
  } finally {
    view.dispose();
  }
});

test("mounted Reject callbacks deduplicate one original pending failure", async () => {
  const { view, host } = onEnvironment(different());
  const reject = requiredFixtureValue(
    all(view).find((node): node is Button => node instanceof Button && node.getText() === "Reject"),
    "snapshot review requires its Reject button",
  );
  const pending = Promise.withResolvers<number>();
  const failure = { snapshot: "discard failed" };
  const synchronousFailure = new Error("later reject callback failed");
  let reachedAfterThrow = false;
  view
    .onReject(() => pending.promise)
    .onReject(() => pending.promise)
    .onReject(() => {
      throw synchronousFailure;
    })
    .onReject(() => {
      reachedAfterThrow = true;
    });
  try {
    expect(() => host.renderer.emit(press(reject.id))).toThrow(synchronousFailure);
    expect(reachedAfterThrow).toBe(false);
    const retirement = host.environment.retirement.settled().then(
      () => ({ kind: "resolved" as const }),
      (error: unknown) => ({ kind: "rejected" as const, error }),
    );
    pending.reject(failure);
    expect(await retirement).toEqual({ kind: "rejected", error: failure });
  } finally {
    pending.resolve(42);
    view.dispose();
    host.environment.dispose();
  }
});

test("headless Accept and Reject observe a shared failure once", async () => {
  const { view, button, click } = setup(different());
  const pending = Promise.withResolvers<number>();
  const failure = { snapshot: "unavailable" };
  const log = spyOn(console, "error").mockImplementation(() => {});
  view.onAccept(() => pending.promise).onReject(() => pending.promise);
  try {
    click(button("Accept"));
    click(button("Reject"));
    pending.reject(failure);
    await Bun.sleep(0);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("[image-diff] action rejected:", failure);
  } finally {
    pending.resolve(42);
    log.mockRestore();
    view.dispose();
  }
});
