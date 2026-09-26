// Wren↔bus bridge — see docs/cross-app-scripting.md §3-4.
//
// Subscriptions live per VM. When a script calls Bus.on(topic, fn),
// the Wren side stashes the closure under an id N, then asks the host
// to register a JS-side busOn that wakes the VM via vm.interpret with
// "BusDispatch_.fire(N, payloadJson)". When the VM is disposed, the
// bridge walks its sub list and unsubscribes.
//
// Re-entrancy: bus handlers do NOT run synchronously inside the
// emit — they queue onto the same `tail` chain createVM uses for
// interprets, so a Bus.emit issued from inside a running interpret
// fires the handler AFTER the current interpret completes. This is
// intentional (ASYNCIFY has one suspended-stack slot per module, so
// re-entering the VM mid-interpret would deadlock).
//
// Deps injected (not imported) so bus-bridge.test.js can run against
// stubs under bun test:
//
//   bus       — { on, emit }                      (sdk/system/bus.js)
//   isPublic  — (topic) → bool                    (script-public allowlist)
//   isEmittable — (topic) → bool                  (scripts can emit this)
//   sanitize  — (payload) → JSON-able             (drops DOM nodes, cycles)
//
// Each VM gets its own bridge via createBusBridge(...). The bridge
// closes over the VM's interpret hook so payload delivery wakes the
// right VM.

class BusError extends YoreError {
  constructor(code: string, message: string) {
    super(message, code);
  }
}
const fail = (code: string, message: string): never => {
  throw new BusError(code, message);
};

/**
 * @param {{
 *   vmInterpret: (src: string) => Promise<number>,
 *   bus: { on: (topic: string, fn: (payload: unknown) => void) => () => void,
 *          emit: (topic: string, payload: unknown) => void },
 *   isPublic: (topic: string) => boolean,
 *   isEmittable: (topic: string) => boolean,
 *   sanitize?: (payload: unknown) => unknown,
 *   onWarn?: (err: unknown, topic: string) => void,
 * }} deps
 */
