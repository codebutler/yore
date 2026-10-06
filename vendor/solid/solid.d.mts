// Minimal, self-contained type sibling for solid.mjs — declares only the
// reactive-core surface sdk/gui/reactive.ts consumes, so it typechecks with no
// installed node_modules (mirrors vendor/tanstack-virtual/tanstack-virtual.d.mts).
// Signatures track solid-js 1.9's public reactive API.

/** Opaque node in Solid's ownership tree (from getOwner). */
export interface Owner {
  readonly __solidOwner: unique symbol;
}

export type Accessor<T> = () => T;
export type Setter<T> = (value: T | ((prev: T) => T)) => T;
export interface SignalOptions<T> {
  equals?: false | ((prev: T, next: T) => boolean);
  name?: string;
}

export function createSignal<T>(
  value: T,
  options?: SignalOptions<T>,
): [get: Accessor<T>, set: Setter<T>];

export interface MemoOptions<T> {
  equals?: false | ((prev: T, next: T) => boolean);
  name?: string;
}
export interface EffectOptions {
  name?: string;
}

export function createMemo<T>(
  fn: (prev: T | undefined) => T,
  value?: T,
  options?: MemoOptions<T>,
): Accessor<T>;
export function createRenderEffect<T>(
  fn: (prev: T | undefined) => T,
  value?: T,
  options?: EffectOptions,
): void;

/** Runs fn as one update: signals set inside it notify once, after it returns. */
export function batch<T>(fn: Accessor<T>): T;

export function createRoot<T>(fn: (dispose: () => void) => T, detachedOwner?: Owner): T;
export function onCleanup(fn: () => void): void;
export function getOwner(): Owner | null;

export function untrack<T>(fn: () => T): T;

/** Keyed list reconciler (what Solid's <For> compiles to). Reuses the mapped
 *  result for each item kept by reference across updates; only new items run
 *  mapFn, only removed items run their onCleanup. `mapFn` gets an index signal. */
export function mapArray<T, U>(
  list: Accessor<readonly T[] | undefined | null | false>,
  mapFn: (item: T, index: Accessor<number>) => U,
  options?: { fallback?: Accessor<U> },
): Accessor<U[]>;
