// The worker's own frame clock, for a canvas the platform presents itself
// (not display-paced): it draws once per animation frame while it runs, and
// stops when the session is suspended or ended. Pure: the scheduler is
// handed in, so `bun test` drives it.

/** A clock that calls `draw` once per scheduled frame while it runs. */
export interface FrameLoop {
  /** Starts (true) or stops (false) the clock; repeating either is harmless. */
  run(on: boolean): void;
  /** Whether a frame is scheduled. */
  readonly running: boolean;
}

/** `schedule` asks for one callback on the next frame. `draw` returns false
 *  to stop the clock for good (the engine failed or ended). */
export function createFrameLoop(
  schedule: (fn: () => void) => void,
  draw: () => boolean,
): FrameLoop {
  let wanted = false;
  // A callback is outstanding: stopping and starting again before it fires
  // must not schedule a second one, or the loop would draw twice a frame.
  let pending = false;
  const tick = () => {
    pending = false;
    if (!wanted) return;
    if (!draw()) {
      wanted = false;
      return;
    }
    pending = true;
    schedule(tick);
  };
  return {
    run(on) {
      wanted = on;
      if (!on || pending) return;
      pending = true;
      schedule(tick);
    },
    get running() {
      return wanted && pending;
    },
  };
}
