import { expect, test } from "bun:test";
import type { UiEnvironment, UiScheduler } from "../platform/ui-environment.ts";
import { installDesktopEnvironment } from "./environment/internal/ui-environment.ts";
import { startPlaybackLoop } from "./midi-playback.ts";

function withUnpresentedClock(run: (advance: () => void, present: () => void) => void): void {
  const timers = new Set<() => void>();
  const frames = new Set<() => void>();
  const scheduler = {
    frame: (callback: () => void) => {
      frames.add(callback);
      return () => frames.delete(callback);
    },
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
    run(
      () => {
        const pending = [...timers];
        timers.clear();
        for (const callback of pending) callback();
      },
      () => {
        const pending = [...frames];
        frames.clear();
        for (const callback of pending) callback();
      },
    );
  } finally {
    release();
  }
}

test("MIDI clock reaches track end without a presented frame", () => {
  withUnpresentedClock((advance, present) => {
    let position = 0;
    let ends = 0;
    const clock: number[] = [];
    const ticks: number[] = [];
    const loop = startPlaybackLoop({
      backend: { playing: true, getPositionSec: () => position },
      midi: { duration: 2 },
      onClock: (pos) => clock.push(pos),
      onTick: (pos) => ticks.push(pos),
      onEnd: () => ends++,
    });

    advance();
    expect(clock).toEqual([0]);
    expect(ticks).toEqual([]);
    position = 1;
    advance();
    expect(clock).toEqual([0, 1]);
    present(); // First frame after restore catches the visual up to audio.
    expect(ticks).toEqual([1]);
    position = 1.02;
    present(); // Visuals can update again before the next clock timer.
    expect(ticks).toEqual([1, 1.02]);
    position = 2.5; // Audio clock advances while the window has no frames.
    advance();
    expect(ends).toBe(1);
    advance();
    expect(ends).toBe(1);
    loop.stop();
  });
});

test("stopping the MIDI clock cancels its pending end check", () => {
  withUnpresentedClock((advance, present) => {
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
    present();
    expect(ends).toBe(0);
  });
});
