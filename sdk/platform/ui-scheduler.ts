import { itemAt } from "../std/array.ts";
import type { UiScheduler } from "./ui-environment.ts";

/** Deterministic per-environment clock for CPU hosts and conformance tests. */
export class ManualUiScheduler implements UiScheduler {
  #time = 0;
  #next = 0;
  #disposed = false;
  readonly #microtasks = new Map<number, () => void>();
  readonly #frames = new Map<number, (time: number) => void>();
  readonly #timers = new Map<number, { time: number; callback: () => void }>();
  readonly #scheduleListeners = new Set<() => void>();

  now(): number {
    return this.#time;
  }
  get pending(): number {
    return this.#microtasks.size + this.#frames.size + this.#timers.size;
  }
  /** Milliseconds of scheduler time until it next has work: 0 while a
   *  microtask or a frame callback waits, the earliest timer's delay
   *  otherwise, null when nothing is scheduled. A run loop sleeps this long
   *  (or less) when nothing else wants a turn. */
  nextDue(): number | null {
    if (this.#microtasks.size || this.#frames.size) return 0;
    let earliest: number | null = null;
    for (const timer of this.#timers.values())
      if (earliest === null || timer.time < earliest) earliest = timer.time;
    return earliest === null ? null : Math.max(0, earliest - this.#time);
  }
  #assertLive(): void {
    if (this.#disposed) throw new Error("UI scheduler is disposed");
  }
  /** Calls `listener` whenever work is scheduled (a microtask, a frame
   *  callback, a timer), so a run loop waiting out `nextDue` can wake for
   *  work scheduled while it waits. Returns the unsubscribe. */
  onSchedule(listener: () => void): () => void {
    this.#scheduleListeners.add(listener);
    return () => {
      this.#scheduleListeners.delete(listener);
    };
  }
  #scheduled(): void {
    for (const listener of this.#scheduleListeners) listener();
  }

  microtask(callback: () => void): () => void {
    this.#assertLive();
    const id = ++this.#next;
    this.#microtasks.set(id, callback);
    this.#scheduled();
    return () => {
      this.#microtasks.delete(id);
    };
  }
  frame(callback: (time: number) => void): () => void {
    this.#assertLive();
    const id = ++this.#next;
    this.#frames.set(id, callback);
    this.#scheduled();
    return () => {
      this.#frames.delete(id);
    };
  }
  delay(milliseconds: number, callback: () => void): () => void {
    this.#assertLive();
    if (!Number.isFinite(milliseconds) || milliseconds < 0) throw new Error("Invalid UI delay");
    const id = ++this.#next;
    this.#timers.set(id, { time: this.#time + milliseconds, callback });
    this.#scheduled();
    return () => {
      this.#timers.delete(id);
    };
  }
  flush(): void {
    this.#assertLive();
    let iterations = 0;
    while (this.#microtasks.size) {
      if (++iterations > 10000) throw new Error("UI microtasks did not settle");
      const first = this.#microtasks.entries().next();
      if (first.done) break;
      const [id, callback] = first.value;
      this.#microtasks.delete(id);
      callback();
    }
  }
  advance(milliseconds: number): void {
    this.#assertLive();
    if (!Number.isFinite(milliseconds) || milliseconds < 0)
      throw new Error("Invalid clock advance");
    const until = this.#time + milliseconds;
    this.flush();
    let iterations = 0;
    for (;;) {
      const next = itemAt(
        [...this.#timers]
          .filter(([, timer]) => timer.time <= until)
          .sort((a, b) => a[1].time - b[1].time || a[0] - b[0]),
        0,
      );
      if (!next) break;
      if (++iterations > 10000) throw new Error("UI timers did not settle");
      this.#timers.delete(next[0]);
      this.#time = next[1].time;
      next[1].callback();
      if (this.#disposed) return;
      this.flush();
    }
    this.#time = until;
    const frameIds = [...this.#frames.keys()];
    for (const id of frameIds) {
      const callback = this.#frames.get(id);
      this.#frames.delete(id);
      callback?.(until);
      if (this.#disposed) return;
      this.flush();
    }
  }
  dispose(): void {
    this.#disposed = true;
    this.#microtasks.clear();
    this.#frames.clear();
    this.#timers.clear();
    this.#scheduleListeners.clear();
  }
}
