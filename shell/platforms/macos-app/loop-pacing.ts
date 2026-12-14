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
// After an idle turn (none of that) the loop waits for a reason to run the
// next (`waitWhileIdle`): work scheduled or a window invalidated wakes it at
// once (`createLoopWake`), and every `IDLE_CHECK_MS` it asks the host,
// cheaply, whether OS input waits. It cannot sleep until that input
// arrives: AppKit hands events to the main thread only while it pumps, and
// that thread waits in the JavaScript event loop, which nothing in the OS
// signals when an event is queued: AppKit's own event thread receives the
// window server's messages, so a watch on the app's mach ports sees nothing
// arrive, and the session's input counters lag by tens of milliseconds. So
// the check is a poll, but one that takes the OS's events into the app's
// queue and reads its length, not a whole turn. Every `IDLE_TURN_MS` a whole turn
// runs anyway, for what no check sees (a reduced-motion change, a menu).
//
// With the native idle wait (`YORE_NATIVE_LOOP=appkit`) the display paces
// busy turns instead: each window has a display link (`frameRate`), whose
// tick wakes the wait, and a turn runs per tick, its frame callbacks given
// the tick's target time (`waitForTick`, `nextLinkRate`). Nothing then runs
// on a timer while something needs frames, and the links stop two ticks
// after nothing does, leaving the idle wait above.
//
// The desktop (scripts/native/desktop.ts) paces differently on purpose: one
// renderer, frames scheduled through its own `scheduler.frame`, a 4 ms pump.
// It has no native idle wait, so it keeps that pump.

/** The refresh rate assumed when the host cannot tell, Hz. */
export const FALLBACK_REFRESH_HZ = 60;

/** How long a loop that can only poll with whole turns (scriptc's
 *  `runStandaloneWindow`) waits after an idle one, ms: one 60 Hz frame. */
export const IDLE_POLL_MS = 1000 / 60;

/** How long an idle loop waits before asking the host for input again, ms:
 *  the first input after a pause waits at most this long before its turn.
 *  `YORE_NATIVE_IDLE_POLL_MS` changes it for a measurement. */
export const IDLE_CHECK_MS = 8;

/** The longest an idle loop goes without a whole turn, ms. */
export const IDLE_TURN_MS = 250;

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

/** The shortest wait a timer gives, ms. Bun's `setTimeout`, like Node's,
 *  fires about 1.3 ms after any request from 0 to 1.5 ms (measured 1.25–1.29
 *  mean on an M1 Pro, stock and canary Bun), and later than asked above it. */
export const TIMER_FLOOR_MS = 1.5;

/** How the loop waits `ms` for its next turn after a `busy` one (see
 *  `TurnPacing`): a timer, or, for a busy turn's wait shorter than a timer
 *  can give, the end of the current event loop pass (`setImmediate`:
 *  workers' messages and due timers still run first). A turn that presents
 *  usually ends a fraction of a millisecond before the next is due, because
 *  its present waited for the display. A timer turned that fraction into
 *  1.3 ms of nothing every frame, and a turn that ran late into 1.3 ms more.
 *  Starting such a turn early is harmless: its own present waits for the
 *  display again, and a busy turn's next is due a display interval later
 *  (`nextTurnDue`), so busy turns cannot outrun the display. Any other turn
 *  waits on the timer, however short its wait: an idle turn's next is due
 *  when the scheduler's next timer is, and a timer that keeps falling due a
 *  millisecond ahead would otherwise run turn after turn with nothing to
 *  do. */
export function turnWait(ms: number, busy: boolean): "timer" | "immediate" {
  return busy && ms < TIMER_FLOOR_MS ? "immediate" : "timer";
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

/** Wakes a run loop's wait early. `sleep` resolves after `ms`, or as soon as
 *  `wake` is called while it waits; a wake with no wait pending is dropped
 *  (the turn that follows reads the state it was about). */
export interface LoopWake {
  readonly wake: () => void;
  readonly sleep: (ms: number) => Promise<void>;
}

export function createLoopWake(
  timers: {
    set(fn: () => void, ms: number): unknown;
    clear(handle: unknown): void;
  } = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (handle) => {
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    },
  },
): LoopWake {
  let waiting: (() => void) | null = null;
  return {
    wake: () => {
      const done = waiting;
      waiting = null;
      done?.();
    },
    sleep: (ms) => {
      return new Promise<void>((resolve) => {
        const timer = timers.set(() => {
          waiting = null;
          resolve();
        }, ms);
        waiting = () => {
          timers.clear(timer);
          resolve();
        };
      });
    },
  };
}

export interface IdleLoop {
  /** A wake-aware sleep (`LoopWake.sleep`). */
  readonly sleep: (ms: number) => Promise<void>;
  /** The cheap check: true when a whole turn is wanted now. */
  check(): boolean;
  /** Ms until the scheduler next has work (`ManualUiScheduler.nextDue`). */
  nextDueMs(): number | null;
  closed(): boolean;
  now(): number;
  /** `IDLE_CHECK_MS` and `IDLE_TURN_MS` by default. */
  checkMs?: number;
  turnMs?: number;
}

/** Waits after an idle turn until the next turn is wanted: `check` says so,
 *  the loop closed, or `turnMs` passed. Each wait is the check interval or
 *  the time until the scheduler's next timer, whichever is sooner. Returns
 *  how many checks it made. */
