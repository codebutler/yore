import { describe, expect, test } from "bun:test";

import { frameDue, type WindowFrame } from "./frame-due.ts";

const at = (vsync: number, period: number, committed: number, held = false): WindowFrame => ({
  vsync,
  target: vsync + period,
  committed,
  held,
});

// Draws each window once per vsync of its own screen, over `turns` (the
// times ticks woke the loop): the commits, per window.
// `lag`: how long after its vsync the window's own tick is delivered.
function run(
  windows: { period: number; phase: number; lag?: number }[],
  turns: number[],
): number[] {
  const commits = windows.map(() => 0);
  const committed = windows.map(() => 0);
  for (const now of turns) {
    windows.forEach((window, index) => {
      // The newest tick its link has delivered by `now`.
      const delivered = now - (window.lag ?? 0);
      const vsync =
        window.phase + Math.floor((delivered - window.phase) / window.period) * window.period;
      if (frameDue(at(vsync, window.period, committed[index] ?? 0), now)) {
        // Counted over one second, once every link has ticked.
        if (now >= 1100 && now < 2100) commits[index] = (commits[index] ?? 0) + 1;
        committed[index] = now + 0.5;
      }
    });
  }
  return commits;
}

// Every tick of every window wakes a turn (ms after its vsync).
// From a media clock at 1 s (0 is "no tick").
function ticks(windows: { period: number; phase: number }[]): number[] {
  const all: number[] = [];
  for (const window of windows)
    for (let vsync = window.phase; vsync < 2200; vsync += window.period) all.push(vsync + 0.2);
  return all.sort((a, b) => a - b);
}

describe("frameDue", () => {
  test("a window that committed since its screen's vsync is not due again", () => {
    expect(frameDue(at(1000, 16.667, 1001), 1008)).toBe(false);
    expect(frameDue(at(1000, 16.667, 999), 1008)).toBe(true);
  });

  test("its own tick for this vsync not delivered yet still makes it due", () => {
    // The same screen: another window's tick woke the loop at 1017.0, and
    // this window's tick for 1016.7 is still on its way.
    expect(frameDue(at(1000, 16.667, 1001), 1017.0)).toBe(true);
  });

  test("a held resize, no tick, or a stale link draws as without a link", () => {
    expect(frameDue(at(1000, 16.667, 1001, true), 1002)).toBe(true);
    expect(frameDue({ vsync: 0, target: 0, committed: 5, held: false }, 1002)).toBe(true);
    expect(frameDue(at(1000, 16.667, 1001), 1100)).toBe(true);
    expect(frameDue(at(1000, 400, 1001), 1002)).toBe(true);
  });

  test("two screens out of phase each get one frame per vsync of their own", () => {
    const windows = [
      { period: 16.667, phase: 1000 },
      { period: 16.667, phase: 1008.3 },
    ];
    // 60 vsyncs each in a second; every tick of both wakes a turn.
    expect(run(windows, ticks(windows))).toEqual([60, 60]);
  });

  test("a 120 Hz and a 60 Hz screen each get their own rate, not the faster", () => {
    const windows = [
      { period: 8.333, phase: 1000 },
      { period: 16.667, phase: 1003 },
    ];
    const [fast, slow] = run(windows, ticks(windows));
    expect(fast).toBe(120);
    expect(slow).toBe(60);
  });

  test("two windows on one screen are both drawn on the turn one tick woke", () => {
    // The second window's own tick lands after the first's has woken the
    // turn: it is drawn on that turn all the same, not every other vsync.
    const windows = [
      { period: 16.667, phase: 1000 },
      { period: 16.667, phase: 1000, lag: 1 },
    ];
    // Ticks for one vsync are one wake: a turn per vsync, both drawn on it.
    const turns: number[] = [];
    for (let vsync = 1000; vsync < 2200; vsync += 16.667) turns.push(vsync + 0.2);
    expect(run(windows, turns)).toEqual([60, 60]);
  });
});
