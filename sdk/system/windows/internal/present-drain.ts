// Draining a window's presentation queue under display links
// (`YORE_NATIVE_LOOP=appkit`). A display-synced present shows each frame on
// its own refresh, oldest first. Once one frame shows a refresh late (its
// turn ran past the compositor's deadline, or the host stalled), every
// frame after it, drawn one per refresh, waits behind it: the window shows
// each frame a refresh later than it could, for as long as frames keep
// coming. Measured on a 120 Hz panel: a slip that was never undone held
// frames 31.8 ms after their commit instead of 24.5 ms, and kept the
// drawable pool full, so each present blocked about a refresh waiting for a
// drawable. Leaving out one tick's draw lets the queued frame cover that
// refresh with no gap on screen, and the frames after it show a refresh
// sooner.
//
// How late a frame showed is its depth: the refreshes from the vsync it was
// drawn for to the one it was shown at. The least depth seen lately is what
// the display and compositor take for a frame drawn this late in a refresh;
// a frame shown deeper had a frame in front of it. A tick is left out only
// while frames are streaming and one is queued:
//   - the newest shown frame was drawn after the last tick left out (the
//     frames committed before it are already queued, and leaving out a
//     second tick for them would leave a refresh empty);
//   - it and the frame before it both showed deeper than that least depth,
//     each on the refresh right after the frame before it. A frame that
//     showed after an empty refresh was late itself, and a queue empties
//     on any refresh with no new frame, so nothing waits behind it; one
//     deep frame alone is as often a late one as a queue;
//   - the window drew on its last tick, so the next frame is on its way.
// A window that draws only now and then (a fling slowing down) seldom has
// a queue to drain: without these rules most of its skips left a refresh
// empty (measured: 29 of 40, then 11 of 14 with one deep frame enough).
//
// If leaving out a tick did leave a refresh with no new frame (the first
// frame after it showed with a refresh empty before it), there was no queue:
// frames drawn this late in a refresh show this deep. That depth becomes the
// least, and nothing is left out until a shallower frame is seen again.
//
// Pure: the host passes what `NativeSkiaWindow.frameTick` read.
// `localStorage["yore.native.drainDebug"]="1"` logs each decision
// (`[present-drain]`).

import type { WindowFrame } from "./frame-due.ts";

/** A window's newest frame shown (ms, media clock; zeros before the
 *  first): when it was committed, the vsync it was drawn for (0: no link),
 *  when it was shown, and when the shown frame before it was. */
export interface ShownFrame {
  readonly committed: number;
  readonly vsync: number;
  readonly at: number;
  readonly before: number;
}

export interface DrainFrame extends WindowFrame {
  readonly shown: ShownFrame;
}

/** How long a depth seen stays the least (ms): long enough to span a slip
 *  that persists, short enough that a window whose frames got slower to
 *  draw stops measuring against what its cheap frames managed. */
export const DRAIN_FLOOR_MS = 4000;

const SHORTEST_PERIOD_MS = 1000 / 480;
const LONGEST_PERIOD_MS = 1000 / 20;

export interface PresentDrain {
  /** Whether to leave this tick's frame out, asked only for a frame the
   *  window is about to present. `now` is the media clock. Once a tick is
   *  left out, every ask for that same vsync (a second turn in it, woken by
   *  input or another screen's tick) is too, counted once. */
  skip(frame: DrainFrame, now: number): boolean;
  /** Ticks left out, and those that left a refresh empty. */
  stats(): { readonly skips: number; readonly gaps: number };
}

export function createPresentDrain(log?: (line: string) => void): PresentDrain {
  // Depths of shown frames, by when they were shown, oldest first.
  const depths: { at: number; depth: number }[] = [];
  // The newest shown frame already counted, and the tick left out still
  // waiting for its first frame after it to show (null: none).
  let counted = 0;
  let pending: number | null = null;
  // The vsync of the tick left out, while its turns may still ask.
  let skippedVsync: number | null = null;
  // Frames counted in a row that showed deeper than the least before them,
  // each on the refresh after the one before.
  let streak = 0;
  let skips = 0;
  let gaps = 0;
  return {
    skip(frame, now) {
      if (frame.held) return false;
      const shown = frame.shown;
      const period = frame.target - frame.vsync;
      if (!(period >= SHORTEST_PERIOD_MS && period <= LONGEST_PERIOD_MS)) return false;
      if (skippedVsync !== null && Math.abs(frame.vsync - skippedVsync) < period / 2) return true;
      skippedVsync = null;
      if (shown.at <= 0 || shown.vsync <= 0 || shown.committed <= 0) return false;
      const depth = Math.round((shown.at - shown.vsync) / period);
      if (shown.committed > counted) {
        counted = shown.committed;
        // The first frame drawn after a tick left out: a refresh with no new
        // frame before it says the tick left a gap, not a queued frame. One
        // drawn later than the next tick or two (the window had nothing new)
        // says nothing.
        if (pending !== null && shown.committed > pending) {
          const next = shown.committed - pending < 2.5 * period;
          const gap = next && shown.before > 0 && shown.at - shown.before > 1.5 * period;
          pending = null;
          if (gap) {
            gaps++;
            depths.length = 0;
          }
          log?.(`[present-drain] after skip depth=${String(depth)} gap=${String(gap)}`);
        }
        let before = Infinity;
        for (const each of depths) before = Math.min(before, each.depth);
        const backToBack = shown.before > 0 && shown.at - shown.before < 1.5 * period;
        streak = backToBack && depth > before ? streak + 1 : 0;
        depths.push({ at: shown.at, depth });
      }
      while (depths.length > 1 && (depths[0]?.at ?? 0) < shown.at - DRAIN_FLOOR_MS) depths.shift();
      if (pending !== null) return false;
      if (streak < 2) return false;
      if (!(frame.committed > 0 && frame.vsync - frame.committed < period)) return false;
      let least = Infinity;
      for (const each of depths) least = Math.min(least, each.depth);
      if (!(depth > least)) return false;
      pending = now;
      streak = 0;
      skippedVsync = frame.vsync;
      skips++;
      log?.(`[present-drain] skip depth=${String(depth)} least=${String(least)}`);
      return true;
    },
    stats: () => ({ skips, gaps }),
  };
}
