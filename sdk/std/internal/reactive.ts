// reactive.ts — the reactive engine under sdk/std/signal.ts.
//
// A TypeScript port of the parts of SolidJS 1.9.3's reactive core
// (packages/solid/src/reactive/signal.ts and array.ts) that signal.ts uses:
// signals, memos, render effects, roots, batch, untrack, onCleanup and
// mapArray. The propagation algorithm is Solid's own, unchanged: STALE/PENDING
// marking, the Updates/Effects queues, runTop's owner walk and lookUpstream's
// pull. That keeps every ordering the toolkit relies on (synchronous effect
// flushes, glitch-free memos, cleanup order, keyed list retention).
//
// What the port leaves out is the part Yore never reached: transitions,
// schedulers, suspense, hydration, external sources, error-boundary context
// and dev hooks. Those branches are always off in the browser bundle this
// replaces, so dropping them changes no behavior.
//
// Two departures from Solid, both because a native compile cannot read a
// function's parameter count. Solid makes a root whose function declares no
// `dispose` parameter UNOWNED; here that is asked for by name, detachedRoot.
// And mapArray always gives the map an index signal, which changes nothing
// that runs: an index nobody reads never notifies.
//
// Every node is one class, so the engine is statically typed throughout:
// a signal, a memo, an effect and a root differ only in which fields they use.
//
// SolidJS: MIT License, Copyright (c) 2016-2023 Ryan Carniato.
// mapArray derives from S-array's mapSample: MIT License, Copyright (c) 2017
// Adam Haile. Both: permission is hereby granted, free of charge, to any person
// obtaining a copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including without
// limitation the rights to use, copy, modify, merge, publish, distribute,
// sublicense, and/or sell copies of the Software, and to permit persons to whom
// the Software is furnished to do so, subject to the following conditions: The
// above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS
// IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
// LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE
// AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
// LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
// CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
// SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import { requiredItem } from "../array.ts";

type NodeState = 0 | 1 | 2;
const STALE = 1;
const PENDING = 2;

/** One node of the reactive graph: a signal (value + observers), a
 *  computation (fn + sources), a memo (both) or an ownership scope. */
export class ReactiveNode {
  value: unknown = undefined;
  // As a source: the computations reading it, and each one's slot for it.
  observers: ReactiveNode[] | null = null;
  observerSlots: number[] | null = null;
  comparator: ((prev: unknown, next: unknown) => boolean) | null = null;
  // As a computation: what it runs and what it read last time.
  fn: ((prev: unknown) => unknown) | null = null;
  state: NodeState = 0;
  updatedAt: number | null = null;
  sources: ReactiveNode[] | null = null;
  sourceSlots: number[] | null = null;
  pure = false;
  memo = false;
  // As an owner: the computations and cleanups it disposes.
  owned: ReactiveNode[] | null = null;
  cleanups: (() => void)[] | null = null;
  owner: ReactiveNode | null = null;
}

const equalFn = (a: unknown, b: unknown): boolean => a === b;

let Owner: ReactiveNode | null = null;
let Listener: ReactiveNode | null = null;
let Updates: ReactiveNode[] | null = null;
let Effects: ReactiveNode[] | null = null;
let ExecCount = 0;

/** Opens an ownership scope that only its own `dispose` tears down: the
 *  enclosing scope does not dispose it, though an update still runs a stale
 *  enclosing computation before the ones made inside. */
export function createRoot<T>(fn: (dispose: () => void) => T): T {
  return openRoot(fn, false);
}

/** Runs `fn` in a scope nothing disposes and no enclosing computation is
 *  ahead of (Solid's unowned root): what it makes lives until disposed by its
 *  own means, such as a widget's dispose. */
export function detachedRoot<T>(fn: () => T): T {
  return openRoot(() => fn(), true);
}

function openRoot<T>(fn: (dispose: () => void) => T, detached: boolean): T {
  const listener = Listener;
  const owner = Owner;
  const root = new ReactiveNode();
  if (!detached) root.owner = owner;
  Owner = root;
  Listener = null;
  try {
    return runUpdates(
      () =>
        fn(() => {
          untrack(() => {
            cleanNode(root);
          });
        }),
      true,
    );
  } finally {
    Listener = listener;
    Owner = owner;
  }
}

/** A signal's read and write halves. Writes are values, never updaters. */
export interface SignalPair<T> {
  read: () => T;
  write: (value: T) => void;
}

