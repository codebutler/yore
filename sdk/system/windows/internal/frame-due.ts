// Whether a window's frame is due in this turn, under display links
// (`YORE_NATIVE_LOOP=appkit`). Each window's link ticks for its own screen's
// vsyncs: two screens out of phase, or at different rates (a 120 Hz panel
// and a 60 Hz display), tick at different times, and every tick wakes the
// loop. A window is drawn once per vsync of its own screen, so a turn woken
// by another screen's tick does not commit a second frame for the same
// vsync (which the GPU would queue behind the first, or drop). Pure: the
// host passes what `NativeSkiaWindow.frameTick` read.

/** A window's own link tick and its newest commit (ms, media clock). */
export interface WindowFrame {
  readonly vsync: number;
  readonly target: number;
  readonly committed: number;
  readonly held: boolean;
}

// Display intervals outside these are no link's (a tick not yet taken, or a
// clock read wrong): the window is drawn, as without a link.
const SHORTEST_PERIOD_MS = 1000 / 480;
const LONGEST_PERIOD_MS = 1000 / 20;
// A link that has not ticked for this many of its intervals is paused, or
// its window left the screen: the window is drawn, as without a link.
const STALE_PERIODS = 4;

/** Whether `frame`'s window has not committed since the newest vsync of its
 *  screen at `now`: the vsync its link last ticked for, carried forward by
 *  whole intervals, so a window whose own tick for this vsync has not been
 *  delivered yet (another window's woke the loop first) is still due. A
 *  window that owes a held resize is always due, and so is one with no
 *  usable tick (none yet, a paused or stale link, an implausible interval). */
export function frameDue(frame: WindowFrame, now: number): boolean {
  if (frame.held) return true;
  if (frame.vsync <= 0 || frame.committed <= 0) return true;
  const period = frame.target - frame.vsync;
  if (!(period >= SHORTEST_PERIOD_MS && period <= LONGEST_PERIOD_MS)) return true;
  const age = now - frame.vsync;
  if (age < 0 || age > STALE_PERIODS * period) return true;
  const latest = frame.vsync + Math.floor(age / period) * period;
  return frame.committed < latest;
}
