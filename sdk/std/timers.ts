// Timers that repeat or run once, pausable and re-paceable, and that stop by
// themselves when their owner ends (an AbortSignal). The TypeScript API a
// program schedules with, instead of pairing setInterval with bookkeeping of
// its own; Wren's Timer is generated from it (sdk/wren/generated/std/timers/).

/**
 * Runs code later, or again and again, while the rest of the program carries on.
 *
 * Each call returns a `TimerHandle`: keep it to pause the timer, change its
 * pace, or cancel it. A block runs only when the script is not busy: a timer
 * never interrupts code that is already running. In a Wrench program a tick
 * runs like an event on the form whose code made the timer, one at a time
 * with the rest; the timer stops when that form unloads, and every timer
 * stops when the program ends. A tick that comes while the last one is
 * still waiting to run is dropped, so a slow block never piles up a queue.
 *
 * @example
 * ```wren
 * import "std/timers" for Timers
 * Timers.after(0) { System.print("a moment later") }
 * System.print("right away") //> right away
 * //> a moment later
 * ```
 *
 * @example
 * ```ts
 * import { after, every } from "../../sdk/std/timers.ts";
 * const lifetime = new AbortController(); // abort it when your app quits
 * every(1000, () => console.log("tick"), { signal: lifetime.signal });
 * after(0, () => console.log("a moment later"));
 * ```
 *
 * @wren-service
 */

/** Options for `every` and `after`. */
export interface TimerOptions {
  /** Stops the timer for good when aborted (its owner ended). */
  readonly signal?: AbortSignal;
}

/** Makes a TimerHandle: assigned by its static block (the constructor is private). */
let timer: (ms: number, repeat: boolean, fn: () => void, signal?: AbortSignal) => TimerHandle;

/**
 * A timer `Timers.every` or `Timers.after` made: pause it, change its pace, or cancel it.
 *
 * @example
 * ```wren
 * import "std/timers" for Timers
 * var t = Timers.every(1000) { System.print("tick") }
 * t.enabled = false
 * t.interval = 250
 * System.print(t.interval) //> 250
 * t.cancel()
 * System.print(t.enabled) //> false
 * ```
 *
 * @example
 * ```ts
 * import { every } from "../../sdk/std/timers.ts";
 * const t = every(1000, () => console.log("tick"));
 * t.enabled = false; // paused
 * t.interval = 250;
 * t.cancel();
 * ```
 */
export class TimerHandle {
  #ms: number;
  #enabled = true;
  #live = true;
  #timeout: ReturnType<typeof setTimeout> | null = null;
  readonly #repeat: boolean;
  readonly #fn: () => void;

  static {
    timer = (ms, repeat, fn, signal) => new TimerHandle(ms, repeat, fn, signal);
  }

  private constructor(ms: number, repeat: boolean, fn: () => void, signal?: AbortSignal) {
    TimerHandle.#check(ms, repeat);
    this.#ms = ms;
    this.#repeat = repeat;
    this.#fn = fn;
    if (signal?.aborted) this.#live = false;
    signal?.addEventListener("abort", () => this.cancel(), { once: true });
    this.#arm();
  }

  static #check(ms: number, repeat: boolean): void {
    if (!Number.isFinite(ms))
      throw new Error(`Timers.${repeat ? "every" : "after"} takes milliseconds.`);
    if (repeat && !(ms > 0)) throw new Error("Timers.every needs more than 0 milliseconds.");
    if (!repeat && ms < 0) throw new Error("Timers.after needs 0 milliseconds or more.");
  }

  #arm(): void {
    if (this.#timeout !== null) clearTimeout(this.#timeout);
    this.#timeout = null;
    if (!this.#live || !this.#enabled) return;
    this.#timeout = setTimeout(() => {
      this.#timeout = null;
      if (!this.#live) return;
      if (this.#repeat) this.#arm();
      else this.#live = false;
      this.#fn();
    }, this.#ms);
  }

  /** Its milliseconds. Setting it starts the wait again from now. */
  get interval(): number {
    return this.#ms;
  }
  set interval(ms: number) {
    TimerHandle.#check(ms, this.#repeat);
    this.#ms = ms;
    this.#arm();
  }

  /** false pauses it; true starts it again from now. A cancelled or finished timer reads false. */
  get enabled(): boolean {
    return this.#enabled && this.#live;
  }
  set enabled(on: boolean) {
    this.#enabled = on;
    this.#arm();
  }

  /**
   * Stops it for good.
   *
   * A cancelled `Timers.after` never runs; a cancelled `Timers.every` never
   * ticks again.
   */
  cancel(): void {
    this.#live = false;
    if (this.#timeout !== null) clearTimeout(this.#timeout);
    this.#timeout = null;
  }
}

/**
 * Runs fn every ms milliseconds (more than 0), starting ms from now, until it is cancelled.
 *
 * @example
 * ```wren
 * import "std/timers" for Timers
 * var left = 3
 * var countdown = null
 * countdown = Timers.every(10) {
 *   System.print(left)
 *   left = left - 1
 *   if (left == 0) countdown.cancel()
 * }
 * ```
 *
 * @example
 * ```ts
 * import { every } from "../../sdk/std/timers.ts";
 * let left = 3;
 * const countdown = every(10, () => {
 *   console.log(left);
 *   if (--left === 0) countdown.cancel();
 * });
 * ```
 *
 * @wren-callback fn cancel
 */
export function every(ms: number, fn: () => void, options: TimerOptions = {}): TimerHandle {
  return timer(ms, true, fn, options.signal);
}

/**
 * Runs fn once, ms milliseconds from now (0 or more).
 *
 * `ms` may be 0: the block runs as soon as the script is free. Cancel the
 * handle to stop it from running at all.
 *
 * @example
 * ```wren
 * import "std/timers" for Timers
 * var t = Timers.after(0) { System.print("never") }
 * t.cancel()
 * Timers.after(0) { System.print("later") }
 * System.print("first") //> first
 * //> later
 * ```
 *
 * @example
 * ```ts
 * import { after } from "../../sdk/std/timers.ts";
 * const reminder = after(5000, () => console.log("five seconds later"));
 * reminder.cancel(); // it never runs
 * ```
 *
 * @wren-callback fn once
 */
export function after(ms: number, fn: () => void, options: TimerOptions = {}): TimerHandle {
  return timer(ms, false, fn, options.signal);
}
