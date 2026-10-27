import { expect, test } from "bun:test";
import { ManualUiScheduler } from "../platform/ui-scheduler.ts";
import { startPlaybackLoop } from "./midi-playback.ts";

test("MIDI clock reaches track end without a presented frame", () => {
  const scheduler = new ManualUiScheduler();
  let position = 0;
  let ends = 0;
  const ticks: number[] = [];
  const loop = startPlaybackLoop({
    backend: { playing: true, getPositionSec: () => position },
    midi: { duration: 2 },
    scheduler,
    onTick: (pos) => ticks.push(pos),
    onEnd: () => ends++,
  });

  scheduler.advance(100);
  expect(ticks).toEqual([0]);
  position = 2.5; // Audio clock advances while the window has no frames.
  scheduler.advance(100);
  expect(ends).toBe(1);
  scheduler.advance(1000);
  expect(ends).toBe(1);
  loop.stop();
});

test("stopping the MIDI clock cancels its pending end check", () => {
  const scheduler = new ManualUiScheduler();
  let position = 0;
  let ends = 0;
  const loop = startPlaybackLoop({
    backend: { playing: true, getPositionSec: () => position },
    midi: { duration: 2 },
    scheduler,
    onEnd: () => ends++,
  });
  loop.stop();
  position = 3;
  scheduler.advance(1000);
  expect(ends).toBe(0);
});