export function createSignal<T>(value: T): SignalPair<T> {
  const s = new ReactiveNode();
  s.value = value;
  s.comparator = equalFn;
  return {
    read: () => readSignal(s) as T,
    write: (next: T) => {
      writeSignal(s, next);
    },
  };
}

export function createMemo<T>(fn: () => T): () => T {
  const c = createComputation(() => fn(), undefined, true, 0);
  c.memo = true;
  c.comparator = equalFn;
  updateComputation(c);
  return () => readSignal(c) as T;
}

export function createRenderEffect(fn: () => void): void {
  const c = createComputation(
    () => {
      fn();
      return undefined;
    },
    undefined,
    false,
    STALE,
  );
  updateComputation(c);
}

export function batch(fn: () => void): void {
  runUpdates(fn, false);
}

export function untrack<T>(fn: () => T): T {
  if (Listener === null) return fn();
  const listener = Listener;
  Listener = null;
  try {
    return fn();
  } finally {
    Listener = listener;
  }
}

export function onCleanup(fn: () => void): void {
  if (Owner === null) return;
  if (Owner.cleanups === null) Owner.cleanups = [fn];
  else Owner.cleanups.push(fn);
}

export function hasOwner(): boolean {
  return Owner !== null;
}

function readSignal(node: ReactiveNode): unknown {
  if (node.sources !== null && node.state !== 0) {
    if (node.state === STALE) updateComputation(node);
    else {
      const updates = Updates;
      Updates = null;
      runUpdates(() => {
        lookUpstream(node, null);
      }, false);
      Updates = updates;
    }
  }
  const listener = Listener;
  if (listener !== null) {
    const sSlot = node.observers !== null ? node.observers.length : 0;
    if (listener.sources === null || listener.sourceSlots === null) {
      listener.sources = [node];
      listener.sourceSlots = [sSlot];
    } else {
      listener.sources.push(node);
      listener.sourceSlots.push(sSlot);
    }
    if (node.observers === null || node.observerSlots === null) {
      node.observers = [listener];
      node.observerSlots = [listener.sources.length - 1];
    } else {
      node.observers.push(listener);
      node.observerSlots.push(listener.sources.length - 1);
    }
  }
  return node.value;
}

function writeSignal(node: ReactiveNode, value: unknown): void {
  const comparator = node.comparator;
  if (comparator !== null && comparator(node.value, value)) return;
  node.value = value;
  const observers = node.observers;
  if (observers === null || observers.length === 0) return;
  runUpdates(() => {
    for (let i = 0; i < observers.length; i += 1) {
      const o = requiredItem(observers, i);
      if (o.state === 0) {
        if (o.pure) {
          if (Updates === null) throw new Error("Reactive update queue is unavailable");
          Updates.push(o);
        } else {
          if (Effects === null) throw new Error("Reactive effect queue is unavailable");
          Effects.push(o);
        }
        if (o.observers !== null) markDownstream(o);
      }
      o.state = STALE;
    }
    if (Updates === null) throw new Error("Reactive update queue is unavailable");
    if (Updates.length > 10e5) {
      Updates = [];
      throw new Error();
    }
  }, false);
}

function updateComputation(node: ReactiveNode): void {
  if (node.fn === null) return;
  cleanNode(node);
  runComputation(node, node.value, ExecCount);
}

function runComputation(node: ReactiveNode, value: unknown, time: number): void {
  let nextValue: unknown;
  const owner = Owner;
  const listener = Listener;
  Listener = Owner = node;
  try {
    const fn = node.fn;
    if (fn === null) throw new Error("Reactive computation has no function");
    nextValue = fn(value);
  } catch (err) {
    if (node.pure) {
      node.state = STALE;
      if (node.owned !== null) for (const child of node.owned) cleanNode(child);
      node.owned = null;
    }
    // Won't be picked up until the next update.
    node.updatedAt = time + 1;
    throw castError(err);
  } finally {
    Listener = listener;
    Owner = owner;
  }
  if (node.updatedAt === null || node.updatedAt <= time) {
    if (node.updatedAt !== null && node.memo) writeSignal(node, nextValue);
    else node.value = nextValue;
    node.updatedAt = time;
  }
}

