// pc-os/bus — the in-process pub/sub + properties seam (port of legacy/bus).
//
// Two primitives (D-Bus-inspired): SIGNALS (fire-and-forget broadcast via
// on/emit) and PROPERTIES (named last-value state via property(topic, initial)
// → get/set/on). Dispatch is synchronous; each handler is try/caught so one
// thrower can't break the chain. The bus is GLOBAL (v1 parity): topics are
// shared across every window/app so cross-window state sync works (a mail
// window emits TOPIC_RECEIVED, every other mail window's list updates).
//
// SES: payloads cross compartment boundaries, so every emitted value (and every
// property value) is structured-cloned to inert plain data host-side before it
// is delivered or stored. A payload carrying a function / host reference throws
// at the clone (DataCloneError) — rejecting the leak — rather than handing a
// live cross-realm reference to another compartment. So a subscriber always
// receives a fresh, inert copy; apps must emit JSON-/structured-cloneable data.

type SignalHandler = (payload: unknown) => void;
type PropertyHandler = (next: unknown, prev: unknown) => void;

const signalHandlers = new Map<string, Set<SignalHandler>>();
const propertyCells = new Map<string, { value: unknown; handlers: Set<PropertyHandler> }>();

/** Deep-copy to inert plain data; throws (DataCloneError) on a non-cloneable
 *  payload (function / host ref) so a live reference can't cross compartments. */
function inert<T>(payload: T): T {
  return globalThis.structuredClone(payload);
}

/** A named, last-value property cell — get/set/on, the v1 busProperty shape. */
export interface BusProperty {
  get(): unknown;
  set(next: unknown): void;
  /** Subscribe; fires immediately with (current, undefined) then on each change. Returns unsubscribe. */
  on(fn: PropertyHandler): () => void;
}

/** Subscribe to a signal topic. Returns an unsubscribe function. */
export function on(topic: string, fn: SignalHandler): () => void {
  let set = signalHandlers.get(topic);
  if (!set) {
    set = new Set();
    signalHandlers.set(topic, set);
  }
  set.add(fn);
  return () => { set.delete(fn); };
}

/** Broadcast an (inert-cloned) payload to every subscriber of a signal topic. */
export function emit(topic: string, payload: unknown): void {
  const safe = inert(payload);
  const set = signalHandlers.get(topic);
  if (!set) return;
  for (const fn of set) {
    try {
      fn(safe);
    } catch (e) {
      console.error("[bus] handler for", topic, "threw:", e);
    }
  }
}

/** Get or create a named property cell (first caller wins the initial value). */
export function property(topic: string, initial: unknown): BusProperty {
  let cell = propertyCells.get(topic);
  if (!cell) {
    cell = { value: inert(initial), handlers: new Set() };
    propertyCells.set(topic, cell);
  }
  const c = cell;
  return {
    get() {
      return c.value;
    },
    set(next: unknown) {
      const safe = inert(next);
      const prev = c.value;
      if (Object.is(prev, safe)) return;
      c.value = safe;
      for (const fn of c.handlers) {
        try {
          fn(safe, prev);
        } catch (e) {
          console.error("[bus] property handler for", topic, "threw:", e);
        }
      }
    },
    on(fn: PropertyHandler) {
      c.handlers.add(fn);
      try {
        fn(c.value, undefined);
      } catch (e) {
        console.error("[bus] property handler for", topic, "threw:", e);
      }
      return () => { c.handlers.delete(fn); };
    },
  };
}
