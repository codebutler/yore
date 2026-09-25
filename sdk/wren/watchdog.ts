// The client half of the Wren watchdog (Wrench W3). Leaf module: no wasm, no
// DOM, injected timers, so bun tests drive it with a fake clock.
//
// A worker VM is "not responding" when it has computed for a whole budget
// without giving control back to the page, the way Windows judges a program
// that has not returned to its message loop. It gives control back by
// finishing an interpret, by calling a host method (it is parked until the
// reply), and by stopping in the debugger. Each of those ends the stretch;
// the next one starts a fresh budget. So a script parked in `Dialog.prompt`
// or `Timers.sleep`, an animation loop that sleeps every frame, and a program
// stopped at a breakpoint are never flagged, while `while (true) {}` is.
//
// The clock lives on the page, not in the VM: the worker cannot run a timer
// while it computes. Ending the run goes the other way, through the shared
// control block's ABORT word, which the VM's interrupt hook polls
// (vendor/wren/wren_host.c).

export type WatchdogTimers = {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

export type Watchdog = {
  /** An interpret was sent to the worker. */
  interpretStarted(): void;
  /** An interpret's result (or failure) came back. */
  interpretSettled(): void;
  /** The worker called a host method and is parked until the reply. */
  parked(): void;
  /** The reply was sent; the worker computes again. */
  unparked(): void;
  /** The debugger stopped (true) or resumed (false) the program. */
  debugPaused(paused: boolean): void;
  /** Give the current stretch a fresh budget and look again. */
  wait(): void;
  /** True between onNotResponding and the next yield, finish or wait. */
  notResponding(): boolean;
  dispose(): void;
};

export const DEFAULT_BUDGET_MS = 5000;

export function createWatchdog(opts: {
  budgetMs: number;
  onNotResponding(): void;
  onResponding(): void;
  timers?: WatchdogTimers;
}): Watchdog {
  const timers: WatchdogTimers = opts.timers ?? {
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle as number),
  };
  let busy = 0;
  let parkedCalls = 0;
  let paused = false;
  let expired = false;
  let disposed = false;
  let timer: unknown = null;

  const computing = () => busy > 0 && parkedCalls === 0 && !paused;

  function stopClock() {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  }

  function startClock() {
    stopClock();
    if (disposed || expired || !computing()) return;
    timer = timers.setTimeout(() => {
      timer = null;
      if (disposed || !computing()) return;
      expired = true;
      opts.onNotResponding();
    }, opts.budgetMs);
  }

  // Any yield or finish ends the stretch, and with it a not-responding spell.
  function yielded() {
    stopClock();
    if (expired) {
      expired = false;
      opts.onResponding();
    }
  }

  return {
    interpretStarted() {
      busy++;
      if (busy === 1) startClock();
    },
    interpretSettled() {
      busy = Math.max(0, busy - 1);
      yielded();
      startClock();
    },
    parked() {
      parkedCalls++;
      yielded();
    },
    unparked() {
      parkedCalls = Math.max(0, parkedCalls - 1);
      startClock();
    },
    debugPaused(value) {
      paused = value;
      if (value) yielded();
      else startClock();
    },
    wait() {
      if (!expired) return;
      expired = false;
      startClock();
    },
    notResponding: () => expired,
    // The VM is gone (Stop, worker death): a prompt about it is moot.
    dispose() {
      disposed = true;
      yielded();
    },
  };
}
