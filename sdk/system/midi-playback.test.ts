import { expect, test } from "bun:test";
import type { UiEnvironment, UiScheduler } from "../platform/ui-environment.ts";
import { installDesktopEnvironment } from "./environment/internal/ui-environment.ts";
import { startPlaybackLoop } from "./midi-playback.ts";

function withUnpresentedClock(run: (advance: () => void) => void): void {
  const timers = new Set<() => void>();
  const scheduler = {
    frame: () => () => {}, // A minimized window receives no presentation frame.
    delay: (_milliseconds: number, callback: () => void) => {
      timers.add(callback);
      return () => timers.delete(callback);
    },
  } as UiScheduler;
  const release = installDesktopEnvironment({
    disposed: false,
    services: { scheduler },
  } as UiEnvironment);
  try {
    run(() => {
      const pending = [...timers];
      timers.clear();
      for (const callback of pending) callback();
    });
  } finally {
    release();
  }
}

test("MIDI clock reaches track end without a presented frame", () => {
  withUnpresentedClock((advance) => {
    let position = 0;
    let ends = 0;
    const ticks: number[] = [];
    const loop = startPlaybackLoop({
      backend: { playing: true, getPositionSec: () => position },
      midi: { duration: 2 },
      onTick: (pos) => ticks.push(pos),
      onEnd: () => ends++,
    });

    advance();
    expect(ticks).toEqual([0]);
    position = 2.5; // Audio clock advances while the window has no frames.
    advance();
    expect(ends).toBe(1);
    advance();
    expect(ends).toBe(1);
    loop.stop();
  });
});

test("stopping the MIDI clock cancels its pending end check", () => {
  withUnpresentedClock((advance) => {
    let position = 0;
    let ends = 0;
    const loop = startPlaybackLoop({
      backend: { playing: true, getPositionSec: () => position },
      midi: { duration: 2 },
      onEnd: () => ends++,
    });
    loop.stop();
    position = 3;
    advance();
    expect(ends).toBe(0);
  });
});
