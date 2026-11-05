// signal.ts — the reactive seam (std: pure, imports nothing outside std).
//
// Widgets and apps bind ONLY to this interface. The friendly surface
// (signal/computed/effect) is shaped after the TC39 Signals proposal — a
// `get()`/`set()` value plus an auto-tracking, synchronously-flushed effect —
// so app code reads the same as it always has. Underneath is a TypeScript port
// of SolidJS's reactive core (internal/reactive.ts): fine-grained signals, the
// ownership tree (roots + onCleanup → automatic disposal), and mapArray (the
// keyed list reconciler that keeps a retained per-item scope across updates).
// Because nothing imports the engine directly, it lives behind this one file.
//
// `effect` maps to a render effect (synchronous first run + updates
// flushed in the render phase before paint — the synchronous-flush semantics the
// toolkit's DOM bindings rely on), wrapped in a createRoot so it still returns a
// standalone disposer. The owner-tree primitives below (root/onCleanup) are what
// the View layer uses to make a whole subtree's effects auto-dispose without
// hand-threaded disposers. The surface is deliberately minimal — only what the
// toolkit and View layer consume today; widen it when a real caller appears.

import {
  batch as engineBatch,
  createMemo,
  createRenderEffect,
  createRoot,
  createSignal,
  hasOwner,
  mapArray as engineMapArray,
  onCleanup as engineOnCleanup,
  untrack as engineUntrack,
} from "./internal/reactive.ts";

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
  const pair = createSignal<T>(initial);
  // The engine's write takes the value itself, never an updater, so a T that
  // is a function type is stored literally.
  return { get: pair.read, set: pair.write };
}

/**
 * Derive a read-only value; re-computes lazily when its deps change. An
 * optional `label` names it (Wren's engine reports it in a CycleError when
 * a formula reaches itself; the engine itself does not keep it).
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
  void label;
  return { get: createMemo(fn) };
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
  void label;
  let dispose!: Dispose;
  createRoot((d) => {
    dispose = d;
    createRenderEffect(fn);
  });
  // createRoot restores the caller's owner on return; attach there so an
  // enclosing scope's disposal cascades into this (detached) effect root.
  if (hasOwner()) engineOnCleanup(dispose);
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
  engineBatch(fn);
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
  engineOnCleanup(fn);
}

/** Read signals inside `fn` WITHOUT subscribing the surrounding effect to them. */
export function untrack<T>(fn: () => T): T {
  return engineUntrack(fn);
}

/** Keyed list reconciler — the retained-scope map behind `each`. Items kept by
 *  reference across updates keep their mapped result (and DOM); only new items
 *  run `map`, only removed items run their onCleanup. */
export function mapArray<T, U>(
  list: () => readonly T[],
  map: (item: T, index: () => number) => U,
): () => U[] {
  return engineMapArray(list, map);
}
