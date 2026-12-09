// How the standalone run loops (window.ts) space their turns: by the display
// while there is something to do, by the OS's input otherwise.
//
// A busy turn (input arrived, a window drew, the GPU was still busy with two
// frames, a frame callback waits) is followed by the next one a display
// interval after the time this one was due, never sooner: a turn that ran
// past that is followed at once, one that took less waits out the rest.
// Counting from when the turn was due, not when its timer fired, keeps a
// timer's lateness from adding up turn after turn. A display interval is the
// window's screen's (`NativeWindowHost.refreshRate`, the maximum of an
// adaptive screen), 60 Hz when the host cannot tell.
//
// An idle turn (none of that) is followed when the scheduler's next timer is
// due, or after `IDLE_POLL_MS`, whichever comes first: the loop still has to
// ask the OS for input, as the host has no way to wait for it without also
// stopping the JavaScript event loop (image and text-layout completions,
// timers) that the app depends on.
//
// The desktop (scripts/native/desktop.ts) paces differently on purpose: one
// renderer, frames scheduled through its own `scheduler.frame`, a 4 ms pump.

/** The refresh rate assumed when the host cannot tell, Hz. */
export const FALLBACK_REFRESH_HZ = 60;

/** How long an idle loop waits before asking the OS for input again, ms: one
 *  60 Hz frame, so the first input after a pause waits at most that long
 *  before its turn. `YORE_NATIVE_IDLE_POLL_MS` changes it for a measurement. */
export const IDLE_POLL_MS = 1000 / 60;

/** How often the loop asks the host for the display's refresh rate again, ms
 *  (a window may move to another screen). */
export const REFRESH_READ_MS = 1000;

/** One display interval, ms, for `refreshRate` Hz (null: unknown). */
export function displayPeriodMs(refreshRate: number | null): number {
  const hz =
    refreshRate !== null && Number.isFinite(refreshRate) && refreshRate >= 20 && refreshRate <= 480
      ? refreshRate
      : FALLBACK_REFRESH_HZ;
  return 1000 / hz;
}

export interface TurnPacing {
  /** Whether the turn had something to do (see above). */
  readonly busy: boolean;
  /** When the turn was due (`performance.now()` time: what the previous
   *  `nextTurnDue` said), and now. */
  readonly due: number;
  readonly now: number;
  /** One display interval, ms. */
  readonly periodMs: number;
  /** Ms until the scheduler next has work (`ManualUiScheduler.nextDue`). */
  readonly nextDueMs: number | null;
  /** The idle poll, ms (`IDLE_POLL_MS` by default). */
  readonly idleMs?: number;
}

/** When the next turn is due (`performance.now()` time). */
export function nextTurnDue(turn: TurnPacing): number {
  if (turn.busy) return Math.max(turn.now, turn.due + turn.periodMs);
  return turn.now + Math.max(0, Math.min(turn.idleMs ?? IDLE_POLL_MS, turn.nextDueMs ?? Infinity));
}

/** The display interval, read again from `refreshRate` every
 *  `REFRESH_READ_MS`. */
export function createDisplayPeriod(
  refreshRate: () => number | null,
  now: () => number = () => performance.now(),
): () => number {
  let period = displayPeriodMs(null);
  let readAt = -Infinity;
  return () => {
    const time = now();
    if (time - readAt >= REFRESH_READ_MS) {
      readAt = time;
      period = displayPeriodMs(refreshRate());
    }
    return period;
  };
}