function createComputation(
  fn: (prev: unknown) => unknown,
  init: unknown,
  pure: boolean,
  state: NodeState,
): ReactiveNode {
  const c = new ReactiveNode();
  c.fn = fn;
  c.state = state;
  c.value = init;
  c.owner = Owner;
  c.pure = pure;
  if (Owner !== null) {
    if (Owner.owned === null) Owner.owned = [c];
    else Owner.owned.push(c);
  }
  return c;
}

function runTop(start: ReactiveNode): void {
  if (start.state === 0) return;
  if (start.state === PENDING) {
    lookUpstream(start, null);
    return;
  }
  const ancestors = [start];
  let node: ReactiveNode | null = start.owner;
  while (node !== null && (node.updatedAt === null || node.updatedAt < ExecCount)) {
    if (node.state !== 0) ancestors.push(node);
    node = node.owner;
  }
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const current = requiredItem(ancestors, i);
    if (current.state === STALE) updateComputation(current);
    else if (current.state === PENDING) {
      const updates = Updates;
      Updates = null;
      runUpdates(() => {
        lookUpstream(current, requiredItem(ancestors, 0));
      }, false);
      Updates = updates;
    }
  }
}

function runUpdates<T>(fn: () => T, init: boolean): T {
  if (Updates !== null) return fn();
  let wait = false;
  if (!init) Updates = [];
  if (Effects !== null) wait = true;
  else Effects = [];
  ExecCount++;
  try {
    const res = fn();
    completeUpdates(wait);
    return res;
  } catch (err) {
    if (!wait) Effects = null;
    Updates = null;
    throw castError(err);
  }
}

function completeUpdates(wait: boolean): void {
  if (Updates !== null) {
    runQueue(Updates);
    Updates = null;
  }
  if (wait) return;
  const e = Effects;
  if (e === null) throw new Error("Reactive effect queue is unavailable");
  Effects = null;
  if (e.length)
    runUpdates(() => {
      runQueue(e);
    }, false);
}

function runQueue(queue: ReactiveNode[]): void {
  for (let i = 0; i < queue.length; i++) runTop(requiredItem(queue, i));
}

function lookUpstream(node: ReactiveNode, ignore: ReactiveNode | null): void {
  node.state = 0;
  const sources = node.sources;
  if (sources === null) throw new Error("Reactive computation has no sources");
  for (let i = 0; i < sources.length; i += 1) {
    const source = requiredItem(sources, i);
    if (source.sources !== null) {
      if (source.state === STALE) {
        if (source !== ignore && (source.updatedAt === null || source.updatedAt < ExecCount))
          runTop(source);
      } else if (source.state === PENDING) lookUpstream(source, ignore);
    }
  }
}

function markDownstream(node: ReactiveNode): void {
  const observers = node.observers;
  if (observers === null) throw new Error("Reactive source has no observers");
  for (let i = 0; i < observers.length; i += 1) {
    const o = requiredItem(observers, i);
    if (o.state === 0) {
      o.state = PENDING;
      if (o.pure) {
        if (Updates === null) throw new Error("Reactive update queue is unavailable");
        Updates.push(o);
      } else {
        if (Effects === null) throw new Error("Reactive effect queue is unavailable");
        Effects.push(o);
      }
      if (o.observers !== null) markDownstream(o);
    }
  }
}

function cleanNode(node: ReactiveNode): void {
  const sources = node.sources;
  const sourceSlots = node.sourceSlots;
  if (sources !== null && sourceSlots !== null) {
    while (sources.length) {
      const source = requiredItem(sources, sources.length - 1);
      sources.pop();
      const index = requiredItem(sourceSlots, sourceSlots.length - 1);
      sourceSlots.pop();
      const obs = source.observers;
      const obsSlots = source.observerSlots;
      if (obs !== null && obsSlots !== null && obs.length) {
        const n = requiredItem(obs, obs.length - 1);
        obs.pop();
        const s = requiredItem(obsSlots, obsSlots.length - 1);
        obsSlots.pop();
        if (index < obs.length) {
          const nodeSourceSlots = n.sourceSlots;
          if (nodeSourceSlots === null) throw new Error("Reactive node has no source slots");
          nodeSourceSlots[s] = index;
          obs[index] = n;
          obsSlots[index] = s;
        }
      }
    }
  }
  const owned = node.owned;
  if (owned !== null) {
    for (let i = owned.length - 1; i >= 0; i--) cleanNode(requiredItem(owned, i));
    node.owned = null;
  }
  const cleanups = node.cleanups;
  if (cleanups !== null) {
    for (let i = cleanups.length - 1; i >= 0; i--) requiredItem(cleanups, i)();
    node.cleanups = null;
  }
  node.state = 0;
}

