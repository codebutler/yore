// Single in-process event bus. D-Bus-inspired naming + properties; no
// network, no routing — just one Map of topic → handlers.
//
// Two primitives:
//
//   • Signals — fire-and-forget broadcast.
//       bus.on('cb.foo.changed', (payload) => …)   // returns unsubscribe
//       bus.emit('cb.foo.changed', payload)
//
//   • Properties — named state with last-value caching.
//       const p = bus.property('cb.foo.state', 'idle')
//       p.get()            // current value
//       p.set('running')   // updates + fires handlers if the value changed
//       p.on(fn)           // fires immediately with current, then on each
//                          // change. handler signature: (next, prev)
//
// Dispatch is synchronous. Each handler is wrapped in try/catch so one
// throwing subscriber can't break the chain.
//
// Topic naming: cb.<service>.<signal-or-property>, kebab-case for
// multi-word leaves. e.g.
//   cb.network.state           (property)
//   cb.vfs.changed             (signal)
//   cb.window.before-close     (signal)
//
// onAny(fn) + snapshotProperties() + debug() are the introspection
// surface used by the Internals app's Bus tab and window.cbBus in DevTools.

import { CalendarEventRecord } from "./apps/calendar/store";
import { Task } from "./apps/tasks/store";

const signalHandlers = new Map(); // topic → Set<fn>
const propertyCells = new Map(); // topic → { value, handlers: Set<fn> }
const anyHandlers = new Set(); // fn(topic, payload, kind)

// ── Signals ──────────────────────────────────────────────────────────

export function on(topic: string, fn) {
  let set = signalHandlers.get(topic);
  if (!set) {
    set = new Set();
    signalHandlers.set(topic, set);
  }
  set.add(fn);
  return () => set.delete(fn);
}

export function emit(topic: string, payload: { app?: any; label?: any; group?: any; path?: any; id?: any; key?: string; chan?: string; nick?: any; text?: string; buddy?: string; envelope?: { receivedAt: number; readAt: any; from: string; to: string; msgId: string; sig: string; fromName?: string; v?: number; toName?: string; subject?: string; body?: string; sentAt?: number; attempts?: number; kind?: string; }; msgId?: string; from?: string; subject?: string; body?: string; kind?: string; event?: CalendarEventRecord; task?: Task | { id: string; text: string; done?: boolean; due?: string | null; createdAt?: number; completedAt?: number | null; }; enabled?: boolean; gateway?: string; cidr?: any; ports?: { id: string; mac: string; attached: boolean; waiting: boolean; }[]; services?: { port: number; label: string; listening: boolean; }[]; leases?: { mac: string; ip: string; hostname: any; }[]; }) {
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

export function property(topic: string, initial: string | boolean | string[]) {
  // First caller wins the initial value. Later callers get the existing
  // cell so multiple modules importing the same topic see the same state.
  let cell = propertyCells.get(topic);
  if (!cell) {
    cell = { value: initial, handlers: new Set() };
    propertyCells.set(topic, cell);
  }
  return {
    get() {
      return cell.value;
    },
    set(next: boolean | any[]) {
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
    on(fn) {
      cell.handlers.add(fn);
      // Fire immediately with current value so subscribers don't have
      // to call .get() themselves to bootstrap.
      try {
        fn(cell.value, undefined);
      } catch (e) {
        console.error("[bus] property handler for", topic, "threw:", e);
      }
      return () => cell.handlers.delete(fn);
    },
  };
}

// ── Introspection ────────────────────────────────────────────────────

// Wildcard observer. Fires on every signal emit + every property set,
// with (topic, payload, kind: 'signal' | 'property'). Used by the
// Internals Bus tab to show a live event log without subscribing to
// each topic.
export function onAny(fn: unknown) {
  anyHandlers.add(fn);
  return () => anyHandlers.delete(fn);
}

function fireAny(topic: any, payload: any, kind: string) {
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
  const out = {};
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
      propertySubs: sumSizes(propertyCells, (c: { handlers: { size: any; }; }) => c.handlers.size),
      anySubs: anyHandlers.size,
    },
  };
}

function sumSizes(map: any[] | Map<any, any>, sizeOf: { (c: any): any; (arg0: any): any; }) {
  let n = 0;
  for (const v of map.values()) n += sizeOf ? sizeOf(v) : v.size;
  return n;
}

// Dev convenience: window.cbBus exposes the whole bus surface in the
// browser console.
if (typeof window !== "undefined") {
  window.cbBus = { on, emit, property, onAny, snapshotProperties, debug };
}
