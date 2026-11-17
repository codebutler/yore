// Unit coverage for the reactive seam's CONTRACT — the semantics the toolkit's
// DOM bindings and `each()` retention rely on, pinned so an engine change
// that alters them fails here instead of visually. The engine
// (internal/reactive.ts) is a port of Solid's reactive core; these tests are
// the orderings that port promises to keep.

import { test, expect } from "bun:test";
import { signal, computed, effect, root, onCleanup, untrack, mapArray, batch } from "./signal.ts";

test("signal: get returns current value; set replaces it", () => {
  const s = signal(1);
  expect(s.get()).toBe(1);
  s.set(2);
  expect(s.get()).toBe(2);
});

test("signal: function values are stored literally, not treated as updaters", () => {
  const fn = () => "a";
  const fn2 = () => "b";
  const s = signal<() => string>(fn);
  expect(s.get()).toBe(fn);
  s.set(fn2); // a bare setter would CALL fn2 as an updater and store "b"
  expect(s.get()).toBe(fn2);
});

test("effect: runs synchronously on creation and flushes synchronously on set", () => {
  const s = signal(1);
  const seen: number[] = [];
  const dispose = effect(() => {
    seen.push(s.get());
  });
  expect(seen).toEqual([1]); // sync first run
  s.set(2);
  expect(seen).toEqual([1, 2]); // sync flush — DOM bindings read back immediately
  dispose();
  s.set(3);
  expect(seen).toEqual([1, 2]); // disposed effects never re-run
});

test("signal: setting an identical value does not re-notify (=== equality)", () => {
  const s = signal(5);
  let runs = 0;
  effect(() => {
    s.get();
    runs++;
  });
  s.set(5);
  expect(runs).toBe(1);
  s.set(6);
  expect(runs).toBe(2);
});

test("computed: caches per version and recomputes when a dep changes", () => {
  const s = signal(2);
  let computes = 0;
  const double = computed(() => {
    computes++;
    return s.get() * 2;
  });
  expect(double.get()).toBe(4);
  expect(double.get()).toBe(4);
  expect(computes).toBe(1); // cached
  s.set(3);
  expect(double.get()).toBe(6);
  expect(computes).toBe(2);
});

test("computed: chains propagate through effects synchronously", () => {
  const s = signal(1);
  const plusOne = computed(() => s.get() + 1);
  const doubled = computed(() => plusOne.get() * 2);
  const seen: number[] = [];
  effect(() => {
    seen.push(doubled.get());
  });
  s.set(4);
  expect(seen).toEqual([4, 10]);
});

test("untrack: reads inside untrack do not subscribe the effect", () => {
  const tracked = signal(0);
  const untracked = signal(0);
  let runs = 0;
  effect(() => {
    tracked.get();
    untrack(() => untracked.get());
    runs++;
  });
  untracked.set(1);
  expect(runs).toBe(1); // untracked dep — no re-run
  tracked.set(1);
  expect(runs).toBe(2);
});

test("root: disposing the scope stops effects created inside it (auto-attach)", () => {
  const s = signal(0);
  let runs = 0;
  const dispose = root((d) => {
    effect(() => {
      s.get();
      runs++;
    });
    return d;
  });
  s.set(1);
  expect(runs).toBe(2);
  dispose(); // the effect's own disposer was never called — the OWNER cascades
  s.set(2);
  expect(runs).toBe(2);
});

test("onCleanup: runs when the owning scope disposes, once", () => {
  let cleanups = 0;
  const dispose = root((d) => {
    onCleanup(() => cleanups++);
    return d;
  });
  expect(cleanups).toBe(0);
  dispose();
  expect(cleanups).toBe(1);
  dispose(); // idempotent
  expect(cleanups).toBe(1);
});

// ── mapArray: the retention contract behind each() ──
// Items kept by REFERENCE across updates keep their mapped result (the live
// row); only new items run `map`, only removed items run their onCleanup.
// This is what makes hover/focus/caret survive list updates — and what a
// store defeats if it recreates objects instead of reconciling in place.

interface Item {
  id: string;
}

function retainedHarness() {
  const items = signal<Item[]>([]);
  const mapped: string[] = []; // ids the mapper ran for
  const cleaned: string[] = []; // ids whose per-item scope was disposed
  const results = new Map<Item, object>(); // item → mapped identity
  let latest: object[] = [];
  const dispose = root((d) => {
    const rows = mapArray(
      () => items.get(),
      (item) => {
        mapped.push(item.id);
        const row = { id: item.id }; // stand-in for a rendered Widget
        results.set(item, row);
        onCleanup(() => cleaned.push(item.id));
        return row;
      },
    );
    effect(() => {
      latest = rows();
    });
    return d;
  });
  return { items, mapped, cleaned, results, latest: () => latest, dispose };
}

test("mapArray: retained references keep their mapped result; only new items map", () => {
  const h = retainedHarness();
  const a: Item = { id: "a" };
  const b: Item = { id: "b" };
  h.items.set([a, b]);
  expect(h.mapped).toEqual(["a", "b"]);
  const rowA = h.latest()[0];

  const c: Item = { id: "c" };
  h.items.set([a, b, c]); // same a/b refs, one new item
  expect(h.mapped).toEqual(["a", "b", "c"]); // mapper ran ONLY for c
  expect(h.cleaned).toEqual([]);
  expect(h.latest()[0]).toBe(rowA); // a's row identity survived

  h.dispose();
});

