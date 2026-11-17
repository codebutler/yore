// Timers that repeat or run once, pausable and re-paceable, and that stop by
// themselves when their owner ends (an AbortSignal). The TypeScript API a
// program schedules with, instead of pairing setInterval with bookkeeping of
// its own; Wren's Timers and Timer are generated from it
// (sdk/wren/generated/std/timers/). `Timer` is constructible, so Wrench's
// component tray can hold one (F16 § 4.4, `@wren-tray`).

/**
 * Runs code later, or again and again, while the rest of the program carries on.
 *
 * Each call returns a `Timer`: keep it to pause the timer, change its
 * pace, or cancel it. A block runs when the script is free, or inside a host
 * call the script is waiting for. In a Wrench program a tick runs like an
 * event on the form whose code made the timer; the timer stops when that form
 * unloads, and every timer stops when the program ends. A tick that comes
 * while the last one has not run yet is merged with it, so slow work never
 * piles up a queue.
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

/** What a Timer is made with. */
export interface TimerSpec {
  /** Milliseconds between ticks (more than 0); for a `once` timer, until
   *  its one tick (0 or more). */
  readonly interval: number;
  /** Tick once, then finish (what `Timers.after` makes). Default: tick
   *  again and again. */
  readonly once?: boolean;
  /** false makes it paused until `enabled` is set. Default true. */
  readonly enabled?: boolean;
  /** Stops the timer for good when aborted (its owner ended). */
  readonly signal?: AbortSignal;
}

/**
 * A timer: it ticks every `interval` milliseconds while enabled, and tells
 * its `onTick` blocks. `Timers.every` and `Timers.after` make one; so does
 * `Timer.new({"interval": 1000})`, and a Wrench form's component tray.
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
 * import { Timer } from "../../sdk/std/timers.ts";
 * const t = new Timer({ interval: 1000 }).onTick(() => console.log("tick"));
 * t.enabled = false; // paused
 * t.interval = 250;
 * t.cancel();
 * ```
 *
 * @wren-tray icon=clock
 * @wren-tray-dispose cancel
 */
export class Timer {
  #ms: number;
  #enabled: boolean;
  #live = true;
  #timeout: ReturnType<typeof setTimeout> | null = null;
  readonly #once: boolean;
  readonly #ticks: (() => void)[] = [];

  /** Makes a timer from its spec: `Timer.new({"interval": 1000})` ticks every
   *  second from now; `"once": true` ticks once; `"enabled": false` waits. */
  constructor(spec: TimerSpec) {
    const once = spec.once === true;
    Timer.#check(spec.interval, once);
    this.#ms = spec.interval;
    this.#once = once;
    this.#enabled = spec.enabled !== false;
    if (spec.signal?.aborted) this.#live = false;
    spec.signal?.addEventListener(
      "abort",
      () => {
        this.cancel();
      },
      { once: true },
    );
    this.#arm();
  }

  static #check(ms: number, once: boolean): void {
    if (!Number.isFinite(ms)) throw new Error("A Timer's interval is milliseconds.");
    if (!once && !(ms > 0)) throw new Error("A repeating Timer needs more than 0 milliseconds.");
    if (once && ms < 0) throw new Error("A once Timer needs 0 milliseconds or more.");
  }

  #arm(): void {
    if (this.#timeout !== null) clearTimeout(this.#timeout);
    this.#timeout = null;
    if (!this.#live || !this.#enabled) return;
    this.#timeout = setTimeout(() => {
      this.#timeout = null;
      if (!this.#live) return;
      if (this.#once) this.#live = false;
      else this.#arm();
      const ticks = this.#ticks.slice();
      for (const fn of ticks) fn();
    }, this.#ms);
  }

  /** Its milliseconds. Setting it starts the wait again from now.
   *  @wren-default 1000 */
  get interval(): number {
    return this.#ms;
  }
  set interval(ms: number) {
    Timer.#check(ms, this.#once);
    this.#ms = ms;
    this.#arm();
  }

  /** false pauses it; true starts it again from now. A cancelled or finished timer reads false.
   *  @wren-default true */
  get enabled(): boolean {
    return this.#enabled && this.#live;
  }
  set enabled(on: boolean) {
    this.#enabled = on;
    this.#arm();
  }

  /** The timer ticked.
   * @wren-coalesce */
  onTick(fn: () => void): this {
    this.#ticks.push(fn);
    return this;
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
 * @wren-coalesce fn
 */
export function every(ms: number, fn: () => void, options: TimerOptions = {}): Timer {
  return new Timer({ interval: ms, signal: options.signal }).onTick(fn);
}

/**
 * Runs fn once, ms milliseconds from now (0 or more).
 *
 * `ms` may be 0: the block runs as soon as the script is free. Cancel the
 * timer to stop it from running at all.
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
export function after(ms: number, fn: () => void, options: TimerOptions = {}): Timer {
  return new Timer({ interval: ms, once: true, signal: options.signal }).onTick(fn);
}