function castError(err: unknown): Error {
  if (err instanceof Error) return err;
  return new Error(typeof err === "string" ? err : "Unknown error", { cause: err });
}

function disposeAll(d: (() => void)[]): void {
  for (let i = 0; i < d.length; i++) requiredItem(d, i)();
}

/** Keyed list reconciler: items kept by reference keep their mapped result
 *  and scope; new items run `mapFn` in a fresh root; removed items dispose.
 *  Each item's index is a signal that follows its moves. */
export function mapArray<T, U>(
  list: () => readonly T[],
  mapFn: (item: T, index: () => number) => U,
): () => U[] {
  let items: T[] = [];
  let mapped: U[] = [];
  let disposers: (() => void)[] = [];
  let len = 0;
  let indexes: ((v: number) => void)[] = [];

  onCleanup(() => {
    disposeAll(disposers);
  });
  return () => {
    const newItems = list();
    const newLen = newItems.length;
    return untrack(() => {
      let j = 0;
      const mapper = (disposer: () => void): U => {
        disposers[j] = disposer;
        const index = createSignal(j);
        indexes[j] = index.write;
        return mapFn(requiredItem(newItems, j), index.read);
      };
      if (newLen === 0) {
        // Fast path for empty arrays.
        if (len !== 0) {
          disposeAll(disposers);
          disposers = [];
          items = [];
          mapped = [];
          len = 0;
          indexes = [];
        }
      } else if (len === 0) {
        // Fast path for a first fill.
        mapped = [];
        for (j = 0; j < newLen; j++) {
          items[j] = requiredItem(newItems, j);
          mapped.push(createRoot(mapper));
        }
        len = newLen;
      } else {
        // Slots for moved items, filled where `kept` says so.
        const temp: U[] = [];
        const tempDisposers: (() => void)[] = [];
        const tempIndexes: ((v: number) => void)[] = [];
        const kept = Array.from({ length: newLen }, () => false);
        let start = 0;
        let end = Math.min(len, newLen);
        // Skip the common prefix.
        while (start < end && items[start] === newItems[start]) start++;
        // Keep the common suffix.
        let newEnd = newLen - 1;
        for (
          end = len - 1;
          end >= start && newEnd >= start && items[end] === newItems[newEnd];
          end--, newEnd--
        ) {
          temp[newEnd] = requiredItem(mapped, end);
          tempDisposers[newEnd] = requiredItem(disposers, end);
          kept[newEnd] = true;
          tempIndexes[newEnd] = requiredItem(indexes, end);
        }
        // 0) Index the new items, scanning backwards so duplicates chain in order.
        const newIndices = new Map<T, number>();
        const newIndicesNext = Array.from({ length: newEnd + 1 }, () => -1);
        for (j = newEnd; j >= start; j--) {
          const item = requiredItem(newItems, j);
          const i = newIndices.get(item);
          newIndicesNext[j] = i === undefined ? -1 : i;
          newIndices.set(item, j);
        }
        // 1) Move each old item found in the new list; dispose the rest.
        for (let i = start; i <= end; i++) {
          const item = requiredItem(items, i);
          const found = newIndices.get(item);
          if (found !== undefined && found !== -1) {
            temp[found] = requiredItem(mapped, i);
            tempDisposers[found] = requiredItem(disposers, i);
            kept[found] = true;
            tempIndexes[found] = requiredItem(indexes, i);
            newIndices.set(item, requiredItem(newIndicesNext, found));
          } else requiredItem(disposers, i)();
        }
        // 2) Place every new value, reusing moved ones, mapping the rest.
        for (j = start; j < newLen; j++) {
          if (kept[j]) {
            mapped[j] = requiredItem(temp, j);
            disposers[j] = requiredItem(tempDisposers, j);
            indexes[j] = requiredItem(tempIndexes, j);
            requiredItem(indexes, j)(j);
          } else mapped[j] = createRoot(mapper);
        }
        // 3) Trim a shrunken list; 4) remember this list for the next update.
        mapped = mapped.slice(0, (len = newLen));
        items = newItems.slice(0);
      }
      return mapped;
    });
  };
}
