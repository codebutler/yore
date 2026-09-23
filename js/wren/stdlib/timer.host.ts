// The host side of Timer and TimerHandle (timer.ts): one set of timers per
// VM. The clock is injected — the stdlib's plain one for Scribe and
// droplets; a Wrench run's goes through its app's process record, so End
// and killApp sweep it, and it routes each tick through the run's event
// queue (`tick`). A timer belongs to whoever `owner()` names when it is made
// (a Wrench form), so a form's timers stop when it unloads.

import { implement, type Instance } from "../bindings/define.ts";
import type { WrenCallback } from "../bindings/types.ts";
import { Timer, TimerHandle } from "./timer.ts";

export interface TimerClock {
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
}

/** One timer as the host keeps it. */
export interface HostTimer {
  readonly id: number;
  readonly kind: "every" | "after";
  ms: number;
  enabled: boolean;
  readonly owner: string | null;
  live: boolean;
  timeout: number | null;
  readonly handle: Instance<typeof TimerHandle>;
}

export interface TimerHooks {
  /** Who owns a timer made now; null for nobody (it runs until the end). */
  owner?(): string | null;
  /** Deliver one tick: call `fire` (which queues the block). The default
   *  fires at once. */
  tick?(timer: HostTimer, fire: () => void): void;
  /** `localStorage["yore.wrench.runDebug"]`-style tracing. */
  debug?(...args: unknown[]): void;
}

export function createTimers(clock: TimerClock, hooks: TimerHooks = {}) {
  const timers = new Map<number, HostTimer>();
  const blocks = new Map<number, WrenCallback<Record<string, never>>>();
  let serial = 0;

  function arm(t: HostTimer): void {
    if (t.timeout !== null) clock.clearTimeout(t.timeout);
    t.timeout = null;
    if (!t.live || !t.enabled) return;
    t.timeout = clock.setTimeout(() => {
      t.timeout = null;
      if (!t.live) return;
      const fn = blocks.get(t.id);
      if (t.kind === "every") arm(t);
      const fire = () => fn?.({});
      if (hooks.tick) hooks.tick(t, fire);
      else fire();
      if (t.kind === "after") stop(t);
    }, t.ms);
  }

  function stop(t: HostTimer): void {
    if (t.timeout !== null) clock.clearTimeout(t.timeout);
    t.timeout = null;
    t.live = false;
    timers.delete(t.id);
    blocks.get(t.id)?.release();
    blocks.delete(t.id);
  }

  function make(kind: "every" | "after", ms: number, fn: WrenCallback<Record<string, never>>) {
    if (!Number.isFinite(ms)) throw new Error(`Timer.${kind} takes milliseconds.`);
    if (kind === "every" && !(ms > 0))
      throw new Error("Timer.every needs more than 0 milliseconds.");
    if (ms < 0) throw new Error("Timer.after needs 0 milliseconds or more.");
    const id = ++serial;
    const t: HostTimer = {
      id,
      kind,
      ms,
      enabled: true,
      owner: hooks.owner?.() ?? null,
      live: true,
      timeout: null,
      handle: implement(TimerHandle, {
        props: {
          interval: {
            get: () => t.ms,
            set: (value) => {
              if (!Number.isFinite(value) || (t.kind === "every" ? !(value > 0) : value < 0))
                throw new Error(
                  t.kind === "every"
                    ? "Timer.every needs more than 0 milliseconds."
                    : "Timer.after needs 0 milliseconds or more.",
                );
              t.ms = value;
              arm(t);
            },
          },
          enabled: {
            get: () => t.enabled && t.live,
            set: (value) => {
              t.enabled = value;
              arm(t);
            },
          },
        },
        methods: { cancel: () => stop(t) },
      }),
    };
    timers.set(id, t);
    blocks.set(id, fn);
    hooks.debug?.("timer", kind, ms, t.owner);
    arm(t);
    return t.handle;
  }

  return {
    binding: implement(Timer, {
      every: ({ ms, fn }) => make("every", ms, fn),
      after: ({ ms, fn }) => make("after", ms, fn),
    }),
    /** Every live timer, in the order made. */
    list: (): readonly HostTimer[] => [...timers.values()],
    /** Stop the timers `owner` made (its form unloaded). */
    cancelOwned(owner: string): void {
      // Deleting the entry being visited is safe in a Map's iteration.
      for (const t of timers.values()) if (t.owner === owner) stop(t);
    },
    /** Stop every timer (the VM is going away). */
    cancelAll(): void {
      for (const t of timers.values()) stop(t);
    },
  };
}
