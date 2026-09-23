import type {
  KeyboardRegistrationOptions,
  KeyboardTier,
  KeyDispatchResult,
  KeyHandler,
  KeyInput,
  KeySequenceCancellationReason,
  KeySequenceIdentity,
  KeySequenceRoute,
  KeySequenceRouteFactory,
} from "./keyboard.ts";

interface Registration {
  readonly name: string;
  readonly factory: KeySequenceRouteFactory;
  active: boolean;
}

type RouteState = "live" | "completed" | "retiring" | "retired";

interface RouteRecord {
  readonly registration: Registration;
  readonly route: KeySequenceRoute;
  state: RouteState;
}

type SequenceState = "provisional" | "routable" | "terminal" | "cancelled" | "retired";

interface KeySequence {
  readonly routeKey: string;
  readonly identity: KeySequenceIdentity;
  readonly routes: RouteRecord[];
  pendingRegistration?: Registration;
  state: SequenceState;
  retirementReason?: KeySequenceCancellationReason;
}

interface Retirement {
  readonly record: RouteRecord;
  readonly reason: KeySequenceCancellationReason;
}

const disposition = (suppressed: boolean, stopped: boolean): KeyDispatchResult =>
  Object.freeze({
    nativeDefault: suppressed ? "suppress" : "allow",
    propagation: stopped ? "stop" : "continue",
  });

const ignored = (): KeyDispatchResult => disposition(false, false);

const sequenceKey = (event: KeyInput): string =>
  JSON.stringify(
    event.code
      ? ["code", event.code, event.location]
      : ["fallback", event.key, event.keyCode, event.location],
  );

const aggregate = (primary: unknown, cleanup: readonly unknown[], message: string): never => {
  if (cleanup.length === 0) throw primary;
  throw new AggregateError([primary, ...cleanup], message);
};