test("mapArray: reorder preserves every mapped identity without re-mapping", () => {
  const h = retainedHarness();
  const a: Item = { id: "a" };
  const b: Item = { id: "b" };
  const c: Item = { id: "c" };
  h.items.set([a, b, c]);
  const [rowA, rowB, rowC] = h.latest();

  h.items.set([c, a, b]);
  expect(h.mapped).toEqual(["a", "b", "c"]); // no re-map at all
  expect(h.latest()).toEqual([rowC, rowA, rowB]); // same identities, new order
  expect(h.cleaned).toEqual([]);

  h.dispose();
});

test("mapArray: removed items dispose their per-item scope; the rest survive", () => {
  const h = retainedHarness();
  const a: Item = { id: "a" };
  const b: Item = { id: "b" };
  const c: Item = { id: "c" };
  h.items.set([a, b, c]);

  h.items.set([a, c]);
  expect(h.cleaned).toEqual(["b"]);
  expect(h.mapped).toEqual(["a", "b", "c"]); // survivors did not re-map

  h.dispose();
  expect(h.cleaned.sort()).toEqual(["a", "b", "c"]); // teardown disposes the rest

  h.items.set([a]); // after dispose the list is inert
  expect(h.mapped).toEqual(["a", "b", "c"]);
});

test("mapArray: a RECREATED object rebuilds its row (the store identity rule)", () => {
  const h = retainedHarness();
  const a1: Item = { id: "a" };
  h.items.set([a1]);
  const rowBefore = h.latest()[0];

  const a2: Item = { id: "a" }; // same content, NEW reference — a store that
  h.items.set([a2]); //             clear+reloads does this and defeats retention
  expect(h.mapped).toEqual(["a", "a"]); // re-mapped
  expect(h.cleaned).toEqual(["a"]); // old row disposed
  expect(h.latest()[0]).not.toBe(rowBefore);

  h.dispose();
});

test("batch: effects run once after the block, never between its sets", () => {
  const first = signal("Ada");
  const last = signal("Lovelace");
  const seen: string[] = [];
  effect(() => {
    seen.push(`${first.get()} ${last.get()}`);
  });
  batch(() => {
    first.set("Grace");
    last.set("Hopper");
  });
  expect(seen).toEqual(["Ada Lovelace", "Grace Hopper"]);
});

test("labels: computed and effect take an optional name and behave the same", () => {
  const n = signal(1);
  const double = computed(() => n.get() * 2, "double");
  const seen: number[] = [];
  effect(() => {
    seen.push(double.get());
  }, "watch");
  n.set(4);
  expect(seen).toEqual([2, 8]);
});

// effect() registers its disposer on the owner as a cleanup where it is
// created, so it runs in that place in the newest-first order.
test("onCleanup: an owner's cleanups run newest first, effects in creation order", () => {
  const order: string[] = [];
  const dispose = root((d) => {
    onCleanup(() => order.push("root-first"));
    effect(() => {
      onCleanup(() => order.push("child"));
    });
    onCleanup(() => order.push("root-second"));
    return d;
  });
  dispose();
  expect(order).toEqual(["root-second", "child", "root-first"]);
});

test("computed: a diamond recomputes once per change and never shows a mixed state", () => {
  const a = signal(1);
  const left = computed(() => a.get() + 1);
  const right = computed(() => a.get() * 10);
  const seen: string[] = [];
  effect(() => {
    seen.push(`${String(left.get())}/${String(right.get())}`);
  });
  a.set(2);
  expect(seen).toEqual(["2/10", "3/20"]);
});

test("effect: a set made during a flush runs in the same flush", () => {
  const source = signal(1);
  const relay = signal(0);
  const seen: number[] = [];
  effect(() => {
    relay.set(source.get() * 2);
  });
  effect(() => {
    seen.push(relay.get());
  });
  source.set(5);
  expect(seen).toEqual([2, 10]);
});

test("effect: a nested effect is disposed and recreated when its parent re-runs", () => {
  const outer = signal(0);
  const inner = signal("a");
  const log: string[] = [];
  const dispose = effect(() => {
    const n = outer.get();
    effect(() => {
      log.push(`${String(n)}:${inner.get()}`);
    });
  });
  inner.set("b");
  outer.set(1);
  inner.set("c");
  dispose();
  inner.set("d");
  expect(log).toEqual(["0:a", "0:b", "1:b", "1:c"]);
});

test("root: a root that takes no dispose parameter is unowned and never disposed", () => {
  const s = signal(1);
  const seen: number[] = [];
  const outer = root((d) => {
    root(() => {
      effect(() => {
        seen.push(s.get());
      });
    });
    return d;
  });
  outer();
  s.set(2);
  expect(seen).toEqual([1, 2]);
});

test("mapArray: a map that takes an index gets a live index signal", () => {
  const a = { id: "a" };
  const b = { id: "b" };
  const list = signal([a, b]);
  let maps = 0;
  const labels = root(() => {
    const mapped = mapArray(
      () => list.get(),
      (item, index) => {
        maps++;
        return () => `${item.id}${String(index())}`;
      },
    );
    return computed(() =>
      mapped()
        .map((label) => label())
        .join(","),
    );
  });
  expect(labels.get()).toBe("a0,b1");
  list.set([b, a]);
  expect(labels.get()).toBe("b0,a1");
  expect(maps).toBe(2);
});

function throwNonError(value: string): never {
  // oxlint-disable-next-line typescript/only-throw-error -- the test covers normalization of a non-Error thrown value.
  throw value;
}

test("errors: a thrown non-Error reaches the caller as an Error", () => {
  const s = signal(0);
  effect(() => {
    if (s.get() === 1) throwNonError("boom");
  });
  expect(() => {
    s.set(1);
  }).toThrow("boom");
});