export async function waitWhileIdle(loop: IdleLoop): Promise<number> {
  const checkMs = loop.checkMs ?? IDLE_CHECK_MS;
  const turnMs = loop.turnMs ?? IDLE_TURN_MS;
  const start = loop.now();
  let checks = 0;
  for (;;) {
    const left = turnMs - (loop.now() - start);
    if (left <= 0) return checks;
    await loop.sleep(Math.max(0, Math.min(checkMs, loop.nextDueMs() ?? Infinity, left)));
    if (loop.closed()) return checks;
    checks++;
    if (loop.check()) return checks;
  }
}

/** How many ticks the display links keep running with nothing to do before
 *  they stop (a worker canvas commits its next frame within this, or the
 *  idle wait takes over). */
export const LINK_GRACE_TICKS = 2;

/** What the display links do after a turn (`NativeWindowHost.frameRate`):
 *  run at the display's full rate while there is something to do (input, a
 *  frame callback, a draw) and through the grace ticks after, then stop.
 *  The grace ticks keep the full rate: a worker canvas commits its next
 *  frame during the wait, so its turns end with nothing to do, and a slower
 *  rate there would halve its animation. `idleTicks` counts the turns in a
 *  row with nothing to do. `resumed`: the links were paused and run again,
 *  so a tick recorded before they paused (one the last grace turn never
 *  took) is no frame to draw now: the loop waits for one newer than the
 *  newest it can see. */
export function nextLinkRate(
  demand: boolean,
  idleTicks: number,
): { readonly rate: "running" | "paused"; readonly idleTicks: number; readonly resumed: boolean } {
  if (demand) return { rate: "running", idleTicks: 0, resumed: idleTicks > LINK_GRACE_TICKS };
  const idle = idleTicks + 1;
  return { rate: idle <= LINK_GRACE_TICKS ? "running" : "paused", idleTicks: idle, resumed: false };
}

/** A display link's tick (`NativeSkiaApp.frame`), media clock, ms. */
export interface LinkTick {
  readonly generation: number;
  readonly vsync: number;
  readonly target: number;
}

/** What `waitForTick` read: a link's tick, and whether a window owes the
 *  frame of a held resize (`NativeFrameTick.held`). */
export interface LinkFrame extends LinkTick {
  readonly held?: boolean;
}

export interface TickWait {
  /** A wake-aware sleep (`LoopWake.sleep`): the native wait wakes it for a
   *  tick, input, or work JavaScript scheduled. */
  readonly sleep: (ms: number) => Promise<void>;
  /** The newest tick. */
  frame(): LinkFrame;
  /** The generation the last turn ran for. */
  readonly seen: number;
  /** When a turn last committed a frame (media clock, ms). A tick whose
   *  vsync is not after it is for an interval that already has its frame:
   *  the loop does not catch up on ticks a long turn missed, which would
   *  queue a second frame for one vsync, and every frame after it a vsync
   *  later than it need be. */
  readonly lastCommit: number;
  /** One pass of the event loop (`setImmediate`), taken before every turn
   *  even when a tick is already waiting, so workers' messages and due
   *  timers run between turns. */
  readonly yieldTurn: () => Promise<void>;
  /** How long to wait for a tick before a turn runs anyway, ms: a window
   *  whose link never ticks (minimized, hidden: no display shows it) still
   *  gets its turns. */
  readonly fallbackMs: number;
  closed(): boolean;
  now(): number;
}

/** Waits for a display link's next tick: the tick, `"held"` once a window
 *  owes the frame of a held resize, or null once `fallbackMs` passed
 *  without either (or the loop closed). Other wakes (input, scheduled work)
 *  are folded into the tick's turn, which reads them.
 *
 *  A hold can begin while this waits: an animated zoom's step opens it in
 *  SDL's event watch, inside the run loop the native wait turns. No tick can
 *  come while it lasts (the wait stays off the run loop until the frame is
 *  presented), so the step's input wake ends the wait at once, and the turn
 *  draws the frame of the new size. */
export async function waitForTick(wait: TickWait): Promise<LinkTick | "held" | null> {
  const deadline = wait.now() + wait.fallbackMs;
  await wait.yieldTurn();
  for (;;) {
    const tick = wait.frame();
    if (tick.held) return "held";
    if (tick.generation !== wait.seen && tick.vsync > wait.lastCommit) return tick;
    const left = deadline - wait.now();
    if (left <= 0 || wait.closed()) return null;
    await wait.sleep(left);
  }
}

/** A tick's display interval, ms (its target less the vsync it ticked
 *  for), or one 60 Hz frame for a tick that cannot say. */
export function tickPeriodMs(tick: LinkTick): number {
  const period = tick.target - tick.vsync;
  return period >= 1000 / 480 && period <= 1000 / 20 ? period : 1000 / FALLBACK_REFRESH_HZ;
}

/** How long the loop waits before the turn that draws a held frame (a
 *  window owes the OS the frame of a held resize): none for a new hold; a
 *  quarter of a display interval when the turn taken for the hold at
 *  `heldAt` committed nothing since (`newestCommit`, media clock): the
 *  window could not present yet (both drawables in flight, or a step's
 *  revision still on its way). Then the GPU frees a drawable within an
 *  interval, so polling a few times in it shows the frame no later than a
 *  tick would, without a whole turn every millisecond. A wake (input)
 *  still ends the wait. */
export function heldWaitMs(heldAt: number | null, newestCommit: number, periodMs: number): number {
  if (heldAt === null || newestCommit >= heldAt) return 0;
  return periodMs / 4;
}
