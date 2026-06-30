// reactive.ts — the reactive seam.
//
// Widgets and apps bind ONLY to this interface (signal/computed/effect),
// shaped after the TC39 Signals proposal (a `get()`/`set()` value + an
// auto-tracking effect). It's backed by @preact/signals-core today — proven,
// tiny, and glitch-free. Because nothing imports the backend directly, swapping
// to the native `Signal` (or a different engine) later touches only this file.

import {
  signal as backSignal,
  computed as backComputed,
  effect as backEffect,
} from "../../vendor/preact-signals/signals-core.mjs";

export type Dispose = () => void;

/** A read-only reactive value. */
export interface ReadSignal<T> {
  get(): T;
}

/** A mutable reactive value. */
export interface Signal<T> extends ReadSignal<T> {
  set(value: T): void;
}

/** Create a writable signal. */
export function signal<T>(initial: T): Signal<T> {
  const s = backSignal(initial);
  return {
    get: () => s.value,
    set: (value: T) => {
      s.value = value;
    },
  };
}

/** Derive a read-only value; re-computes lazily when its deps change. */
export function computed<T>(fn: () => T): ReadSignal<T> {
  const c = backComputed(fn);
  return { get: () => c.value };
}

/** Run a side effect now and again whenever the signals it reads change.
 *  Returns a disposer that stops it. */
export function effect(fn: () => void): Dispose {
  return backEffect(fn);
}
