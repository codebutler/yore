// Single in-process event bus. D-Bus-inspired naming + properties; no
// network, no routing — just one Map of topic → handlers.
//
// Two primitives:
//
//   • Signals — fire-and-forget broadcast.
//       bus.on('yore.foo.changed', (payload) => …)   // returns unsubscribe
//       bus.emit('yore.foo.changed', payload)
//
//   • Properties — named state with last-value caching.
//       const p = bus.property('yore.foo.state', 'idle')
//       p.get()            // current value
//       p.set('running')   // updates + fires handlers if the value changed
//       p.on(fn)           // fires immediately with current, then on each
//                          // change. handler signature: (next, prev)
//
// Dispatch is synchronous. Each handler is wrapped in try/catch so one
// throwing subscriber can't break the chain.

import { setDevHook } from "../platform/dev-hooks.ts";
//
// Topic naming: yore.<service>.<signal-or-property>, kebab-case for
// multi-word leaves. e.g.
//   cb.network.state           (property)
//   cb.vfs.changed             (signal)
//   cb.window.before-close     (signal)
//
// onAny(fn) + snapshotProperties() + debug() are the introspection
// surface used by the Internals app's Bus tab and window.cbBus in DevTools.

// A structurally-matching object/array with unconstrained member values.
// Keeps `property(...).set` permissive for callers whose initial value
// inferred narrow member types (e.g. an `{ music: null }` initial later set
// to a real record, or a `string[]` initial set from a `(string | null)[]`
// the caller has already runtime-filtered).
type Loosened<T> = T extends readonly unknown[]
  ? readonly unknown[]
  : T extends object
    ? { [K in keyof T]: unknown }
    : T;

type SignalHandler = (payload: unknown) => void;
type PropertyHandler = (next: unknown, prev: unknown) => void;
type AnyHandler = (topic: string, payload: unknown, kind: "signal" | "property") => void;

/** Set where the bus cannot serve a program: an app worker's bus would be a
 *  private Map that crosses to nothing (#1973 § 6), so every call there fails
 *  with the reason instead of appearing to work. */
let unavailable: string | null = null;
export function markBusUnavailable(reason: string): void {
  unavailable = reason;
}
function assertAvailable(): void {
  if (unavailable) throw new Error(unavailable);
}

const signalHandlers = new Map<string, Set<SignalHandler>>(); // topic → Set<fn>
const propertyCells = new Map<string, { value: unknown; handlers: Set<PropertyHandler> }>(); // topic → { value, handlers: Set<fn> }
const anyHandlers = new Set<AnyHandler>(); // fn(topic, payload, kind)

// ── Signals ──────────────────────────────────────────────────────────

// A topic is the runtime key; subscribers supply its known payload type at the call site.
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters
export function on<T = unknown>(topic: string, fn: (payload: T) => void) {
  assertAvailable();
  let set = signalHandlers.get(topic);
  if (!set) {
    set = new Set();
    signalHandlers.set(topic, set);
  }
  const handlers = set;
  const handler = fn as SignalHandler;
  handlers.add(handler);
  return () => handlers.delete(handler);
}

export function emit(topic: string, payload?: unknown) {
  assertAvailable();
  const set = signalHandlers.get(topic);
  if (set) {
    for (const fn of set) {
      try {
        fn(payload);
      } catch (e) {
        console.error("[bus] handler for", topic, "threw:", e);
      }
    }
  }
  fireAny(topic, payload, "signal");
}

// ── Properties ───────────────────────────────────────────────────────

/** Named state with its last value kept: read it, set it, hear it change.
 *  An exported `BusProperty` of a `@wren-service` module is a Wren property
 *  of that service plus an `on<Name>Change` event (sdk/wren/gen). */
export interface BusProperty<T> {
  /** The current value. */
  get(): T;
  /** Changes the value; handlers hear it when it differs. */
  set(next: T | Loosened<T>): void;
  /** Hears every change as (next, prev), and once at once with the current
   *  value (prev undefined); returns the unsubscribe. */
  on(fn: (next: T, prev: T | undefined) => void): () => boolean;
}

export function property<T = unknown>(topic: string, initial: T): BusProperty<T> {
  // First caller wins the initial value. Later callers get the existing
  // cell so multiple modules importing the same topic see the same state.
  // Availability is checked on use (.get/.set/.on) rather than declaration so
  // service modules that declare a bus property at top level can still be
  // imported in an app worker for their proxied functions.
  let found = propertyCells.get(topic);
  if (!found) {
    found = { value: initial, handlers: new Set() };
    propertyCells.set(topic, found);
  }
  const cell = found;
  return {
    get() {
      assertAvailable();
      return cell.value as T;
    },
    set(next: T | Loosened<T>) {
      assertAvailable();
      const prev = cell.value;
      if (Object.is(prev, next)) return;
      cell.value = next;
      for (const fn of cell.handlers) {
        try {
          fn(next, prev);
        } catch (e) {
          console.error("[bus] property handler for", topic, "threw:", e);
        }
      }
      fireAny(topic, next, "property");
    },
    // Initial delivery has no previous value; later deliveries retain T.
    on(fn: (next: T, prev: T | undefined) => void) {
      assertAvailable();
      const handler = fn as PropertyHandler;
      cell.handlers.add(handler);
      // Fire immediately with current value so subscribers don't have
      // to call .get() themselves to bootstrap.
      try {
        handler(cell.value, undefined);
      } catch (e) {
        console.error("[bus] property handler for", topic, "threw:", e);
      }
      return () => cell.handlers.delete(handler);
    },
  };
}

// ── Introspection ────────────────────────────────────────────────────

// Wildcard observer. Fires on every signal emit + every property set,
// with (topic, payload, kind: 'signal' | 'property'). Used by the
// Internals Bus tab to show a live event log without subscribing to
// each topic.
export function onAny(fn: AnyHandler) {
  anyHandlers.add(fn);
  return () => anyHandlers.delete(fn);
}

function fireAny(topic: string, payload: unknown, kind: "signal" | "property") {
  for (const fn of anyHandlers) {
    try {
      fn(topic, payload, kind);
    } catch (e) {
      console.error("[bus] onAny handler threw:", e);
    }
  }
}

// Snapshot of every property's current value, for the property browser.
// Returns a fresh object each call — safe to mutate.
export function snapshotProperties() {
  const out: Record<string, unknown> = {};
  for (const [topic, cell] of propertyCells) out[topic] = cell.value;
  return out;
}

// Topic catalog. signals lists topics that have at least one subscriber
// AND/OR have been emitted (every emit creates the bucket lazily?). To
// keep this honest, signals only lists topics with current subscribers
// — emitting into the void doesn't pollute the listing.
export function debug() {
  return {
    signals: [...signalHandlers.keys()].sort(),
    properties: [...propertyCells.keys()].sort(),
    counts: {
      signalSubs: sumSizes(signalHandlers),
      propertySubs: sumSizes(propertyCells, (c) => c.handlers.size),
      anySubs: anyHandlers.size,
    },
  };
}

function sumSizes<V>(map: Map<string, V>, sizeOf?: (v: V) => number) {
  let n = 0;
  for (const v of map.values()) n += sizeOf ? sizeOf(v) : (v as { size: number }).size;
  return n;
}

// Dev convenience: cbBus exposes the whole bus surface in the browser console.
setDevHook("cbBus", { on, emit, property, onAny, snapshotProperties, debug });