/** Independent keyboard stack; the host supplies semantic samples. */
export class UiKeyboard {
  #disposed = false;
  readonly #handlers: Record<KeyboardTier, Registration[]> = {
    global: [],
    semantic: [],
    transient: [],
  };
  readonly #routes = new Map<string, KeySequence>();
  readonly #sequences = new Set<KeySequence>();

  /**
   * Compatibility registration for per-event handlers. Its route cancellation is deliberately
   * a no-op: a legacy handler has no exact held-state receipt to release.
   */
  push = (
    name: string,
    handler: KeyHandler,
    options: KeyboardRegistrationOptions = {},
  ): (() => void) =>
    this.#register(
      name,
      () => ({
        deliver: handler,
        cancel() {},
      }),
      options,
    );

  /** Register one factory that creates an exact owner for each admitted key sequence. */
  pushRoute = (
    name: string,
    factory: KeySequenceRouteFactory,
    options: KeyboardRegistrationOptions = {},
  ): (() => void) => this.#register(name, factory, options);

  dispatch(event: KeyInput): KeyDispatchResult {
    if (this.#disposed) return ignored();
    const key = sequenceKey(event);
    if (event.kind === "up") return this.#finish(key, event);
    if (event.repeat) return this.#repeat(key, event);
    return this.#begin(key, event);
  }

  /** Cancel only sequences live at entry. Cancellation callbacks may establish replacements. */
  cancelSequences(): void {
    const failures = this.#cancelMatching(() => true, "host-cancelled");
    if (failures.length)
      throw new AggregateError(failures, "Keyboard sequence cancellation failed");
  }

  get activeSequenceCount(): number {
    return this.#routes.size;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const handlers of Object.values(this.#handlers)) {
      for (const entry of handlers) entry.active = false;
      handlers.length = 0;
    }
    const failures = this.#cancelMatching(() => true, "keyboard-disposed");
    this.#routes.clear();
    this.#sequences.clear();
    if (failures.length) throw new AggregateError(failures, "UI keyboard disposal failed");
  }

  #register(
    name: string,
    factory: KeySequenceRouteFactory,
    options: KeyboardRegistrationOptions,
  ): () => void {
    if (this.#disposed) throw new Error("UI keyboard is disposed");
    const handlers = this.#handlers[options.tier ?? "transient"];
    const entry: Registration = { name, factory, active: true };
    handlers.push(entry);
    return () => {
      if (!entry.active) return;
      entry.active = false;
      const index = handlers.indexOf(entry);
      if (index >= 0) handlers.splice(index, 1);
      const failures = this.#cancelMatching(
        (sequence) =>
          sequence.pendingRegistration === entry ||
          sequence.routes.some((record) => record.registration === entry),
        "registration-disposed",
      );
      if (failures.length)
        throw new AggregateError(failures, "Keyboard registration cancellation failed");
    };
  }

  #begin(key: string, event: KeyInput): KeyDispatchResult {
    const previous = this.#routes.get(key);
    const sequence: KeySequence = {
      routeKey: key,
      identity: Object.freeze({
        code: event.code,
        key: event.key,
        keyCode: event.keyCode,
        location: event.location,
      }),
      routes: [],
      state: "provisional",
    };
    this.#routes.set(key, sequence);
    this.#sequences.add(sequence);

    if (previous) {
      const failures = this.#retireSequences([previous], "replaced");
      if (failures.length) {
        const cleanup = this.#current(sequence)
          ? this.#retireSequences([sequence], "delivery-failed")
          : [];
        throw new AggregateError(
          [...failures, ...cleanup],
          "Replaced keyboard sequence cancellation failed",
        );
      }
      if (!this.#current(sequence)) return ignored();
    }

    const snapshot = Object.freeze(
      (["transient", "semantic", "global"] as const).flatMap((tier) =>
        [...this.#handlers[tier]].reverse(),
      ),
    );
    const state = this.#sample(event);
    try {
      for (const registration of snapshot) {
        if (!this.#current(sequence)) break;
        if (!registration.active) continue;
        sequence.pendingRegistration = registration;
        let route: KeySequenceRoute;
        try {
          route = registration.factory(sequence.identity);
        } finally {
          if (sequence.pendingRegistration === registration)
            sequence.pendingRegistration = undefined;
        }
        if (!this.#current(sequence) || !registration.active) {
          const reason = this.#orphanReason(sequence, registration);
          const failures = this.#retireOrphan(route, reason);
          if (failures.length) throw failures[0];
          continue;
        }

        const record: RouteRecord = { registration, route, state: "live" };
        sequence.routes.push(record);
        this.#deliverRecord(record, state.sample, false);
        if (!this.#current(sequence) || state.stopped()) break;
      }
      if (this.#current(sequence) && sequence.state === "provisional") sequence.state = "routable";
      return state.result();
    } catch (error) {
      return aggregate(
        error,
        this.#retireSequences([sequence], "delivery-failed"),
        "Keyboard delivery failed",
      );
    }
  }

  #repeat(key: string, event: KeyInput): KeyDispatchResult {
    const sequence = this.#routes.get(key);
    if (!sequence || !this.#current(sequence)) return ignored();
    const state = this.#sample(event);
    const snapshot = Object.freeze([...sequence.routes]);
    try {
      for (const record of snapshot) {
        if (!this.#current(sequence)) break;
        if (record.state !== "live") continue;
        this.#deliverRecord(record, state.sample, false);
        if (!this.#current(sequence) || state.stopped()) break;
      }
      return state.result();
    } catch (error) {
      return aggregate(
        error,
        this.#retireSequences([sequence], "delivery-failed"),
        "Keyboard delivery failed",
      );
    }
  }

  #finish(key: string, event: KeyInput): KeyDispatchResult {
    const sequence = this.#routes.get(key);
    if (!sequence || !this.#current(sequence)) return ignored();
    this.#routes.delete(key);
    sequence.state = "terminal";
    sequence.retirementReason = "terminal-blocked";

    const state = this.#sample(event);
    const snapshot = Object.freeze([...sequence.routes]);
    try {
      for (let index = 0; index < snapshot.length; index += 1) {
        const record = snapshot[index];
        if (!this.#terminal(sequence)) break;
        if (record.state !== "live") continue;
        this.#deliverRecord(record, state.sample, true);
        if (!this.#terminal(sequence)) break;
        if (state.stopped()) {
          const failures = this.#retireTerminal(sequence, "terminal-blocked");
          if (failures.length)
            throw new AggregateError(failures, "Blocked keyboard route cancellation failed");
          return state.result();
        }
      }
      if (this.#terminal(sequence)) this.#complete(sequence);
      return state.result();
    } catch (error) {
      return aggregate(
        error,
        this.#retireTerminal(sequence, "delivery-failed"),
        "Keyboard delivery failed",
      );
    }
  }

  #deliverRecord(record: RouteRecord, event: KeyInput, terminal: boolean): boolean | void {
    const handled = record.route.deliver(event);
    if (terminal && record.state === "live") record.state = "completed";
    if (handled === true) event.consume();
    return handled;
  }

  #sample(event: KeyInput): {
    readonly sample: KeyInput;
    stopped(): boolean;
    result(): KeyDispatchResult;
  } {
    let consumed = false;
    let suppressed = false;
    let stopped = false;
    const sample: KeyInput = Object.freeze({
      ...event,
      preventDefault: () => {
        suppressed = true;
        event.preventDefault();
      },
      stopPropagation: () => {
        stopped = true;
        event.stopPropagation?.();
      },
      consume: () => {
        if (!consumed) {
          consumed = true;
          suppressed = true;
          stopped = true;
          event.consume();
        }
      },
    });
    return {
      sample,
      stopped: () => stopped,
      result: () => disposition(suppressed, stopped),
    };
  }

  #current(sequence: KeySequence): boolean {
    return (
      !this.#disposed &&
      this.#routes.get(sequence.routeKey) === sequence &&
      (sequence.state === "provisional" || sequence.state === "routable")
    );
  }

  #terminal(sequence: KeySequence): boolean {
    return !this.#disposed && this.#sequences.has(sequence) && sequence.state === "terminal";
  }

  #orphanReason(sequence: KeySequence, registration: Registration): KeySequenceCancellationReason {
    if (this.#disposed) return "keyboard-disposed";
    if (!registration.active) return "registration-disposed";
    return sequence.retirementReason ?? "replaced";
  }

  #cancelMatching(
    predicate: (sequence: KeySequence) => boolean,
    reason: KeySequenceCancellationReason,
  ): unknown[] {
    const selected = Object.freeze(
      Array.from(this.#sequences).filter(
        (sequence) =>
          sequence.state !== "cancelled" && sequence.state !== "retired" && predicate(sequence),
      ),
    );
    return this.#retireSequences(selected, reason);
  }

  #retireSequences(
    sequences: readonly KeySequence[],
    reason: KeySequenceCancellationReason,
  ): unknown[] {
    const retirements: Retirement[] = [];
    for (const sequence of sequences) {
      if (sequence.state === "cancelled" || sequence.state === "retired") continue;
      sequence.state = "cancelled";
      sequence.retirementReason = reason;
      if (this.#routes.get(sequence.routeKey) === sequence) this.#routes.delete(sequence.routeKey);
      this.#sequences.delete(sequence);
      for (const record of sequence.routes) {
        if (record.state !== "live") continue;
        record.state = "retiring";
        retirements.push({ record, reason });
      }
    }
    return this.#finishRetirements(retirements);
  }

  #retireTerminal(sequence: KeySequence, reason: KeySequenceCancellationReason): unknown[] {
    if (sequence.state === "cancelled" || sequence.state === "retired") return [];
    sequence.state = "cancelled";
    sequence.retirementReason = reason;
    this.#sequences.delete(sequence);
    const retirements: Retirement[] = [];
    for (const record of sequence.routes) {
      if (record.state !== "live") continue;
      record.state = "retiring";
      retirements.push({ record, reason });
    }
    return this.#finishRetirements(retirements);
  }

  #retireOrphan(route: KeySequenceRoute, reason: KeySequenceCancellationReason): unknown[] {
    const orphan: RouteRecord = {
      registration: { name: "orphan", factory: () => route, active: false },
      route,
      state: "retiring",
    };
    return this.#finishRetirements([{ record: orphan, reason }]);
  }

  #finishRetirements(retirements: readonly Retirement[]): unknown[] {
    const failures: unknown[] = [];
    for (const { record, reason } of retirements) {
      if (record.state !== "retiring") continue;
      try {
        record.route.cancel(reason);
      } catch (error) {
        failures.push(error);
      } finally {
        record.state = "retired";
      }
    }
    return failures;
  }

  #complete(sequence: KeySequence): void {
    sequence.state = "retired";
    this.#sequences.delete(sequence);
    for (const record of sequence.routes) {
      if (record.state === "completed") record.state = "retired";
    }
  }
}
