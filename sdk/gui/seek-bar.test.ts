import { expect, test } from "bun:test";
import { RecordingRenderer } from "./widget-kernel.ts";
import type { WidgetEvent, WidgetId } from "../platform/renderer/types.ts";
import { createSeekBar } from "./seek-bar.ts";

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

function drag(
  id: WidgetId,
  phase: "start" | "move" | "end" | "cancel",
  clientX: number,
): Extract<WidgetEvent, { type: "drag" }> {
  return {
    type: "drag",
    id,
    phase,
    pointerId: 1,
    pointerType: "mouse",
    startX: 20,
    startY: 6,
    clientX,
    clientY: 6,
    deltaX: clientX - 20,
    deltaY: 0,
    stepX: clientX - 20,
    stepY: 0,
    bounds: { left: 20, top: 0, right: 120, bottom: 12, width: 100, height: 12 },
    modifiers,
  };
}

test("retained seek bar scrubs through the renderer drag contract", () => {
  const calls: string[] = [];
  const seek = createSeekBar({
    ariaLabel: "Movie position",
    onScrubStart: () => calls.push("start"),
    onScrub: (value) => calls.push(`scrub:${value}`),
    onScrubEnd: (value) => calls.push(`end:${value}`),
  }).setMax(10);
  const fill = seek.childNodes[0];
  const renderer = new RecordingRenderer();

  expect(seek.state.semantics).toMatchObject({
    role: "slider",
    label: "Movie position",
    orientation: "horizontal",
    valueMin: 0,
    valueMax: 10,
    valueNow: 0,
  });
  expect(seek.state.interactions.drag).toBe(true);
  expect(fill.state.layout.width).toEqual({ unit: "percent", value: 0 });

  seek.mount(renderer, "seek-bar");
  expect(renderer.emit(drag(seek.id, "start", 45))).toEqual({ type: "prevent-default" });
  expect(seek.isScrubbing()).toBe(true);
  expect(seek.getValue()).toBe(3);
  expect(seek.state.paint.background).toEqual({ token: "accent", opacity: 0.08 });
  expect(fill.state.layout.width).toEqual({ unit: "percent", value: 30 });

  seek.setValue(1);
  expect(seek.getValue()).toBe(3);
  expect(renderer.emit(drag(seek.id, "move", 100))).toEqual({ type: "prevent-default" });
  expect(seek.getValue()).toBe(8);
  expect(renderer.emit(drag(seek.id, "end", 100))).toEqual({ type: "consume" });
  expect(seek.isScrubbing()).toBe(false);
  expect(seek.state.paint.background).toEqual({ token: "accent", opacity: 0.04 });
  expect(calls).toEqual(["start", "scrub:3", "scrub:8", "end:8"]);

  seek.dispose();
});

test("seek bar ignores drag streams while disabled by a zero maximum", () => {
  let started = false;
  const seek = createSeekBar({ onScrubStart: () => (started = true) });
  const renderer = new RecordingRenderer();
  seek.mount(renderer, "disabled-seek-bar");

  expect(renderer.emit(drag(seek.id, "start", 80))).toEqual({ type: "ignored" });
  expect(started).toBe(false);
  expect(seek.isScrubbing()).toBe(false);
  expect(seek.getValue()).toBe(0);

  seek.dispose();
});

test("seek bar retains fractional units and formats accessible values during scrubbing", () => {
  const values: number[] = [];
  const seek = createSeekBar({
    step: 0.001,
    formatValue: (value, max) => `${value.toFixed(3)} of ${max.toFixed(3)} seconds`,
    onScrub: (value) => values.push(value),
  })
    .setMax(1.999)
    .setValue(0.125);
  const renderer = new RecordingRenderer();
  seek.mount(renderer, "fractional-seek-bar");
  expect(seek.state.semantics).toMatchObject({
    valueNow: 0.125,
    valueMax: 1.999,
    valueText: "0.125 of 1.999 seconds",
  });
  renderer.emit(drag(seek.id, "start", 70));
  expect(values).toEqual([1]);
  expect(seek.state.semantics.valueText).toBe("1.000 of 1.999 seconds");
  seek.setValue(0.5);
  expect(seek.state.semantics.valueNow).toBe(1);
  renderer.emit(drag(seek.id, "end", 120));
  seek.setValue(3);
  expect(seek.state.semantics.valueNow).toBe(1.999);
  expect(seek.state.semantics.valueText).toBe("1.999 of 1.999 seconds");
  seek.dispose();
});
