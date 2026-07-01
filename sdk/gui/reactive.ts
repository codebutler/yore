// reactive.ts — the reactive seam.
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
// toolkit's DOM bindings rely on), wrapped in a createRoot so
// it still returns a standalone disposer. The owner-tree primitives below
// (root/getOwner/runWithOwner/onCleanup) are what the View layer uses to make a
// whole subtree's effects auto-dispose without hand-threaded disposers.

import {
  createSignal,
  createMemo,
  createRenderEffect,
  createRoot,
  onCleanup as solidOnCleanup,
  getOwner as solidGetOwner,
  runWithOwner as solidRunWithOwner,
  batch as solidBatch,
  untrack as solidUntrack,
  mapArray as solidMapArray,
  type Owner,
} from "../../vendor/solid/solid.mjs";

export type Dispose = () => void;
export type { Owner };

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

/** Derive a read-only value; re-computes lazily when its deps change. */
export function computed<T>(fn: () => T): ReadSignal<T> {
  const memo = createMemo(fn);
  return { get: memo };
}

/** Run a side effect now (synchronously) and again whenever the signals it
 *  reads change. Returns a disposer that stops it and runs any onCleanup it
 *  registered. If created inside an ownership scope (a `root`/View), it ALSO
 *  auto-disposes when that scope tears down — so callers can rely on the return
 *  value, the owner, or both (disposal is idempotent). */
export function effect(fn: () => void): Dispose {
  let dispose!: Dispose;
  createRoot((d) => {
    dispose = d;
    createRenderEffect(fn);
  });
  // createRoot restores the caller's owner on return; attach there so an
  // enclosing scope's disposal cascades into this (detached) effect root.
  if (solidGetOwner()) solidOnCleanup(dispose);
  return dispose;
}

// ── ownership-tree primitives (used by the View layer + retained lists) ──

/** Open an ownership scope. Effects/memos created inside auto-register their
 *  cleanup; calling the passed `dispose` (or returning it) tears the whole
 *  subtree down — no hand-threaded disposer arrays. */
export function root<T>(fn: (dispose: Dispose) => T): T {
  return createRoot(fn);
}

/** The current owner (capture it during build to re-enter later, e.g. from an
 *  event handler, so lazily-created effects still attach to the right scope). */
export function getOwner(): Owner | null {
  return solidGetOwner();
}

/** Run `fn` under `owner` so any effects it creates attach to that scope. */
export function runWithOwner<T>(owner: Owner | null, fn: () => T): T | undefined {
  return solidRunWithOwner(owner, fn);
}

/** Register a cleanup on the current owner scope (runs when it disposes). */
export function onCleanup(fn: Dispose): void {
  solidOnCleanup(fn);
}

/** Coalesce multiple signal writes into one synchronous flush. */
export function batch<T>(fn: () => T): T {
  return solidBatch(fn);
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
