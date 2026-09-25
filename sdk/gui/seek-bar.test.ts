import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import type { WidgetEvent, WidgetId } from "../../sdk/platform/renderer/types.ts";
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
