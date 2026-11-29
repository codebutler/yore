import { widgetKernel } from "../widget-kernel-access.ts";
import { recordingEnvironment } from "../../test-environment.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { signal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { accentColor, fr, maxContentLength, px } from "./widget.ts";
import { colorPaint } from "../../canvas-surface.ts";

const bounds = { left: 0, top: 0, right: 40, bottom: 30, width: 40, height: 30 };
const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

test("onHoverChange projects pointer entry and exit into value-only samples", () => {
  const renderer = new RecordingRenderer();
  const changes: Array<{ hovered: boolean; x: number; y: number }> = [];
  const box = new Box().onHoverChange((hovered, sample) => {
    changes.push({ hovered, x: sample.x, y: sample.y });
  });
  widgetKernel(box).mount(renderer, "root");

  const emit = (phase: "enter" | "move" | "leave", clientX: number, clientY: number) =>
    renderer.emit({
      type: "pointer",
      id: box.id,
      phase,
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: 0,
      clientX,
      clientY,
      movementX: 0,
      movementY: 0,
      pressure: 0,
      bounds,
      modifiers,
    });

  emit("enter", 4, 6);
  emit("move", 8, 10);
  emit("leave", 12, 14);

  expect(changes).toEqual([
    { hovered: true, x: 4, y: 6 },
    { hovered: false, x: 12, y: 14 },
  ]);
});

test("background pulse remains typed and reactive", () => {
  const active = signal(false);
  const from = accentColor(0.1);
  const to = accentColor(0.4);
  const box = new Box().pulseColors(from, to, 1400).bindBackgroundPulse(active);

  expect(widgetKernel(box).state.paint.animation).toBeUndefined();
  active.set(true);
  expect(widgetKernel(box).state.paint.animation).toEqual({
    kind: "background-pulse",
    durationMs: 1400,
    from: colorPaint(from),
    to: colorPaint(to),
  });
  // New colours reach a pulse that is already running.
  const warm = accentColor(0.6);
  box.pulseColors(from, warm, 900);
  expect(widgetKernel(box).state.paint.animation).toEqual({
    kind: "background-pulse",
    durationMs: 900,
    from: colorPaint(from),
    to: colorPaint(warm),
  });
  active.set(false);
  expect(widgetKernel(box).state.paint.animation).toBeUndefined();
});

test("motion frames can animate one translation axis without disturbing the other", async () => {
  const box = new Box().translate(3, 4);
  await box.exit({ opacity: 0, translateY: -4 }, 0);

  expect(widgetKernel(box).state.paint.opacity).toBe(0);
  expect(widgetKernel(box).state.paint.transform).toMatchObject({ translateX: 3, translateY: -4 });
});

test("enter restores the exact resting paint state after its opening frame", () => {
  const { environment, renderer, scheduler } = recordingEnvironment(320, false);
  const box = new Box().transformOrigin("left", "top");
  environment.mount(box);

  box.enter({ opacity: 0, scale: 0.94 }, 120);

  expect(renderer.batches.at(-1)).toMatchObject([
    {
      type: "paint",
      changes: {
        motion: undefined,
        opacity: 0,
        transform: { originX: "left", originY: "top", scaleX: 0.94, scaleY: 0.94 },
      },
    },
  ]);

  scheduler.advance(16);

  expect(widgetKernel(box).state.paint.opacity).toBeUndefined();
  expect(widgetKernel(box).state.paint.transform).toEqual({ originX: "left", originY: "top" });
  expect(widgetKernel(box).state.paint.motion).toEqual({
    properties: ["opacity", "transform"],
    durationMs: 120,
    easing: "ease-out",
    delayMs: 0,
  });
  environment.dispose();
});

test("flex shorthand accepts unitless zero as a typed zero-length basis", () => {
  const box = new Box().flex("1 1 0");

  expect(widgetKernel(box).state.layout).toMatchObject({ grow: 1, shrink: 1, basis: px(0) });
});

test("normalWhitespace overrides inherited pre-wrap with explicit normal state", () => {
  const box = new Box().preWrap().normalWhitespace();

  expect(widgetKernel(box).state.paint.typography).toEqual({
    nowrap: false,
    pre: false,
    preLine: false,
    preWrap: false,
  });
});

test("nowrap keeps a pre-wrap widget's breaks and spaces, and false puts pre-wrap back", () => {
  const box = new Box().preWrap();
  box.nowrap(true);
  expect(box.isNowrap()).toBe(true);
  expect(widgetKernel(box).state.paint.typography).toMatchObject({
    nowrap: true,
    pre: true,
    preWrap: false,
  });
  // A replay of the same value changes nothing.
  box.nowrap(true);
  expect(widgetKernel(box).state.paint.typography).toMatchObject({
    nowrap: true,
    pre: true,
    preWrap: false,
  });
  box.nowrap(false);
  expect(box.isNowrap()).toBe(false);
  expect(widgetKernel(box).state.paint.typography).toMatchObject({ nowrap: false, preWrap: true });
  expect(widgetKernel(box).state.paint.typography?.pre).toBeFalsy();
});

test("nowrap on a widget that does not preserve whitespace adds nothing else, and false does not force pre-wrap", () => {
  const box = new Box().size(13);
  box.nowrap(true);
  expect(widgetKernel(box).state.paint.typography).toEqual({ size: 13, nowrap: true });
  box.nowrap(false);
  expect(box.isNowrap()).toBe(false);
  expect(widgetKernel(box).state.paint.typography?.preWrap).toBeFalsy();
  expect(widgetKernel(box).state.paint.typography?.pre).toBeFalsy();
  // Without a prior nowrap(true), false leaves the whitespace mode alone.
  const kept = new Box().preWrap().nowrap(false);
  expect(widgetKernel(kept).state.paint.typography).toMatchObject({ nowrap: false, preWrap: true });
});

test("grid tracks preserve intrinsic max-content sizing", () => {
  const box = new Box().gridTracks([maxContentLength(), fr(1)]);

  expect(widgetKernel(box).state.layout.columnTracks).toEqual([
    { unit: "max-content" },
    { unit: "fraction", value: 1 },
  ]);
});

test("an explicit accessible name beats the widget's own, and empty gives it back", () => {
  const box = new Box();
  box.ariaLabel("");
  expect(box.getAriaLabel()).toBe("");
  const button = new Button().look("icon").icon("close");
  button.text("Save");
  expect(button.getAriaLabel()).toBe("Save");
  button.ariaLabel("Divide");
  button.text("Store");
  expect(button.getAriaLabel()).toBe("Divide");
  button.ariaLabel("");
  expect(button.getAriaLabel()).toBe("Store");
});
