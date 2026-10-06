// signal.ts — the reactive seam (std: pure, imports nothing but vendor/solid).
//
// Widgets and apps bind ONLY to this interface. The friendly surface
// (signal/computed/effect) is shaped after the TC39 Signals proposal — a
// `get()`/`set()` value plus an auto-tracking, synchronously-flushed effect —
// so app code reads the same as it always has. Underneath it's SolidJS's
// renderer-agnostic reactive core (vendor/solid): fine-grained signals, the
// ownership tree (roots + onCleanup → automatic disposal), and mapArray (the
// keyed list reconciler that keeps a retained per-item scope across updates).
// Because nothing imports the backend directly, the engine lives in one file.
//
// `effect` maps to Solid's createRenderEffect (synchronous first run + updates
// flushed in the render phase before paint — the synchronous-flush semantics the
// toolkit's DOM bindings rely on), wrapped in a createRoot so it still returns a
// standalone disposer. The owner-tree primitives below (root/onCleanup) are what
// the View layer uses to make a whole subtree's effects auto-dispose without
// hand-threaded disposers. The surface is deliberately minimal — only what the
// toolkit and View layer consume today; widen it when a real caller appears.

import {
  batch as solidBatch,
  createSignal,
  createMemo,
  createRenderEffect,
  createRoot,
  onCleanup as solidOnCleanup,
  getOwner as solidGetOwner,
  untrack as solidUntrack,
  mapArray as solidMapArray,
} from "../../vendor/solid/solid.mjs";

export type Dispose = () => void;

/** A read-only reactive value. */
export interface ReadSignal<T> {
  get(): T;
}

/**
 * A mutable reactive value.
 *
 * @example
 * ```ts
 * import { signal, type Signal } from "../../sdk/std/signal.ts";
 * const count: Signal<number> = signal(0);
 * count.set(count.get() + 1);
 * ```
 */
export interface Signal<T> extends ReadSignal<T> {
  set(value: T): void;
}

/**
 * Create a writable signal.
 *
 * @example
 * ```ts
 * import { effect, signal } from "../../sdk/std/signal.ts";
 * const name = signal("Ada");
 * effect(() => console.log(`Hello, ${name.get()}`)); // now, and on each change
 * name.set("Grace");
 * ```
 */
export function signal<T>(initial: T): Signal<T> {
  const [get, set] = createSignal<T>(initial);
  return {
    get,
    // Updater form (() => value) always replaces the value literally — robust
    // even when T is itself a function type (Solid's setter would otherwise
    // treat a bare function argument as an updater callback).
    set: (value: T) => {
      set(() => value);
    },
  };
}

/**
 * Derive a read-only value; re-computes lazily when its deps change. An
 * optional `label` names it (Wren's engine reports it in a CycleError when
 * a formula reaches itself; Solid keeps it as the memo's debug name).
 *
 * @example
 * ```ts
 * import { computed, signal } from "../../sdk/std/signal.ts";
 * const items = signal(["milk", "eggs"]);
 * const summary = computed(() => `${items.get().length} items`);
 * items.set([...items.get(), "bread"]);
 * console.log(summary.get()); // "3 items"
 * ```
 */
export function computed<T>(fn: () => T, label?: string): ReadSignal<T> {
  const memo = createMemo(fn, undefined, label ? { name: label } : undefined);
  return { get: memo };
}

/** Run a side effect now (synchronously) and again whenever the signals it
 *  reads change. An optional `label` names it (a debug name here; Wren's
 *  engine reports it in its errors). Returns a disposer that stops it and runs any onCleanup it
 *  registered. If created inside an ownership scope (a `root`/View), it ALSO
 *  auto-disposes when that scope tears down — so callers can rely on the return
 *  value, the owner, or both (disposal is idempotent).
 *
 * @example
 * ```ts
 * import { effect, onCleanup, signal } from "../../sdk/std/signal.ts";
 * const seconds = signal(5);
 * const stop = effect(() => {
 *   const n = seconds.get();
 *   const id = setTimeout(() => seconds.set(n - 1), 1000);
 *   onCleanup(() => clearTimeout(id)); // runs before the next run, and on stop
 * });
 * stop();
 * ```
 */
export function effect(fn: () => void, label?: string): Dispose {
  let dispose!: Dispose;
  createRoot((d) => {
    dispose = d;
    createRenderEffect(fn, undefined, label ? { name: label } : undefined);
  });
  // createRoot restores the caller's owner on return; attach there so an
  // enclosing scope's disposal cascades into this (detached) effect root.
  if (solidGetOwner()) solidOnCleanup(dispose);
  return dispose;
}

/** Run `fn` as one change: every set inside it is applied, and the effects
 *  they would each have run run once, after `fn` returns. A change already
 *  inside a flush joins it.
 *
 * @example
 * ```ts
 * import { batch, effect, signal } from "../../sdk/std/signal.ts";
 * const first = signal("Ada");
 * const last = signal("Lovelace");
 * effect(() => console.log(`${first.get()} ${last.get()}`)); // Ada Lovelace
 * batch(() => {
 *   first.set("Grace");
 *   last.set("Hopper");
 * }); // Grace Hopper — once, not "Grace Lovelace" first
 * ```
 */
export function batch(fn: () => void): void {
  solidBatch(fn);
}

// ── ownership-tree primitives (used by the View layer + retained lists) ──

/** Open an ownership scope. Effects/memos created inside auto-register their
 *  cleanup; calling the passed `dispose` (or returning it) tears the whole
 *  subtree down — no hand-threaded disposer arrays.
 *
 * @example
 * ```ts
 * import { effect, root, signal } from "../../sdk/std/signal.ts";
 * const level = signal(1);
 * const dispose = root((dispose) => {
 *   effect(() => console.log("level", level.get()));
 *   return dispose;
 * });
 * dispose(); // stops every effect made inside
 * ```
 */
export function root<T>(fn: (dispose: Dispose) => T): T {
  return createRoot(fn);
}

/** Register a cleanup on the current owner scope (runs when it disposes). */
export function onCleanup(fn: Dispose): void {
  solidOnCleanup(fn);
}

/** Read signals inside `fn` WITHOUT subscribing the surrounding effect to them. */
export function untrack<T>(fn: () => T): T {
  return solidUntrack(fn);
}

/** Keyed list reconciler — the retained-scope map behind `each`. Items kept by
 *  reference across updates keep their mapped result (and DOM); only new items
 *  run `map`, only removed items run their onCleanup. */
export function mapArray<T, U>(
  list: () => readonly T[],
  map: (item: T, index: () => number) => U,
): () => U[] {
  return solidMapArray(list, map);
}