export function createBusBridge({
  vmInterpret,
  bus,
  isPublic,
  isEmittable,
  sanitize = (v) => v,
  onWarn = (err, topic) => console.warn("[bus-bridge]", topic, err),
}: {
  vmInterpret: (src: string) => Promise<number>;
  bus: {
    on: (topic: string, fn: (payload: unknown) => void) => () => void;
    emit: (topic: string, payload: unknown) => void;
  };
  isPublic: (topic: string) => boolean;
  isEmittable: (topic: string) => boolean;
  sanitize?: (payload: unknown) => unknown;
  onWarn?: (err: unknown, topic: string) => void;
}) {
  /** id → { topic, unsub }. id matches the Wren-side handler id. */
  const subs = new Map<number, { topic: string; unsub: () => void }>();
  /** id → unsub for wildcard onAny handlers (no fixed topic). */
  const anySubs = new Map<number, { unsub: () => void }>();
  let disposed = false;

  // Serialize a payload safely for embedding inside Wren source. The
  // payload arrives as a JS value (could be anything emitted on the bus);
  // sanitize drops DOM/functions, then JSON.stringify + JSON.stringify
  // again to escape it as a Wren string literal that can be JSON.parsed
  // on the Wren side.
  function asWrenStringLiteral(payload: unknown) {
    const safe = sanitize(payload);
    // First stringify produces the JSON the Wren side will parse;
    // second stringify embeds it as a Wren-readable string literal.
    // Wren interpolates "%(...)" inside string literals, so a payload
    // carrying user text like "%(Chat.me)" would compile-error (or
    // inject) — escape every % with Wren's \% escape.
    return JSON.stringify(JSON.stringify(safe == null ? null : safe)).replace(/%/g, "\\%");
  }

  function deliver(id: number, topic: string, payload: unknown) {
    if (disposed) return;
    const wrenSrc = `BusDispatch_.fire(${id}, ${asWrenStringLiteral(payload)})`;
    // Tail-queued; can't overlap with the current interpret.
    Promise.resolve(vmInterpret(wrenSrc)).catch((e) => onWarn(e, topic));
  }

  function deliverAny(id: number, topic: string, payload: unknown) {
    if (disposed) return;
    const wrenSrc = `BusDispatch_.fireAny(${id}, ${JSON.stringify(topic)}, ${asWrenStringLiteral(payload)})`;
    Promise.resolve(vmInterpret(wrenSrc)).catch((e) => onWarn(e, topic));
  }

  function on(topic: string, id: number) {
    if (disposed) fail("VM_DISPOSED", "VM disposed");
    if (!isPublic(topic)) fail("UNKNOWN_TOPIC", `no public topic "${topic}"`);
    if (subs.has(id)) {
      // Re-using an id replaces the old subscription. Keeps the Wren-side
      // BusDispatch_.handlers map tidy.
      try {
        subs.get(id)?.unsub();
      } catch {}
      subs.delete(id);
    }
    const unsub = bus.on(topic, (payload) => deliver(id, topic, payload));
    subs.set(id, { topic, unsub });
  }

  function onAny(id: number) {
    if (disposed) fail("VM_DISPOSED", "VM disposed");
    if (anySubs.has(id)) {
      try {
        anySubs.get(id)?.unsub();
      } catch {}
      anySubs.delete(id);
    }
    // Subscribe to every PUBLIC topic in one shot. Internal `yore.*`
    // topics are deliberately omitted (same rationale as on()).
    const unsubs: (() => void)[] = [];
    for (const topic of publicTopicsIterable()) {
      const u = bus.on(topic, (payload) => deliverAny(id, topic, payload));
      unsubs.push(u);
    }
    anySubs.set(id, {
      unsub: () => {
        for (const u of unsubs) {
          try {
            u();
          } catch {}
        }
      },
    });
  }

  function off(id: number) {
    const entry = subs.get(id);
    if (entry) {
      try {
        entry.unsub();
      } catch {}
      subs.delete(id);
    }
    const anyEntry = anySubs.get(id);
    if (anyEntry) {
      try {
        anyEntry.unsub();
      } catch {}
      anySubs.delete(id);
    }
  }

  function offAll() {
    for (const { unsub } of subs.values()) {
      try {
        unsub();
      } catch {}
    }
    subs.clear();
    for (const { unsub } of anySubs.values()) {
      try {
        unsub();
      } catch {}
    }
    anySubs.clear();
  }

  function emit(topic: string, payload: unknown) {
    if (typeof topic !== "string") fail("BAD_ARGS", "topic must be a string");
    if (!isEmittable(topic)) {
      // ASCII-only message — em-dash and other multi-byte chars don't
      // round-trip cleanly across the WASM string bridge.
      fail(
        "TOPIC_OWNED",
        `cannot emit "${topic}" - owned by an app or the system; pick a non-public name like "script.${topic}"`,
      );
    }
    // Note: emit is fire-and-forget on the bus, no return value.
    bus.emit(topic, sanitize(payload));
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    offAll();
  }

  // Iterable of public topics — needed for onAny. Pulled lazily so the
  // bridge doesn't import the registry directly (kept dep-light).
  let publicTopicsIterableImpl: (() => Iterable<string>) | null = null;
  function publicTopicsIterable() {
    if (!publicTopicsIterableImpl) {
      // Lazy fallback: empty (no onAny fires). Tests override via setter.
      return [];
    }
    return publicTopicsIterableImpl();
  }
  function setPublicTopicsIterable(fn: () => Iterable<string>) {
    publicTopicsIterableImpl = fn;
  }

  return {
    on,
    off,
    offAll,
    emit,
    onAny,
    dispose,
    setPublicTopicsIterable,
    // Inspection hooks for tests:
    _subCount: () => subs.size + anySubs.size,
    _topicForId: (id: number) => subs.get(id)?.topic ?? null,
  };
}

export { BusError };
import { YoreError } from "../std/errors.ts";
