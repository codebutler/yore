import type {
  KeyboardRegistrationLane,
  KeyboardRegistrationOptions,
  KeyboardRegistrationPort,
  KeyboardTier,
  KeyDispatchResult,
  KeyDispatchInitialPlan,
  KeyHandler,
  KeyInput,
  KeyInputContext,
  KeySequenceCancellationReason,
  KeySequenceIdentity,
  KeySequenceRoute,
  KeySequenceRouteFactory,
  KeySequenceRouteLease,
} from "./keyboard.ts";
import { keySequenceKey } from "./keyboard.ts";

interface RegistrationLane {
  readonly name: string;
  readonly registrations: Set<Registration>;
  active: boolean;
}

interface Registration {
  readonly name: string;
  readonly factory: KeySequenceRouteFactory;
  readonly lane: RegistrationLane;
  readonly exclusive: boolean;
  active: boolean;
  /** What it does with a key's text (`admitsText`). */
  readonly text: {
    readonly everyKey: boolean;
    readonly late: boolean;
    readonly kept: boolean;
    readonly focus: boolean;
  };
}

/** The key last pressed, when a handler took it. */
interface TakenKey {
  readonly key: string;
  readonly by: Registration["text"];
}

type RouteState = "provisional" | "live" | "completed" | "retiring" | "retired";

interface RouteRecord {
  readonly registration: Registration;
  route?: KeySequenceRoute;
  capture?: CancellationCapture;
  state: RouteState;
  retirementReason?: KeySequenceCancellationReason;
}

type SequenceState = "provisional" | "routable" | "terminal" | "cancelled" | "retired";

interface KeySequence {
  readonly routeKey: string;
  readonly source: "local" | "remote";
  readonly identity: KeySequenceIdentity;
  readonly context: KeyInputContext;
  readonly routes: RouteRecord[];
  state: SequenceState;
  retirementReason?: KeySequenceCancellationReason;
}

interface Retirement {
  readonly sequence: KeySequence;
  readonly record: RouteRecord;
  readonly route: KeySequenceRoute;
  readonly reason: KeySequenceCancellationReason;
}

interface CancellationCapture {
  readonly records: Map<RouteRecord, KeySequence>;
  finished: boolean;
}

const disposition = (suppressed: boolean, stopped: boolean): KeyDispatchResult =>
  Object.freeze({
    nativeDefault: suppressed ? "suppress" : "allow",
    propagation: stopped ? "stop" : "continue",
  });

/** Keys that type nothing themselves: one held down says nothing about the
 *  text that comes meanwhile. */
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"]);

const ignored = (): KeyDispatchResult => disposition(false, false);

const aggregate = (primary: unknown, cleanup: readonly unknown[], message: string): never => {
  if (cleanup.length === 0) throw primary;
  throw new AggregateError([primary, ...cleanup], message);
};

/** Independent keyboard stack; the host supplies semantic samples. */
export class UiKeyboard {
  #disposed = false;
  readonly #lanes = new Set<RegistrationLane>();
  readonly #laneRecords = new WeakMap<KeyboardRegistrationLane, RegistrationLane>();
  readonly #defaultLane: RegistrationLane;
  readonly #handlers: Record<KeyboardTier, Registration[]> = {
    global: [],
    semantic: [],
    transient: [],
    first: [],
  };
  readonly #routes = new Map<string, KeySequence>();
  readonly #sequences = new Set<KeySequence>();
  readonly #captures = new Set<CancellationCapture>();
  readonly #taken = new Map<"local" | "remote", TakenKey>();

  constructor() {
    this.#defaultLane = this.#makeLane("default").lane;
  }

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
      this.#defaultLane,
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
  ): (() => void) => this.#register(this.#defaultLane, name, factory, options);

  /** Create an exact registration lane. All lanes still share this keyboard's
   * one sequence map and delivery/cancellation authority. */
  createLane(name: string): KeyboardRegistrationLane {
    if (this.#disposed) throw new Error("UI keyboard is disposed");
    return this.#makeLane(name).receipt;
  }

  dispatch(
    event: KeyInput,
    initial?: KeyDispatchInitialPlan,
    source: "local" | "remote" = "local",
  ): KeyDispatchResult {
    const lanes = initial ? this.#initialLanes(event, initial) : [this.#defaultLane];
    if (this.#disposed) return ignored();
    const key = JSON.stringify([source, keySequenceKey(event)]);
    if (event.kind === "up") {
      if (this.#taken.get(source)?.key === key) this.#taken.delete(source);
      return this.#finish(key, event);
    }
    // A held key stays taken: its first press may have closed what took it.
    if (event.repeat) return this.#repeat(key, event, source);
    this.#taken.delete(source);
    return this.#begin(key, event, lanes, source);
  }

  /**
   * Whether text that arrives now goes to the focused widget. A host that
   * delivers a key and its text apart asks before the text: a key that was
   * taken types nothing, and while an open menu has every key, text from an
   * input method goes nowhere either.
   *
   * `sendsBoth`: the focused widget takes keys and text (a canvas with a
   * program of its own in it), so a key it took still types.
   */
  admitsText(sendsBoth = false, source: "local" | "remote" = "local"): boolean {
    if (this.holdsEveryKey()) return false;
    const taken = this.#taken.get(source);
    return !taken || taken.by.kept || (sendsBoth && taken.by.focus);
  }

  /** Whether something has every key (`keys: "all"`): an open menu, or what
   *  keeps the late keys of one that has closed. */
  holdsEveryKey(): boolean {
    return this.#everyKey().length > 0;
  }

  /** Whether an open menu has every key. */
  hasOpenMenu(): boolean {
    return this.#everyKey().some((registration) => !registration.text.late);
  }

  #everyKey(): Registration[] {
    // An exclusive mode shuts out what is open under it, and with it its hold on text.
    const { first, semantic, transient, global } = this.#handlers;
    const asked = first.some((registration) => registration.exclusive)
      ? [...first, ...semantic]
      : [...first, ...transient, ...semantic, ...global];
    return asked.filter((registration) => registration.text.everyKey);
  }

  #noteTaken(
    source: "local" | "remote",
    key: string,
    registration: Registration,
    result: KeyDispatchResult,
    name: string,
  ): void {
    if (MODIFIER_KEYS.has(name)) return;
    if (result.nativeDefault === "suppress" && !this.#taken.has(source))
      this.#taken.set(source, { key, by: registration.text });
  }

  /** Detach only sequences live at entry without invoking their callbacks. */
  captureCancellation(source?: "remote"): Readonly<{ finish(): void }> {
    const capture = this.#captureMatching(
      (sequence) => source === undefined || sequence.source === source,
      "host-cancelled",
    );
    if (source === undefined) this.#taken.clear();
    else this.#taken.delete(source);
    let finished = false;
    return Object.freeze({
      finish: () => {
        if (finished) return;
        finished = true;
        const failures = this.#finishCapture(capture);
        if (failures.length)
          throw new AggregateError(failures, "Keyboard sequence cancellation failed");
      },
    });
  }

  /** Cancel only sequences live at entry. Cancellation callbacks may establish replacements. */
  cancelSequences(): void {
    this.captureCancellation().finish();
  }

  get activeSequenceCount(): number {
    return this.#routes.size;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const lane of this.#lanes) lane.active = false;
    this.#lanes.clear();
    for (const handlers of Object.values(this.#handlers)) {
      for (const entry of handlers) {
        entry.active = false;
        entry.lane.registrations.delete(entry);
      }
      handlers.length = 0;
    }
    const sequences = this.#selectSequences(() => true);
    const retirements = this.#detachSequences(sequences, "keyboard-disposed");
    retirements.unshift(...this.#capturedRetirements(() => true));
    const failures = this.#finishRetirements(retirements);
    this.#routes.clear();
    this.#sequences.clear();
    if (failures.length) throw new AggregateError(failures, "UI keyboard disposal failed");
  }

  #register(
    lane: RegistrationLane,
    name: string,
    factory: KeySequenceRouteFactory,
    options: KeyboardRegistrationOptions,
  ): () => void {
    if (this.#disposed) throw new Error("UI keyboard is disposed");
    if (!lane.active) throw new Error("Keyboard registration lane is retired");
    if (options.exclusive && options.tier !== "first")
      throw new Error('Only a "first" keyboard handler can be exclusive');
    const handlers = this.#handlers[options.tier ?? "transient"];
    const entry: Registration = {
      name,
      factory,
      lane,
      exclusive: options.exclusive ?? false,
      active: true,
      text: {
        everyKey: options.keys === "all",
        late: options.late ?? false,
        kept: options.keepsText ?? false,
        focus: options.tier === "semantic",
      },
    };
    lane.registrations.add(entry);
    handlers.push(entry);
    return () => {
      if (!entry.active) return;
      entry.active = false;
      lane.registrations.delete(entry);
      const index = handlers.indexOf(entry);
      if (index >= 0) handlers.splice(index, 1);
      const failures = this.#retireRecords(
        (record) => record.registration === entry,
        "registration-disposed",
      );
      if (failures.length)
        throw new AggregateError(failures, "Keyboard registration cancellation failed");
    };
  }

  #begin(
    key: string,
    event: KeyInput,
    lanes: readonly RegistrationLane[],
    source: "local" | "remote",
  ): KeyDispatchResult {
    const previous = this.#routes.get(key);
    const sequence: KeySequence = {
      routeKey: key,
      source,
      identity: Object.freeze({
        code: event.code,
        key: event.key,
        keyCode: event.keyCode,
        location: event.location,
      }),
      context: Object.freeze({
        inText: event.inText,
        inLocalControl: event.inLocalControl,
        inMultilineText: event.inMultilineText,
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

    const inTier = (tier: KeyboardTier) =>
      lanes.flatMap((lane) =>
        [...this.#handlers[tier]].reverse().filter((registration) => registration.lane === lane),
      );
    const first = inTier("first");
    const below = first.some((registration) => registration.exclusive)
      ? (["semantic"] as const)
      : (["transient", "semantic", "global"] as const);
    // `first` comes before every lane: a local lane (an engine's own keys) is
    // asked before the desktop's otherwise.
    const snapshot = Object.freeze([
      ...first,
      ...lanes.flatMap((lane) =>
        below.flatMap((tier) =>
          [...this.#handlers[tier]].reverse().filter((registration) => registration.lane === lane),
        ),
      ),
    ]);
    const state = this.#sample(event, sequence.context);
    try {
      for (const registration of snapshot) {
        if (!this.#current(sequence)) break;
        if (!registration.active) continue;
        const record: RouteRecord = {
          registration,
          state: "provisional",
        };
        const recordState = () => record.state;
        const registrationActive = () => registration.active;
        sequence.routes.push(record);
        const lease = this.#lease(sequence, record);
        let route: KeySequenceRoute;
        try {
          route = registration.factory(sequence.identity, lease);
        } catch (error) {
          if (recordState() === "provisional" || (recordState() === "retiring" && !record.route)) {
            record.state = "retired";
            this.#releaseCapturedRecord(record);
          }
          throw error;
        }
        record.route = route;
        if (
          recordState() === "provisional" &&
          (!this.#current(sequence) || !registrationActive())
        ) {
          record.state = "retiring";
          record.retirementReason = this.#orphanReason(sequence, registration);
        }
        if (recordState() === "retiring") {
          if (record.capture && !record.capture.finished && registrationActive() && !this.#disposed)
            continue;
          const failures = this.#finishRetirements([
            {
              record,
              route,
              sequence,
              reason: record.retirementReason ?? this.#orphanReason(sequence, registration),
            },
          ]);
          if (failures.length) throw failures[0];
          break;
        }

        record.state = "live";
        this.#deliverRecord(record, state.sample, false);
        this.#noteTaken(source, key, registration, state.result(), event.key);
        // Initial invalidation closes this captured chain. It must not discover a lower shortcut.
        if (recordState() !== "live" || !this.#current(sequence) || state.stopped()) break;
      }
      if (this.#current(sequence) && sequence.state === "provisional") sequence.state = "routable";
      this.#pruneSequence(sequence);
      return state.result();
    } catch (error) {
      return aggregate(
        error,
        this.#retireSequences([sequence], "delivery-failed"),
        "Keyboard delivery failed",
      );
    }
  }

  #repeat(key: string, event: KeyInput, source: "local" | "remote"): KeyDispatchResult {
    const sequence = this.#routes.get(key);
    // What took the key may have closed with it (a menu). The focused widget
    // behind it gets nothing of a key that is still held down.
    const taken = this.#taken.get(source);
    const by = taken?.key === key && !taken.by.focus && !taken.by.kept ? taken.by : null;
    if (!sequence || !this.#current(sequence)) {
      if (!by) return ignored();
      event.consume();
      return disposition(true, true);
    }
    const state = this.#sample(event, sequence.context);
    const snapshot = Object.freeze([...sequence.routes]);
    try {
      for (const record of snapshot) {
        if (!this.#current(sequence)) break;
        if (record.state !== "live") continue;
        this.#deliverRecord(record, state.sample, false);
        this.#noteTaken(source, key, record.registration, state.result(), event.key);
        if (!this.#current(sequence) || state.stopped()) break;
      }
      if (by && !snapshot.some((each) => each.registration.text === by && each.state === "live"))
        state.sample.consume();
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

    const state = this.#sample(event, sequence.context);
    const snapshot = Object.freeze([...sequence.routes]);
    try {
      for (let index = 0; index < snapshot.length; index += 1) {
        const record = snapshot[index];
        if (!record) continue;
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

  #deliverRecord(record: RouteRecord, event: KeyInput, terminal: boolean): boolean | undefined {
    const route = record.route;
    if (!route) throw new Error("Cannot deliver an unattached keyboard route");
    const handled = route.deliver(event);
    if (terminal && record.state === "live") record.state = "completed";
    if (handled === true) event.consume();
    return handled;
  }

  #sample(
    event: KeyInput,
    context: KeyInputContext,
  ): {
    readonly sample: KeyInput;
    stopped(): boolean;
    result(): KeyDispatchResult;
  } {
    let consumed = false;
    let suppressed = false;
    let stopped = false;
    const sample: KeyInput = Object.freeze({
      ...event,
      ...context,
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

  #lease(sequence: KeySequence, record: RouteRecord): KeySequenceRouteLease {
    return Object.freeze({
      current: () => this.#routeCurrent(sequence, record),
      retire: () => {
        if (!this.#routeCurrent(sequence, record)) return;
        record.state = "retiring";
        record.retirementReason = "route-invalidated";
        if (!record.route) return;
        const failures = this.#finishRetirements([
          { sequence, record, route: record.route, reason: "route-invalidated" },
        ]);
        if (failures.length) throw failures[0];
      },
    });
  }

  #routeCurrent(sequence: KeySequence, record: RouteRecord): boolean {
    return (
      !this.#disposed &&
      this.#sequences.has(sequence) &&
      sequence.routes.includes(record) &&
      (sequence.state === "provisional" ||
        sequence.state === "routable" ||
        sequence.state === "terminal") &&
      (record.state === "provisional" || record.state === "live")
    );
  }

  #orphanReason(sequence: KeySequence, registration: Registration): KeySequenceCancellationReason {
    if (this.#disposed) return "keyboard-disposed";
    if (!registration.active) return "registration-disposed";
    return sequence.retirementReason ?? "replaced";
  }

  #selectSequences(predicate: (sequence: KeySequence) => boolean): readonly KeySequence[] {
    return Object.freeze(
      Array.from(this.#sequences).filter(
        (sequence) =>
          sequence.state !== "cancelled" && sequence.state !== "retired" && predicate(sequence),
      ),
    );
  }

  #captureMatching(
    predicate: (sequence: KeySequence) => boolean,
    reason: KeySequenceCancellationReason,
  ): CancellationCapture {
    const capture: CancellationCapture = { records: new Map(), finished: false };
    this.#captures.add(capture);
    this.#detachSequences(this.#selectSequences(predicate), reason, capture);
    if (capture.records.size === 0) this.#captures.delete(capture);
    return capture;
  }

  #finishCapture(capture: CancellationCapture): unknown[] {
    if (capture.finished) return [];
    capture.finished = true;
    return this.#finishRetirements(
      this.#capturedRetirements((record) => record.capture === capture),
    );
  }

  #capturedRetirements(predicate: (record: RouteRecord) => boolean): Retirement[] {
    const retirements: Retirement[] = [];
    for (const capture of this.#captures)
      for (const [record, sequence] of capture.records) {
        if (record.state !== "retiring" || !record.route || !predicate(record)) continue;
        retirements.push({
          sequence,
          record,
          route: record.route,
          reason: record.retirementReason ?? "host-cancelled",
        });
      }
    return retirements;
  }

  #retireRecords(
    predicate: (record: RouteRecord) => boolean,
    reason: KeySequenceCancellationReason,
  ): unknown[] {
    const affected = new Set<KeySequence>();
    const retirements = this.#capturedRetirements(predicate);
    for (const sequence of Array.from(this.#sequences)) {
      for (const record of sequence.routes) {
        if ((record.state !== "provisional" && record.state !== "live") || !predicate(record))
          continue;
        record.state = "retiring";
        record.retirementReason = reason;
        affected.add(sequence);
        if (record.route) retirements.push({ sequence, record, route: record.route, reason });
      }
    }
    const failures = this.#finishRetirements(retirements);
    for (const sequence of affected) this.#pruneSequence(sequence);
    return failures;
  }

  #retireSequences(
    sequences: readonly KeySequence[],
    reason: KeySequenceCancellationReason,
  ): unknown[] {
    return this.#finishRetirements(this.#detachSequences(sequences, reason));
  }

  #detachSequences(
    sequences: readonly KeySequence[],
    reason: KeySequenceCancellationReason,
    capture?: CancellationCapture,
  ): Retirement[] {
    const retirements: Retirement[] = [];
    for (const sequence of sequences) {
      if (sequence.state === "cancelled" || sequence.state === "retired") continue;
      sequence.state = "cancelled";
      sequence.retirementReason = reason;
      if (this.#routes.get(sequence.routeKey) === sequence) this.#routes.delete(sequence.routeKey);
      this.#sequences.delete(sequence);
      for (const record of sequence.routes) {
        if (record.state !== "provisional" && record.state !== "live") continue;
        record.state = "retiring";
        record.retirementReason = reason;
        if (capture) {
          record.capture = capture;
          capture.records.set(record, sequence);
        }
        if (record.route) retirements.push({ sequence, record, route: record.route, reason });
      }
    }
    return retirements;
  }

  #retireTerminal(sequence: KeySequence, reason: KeySequenceCancellationReason): unknown[] {
    if (sequence.state === "cancelled" || sequence.state === "retired") return [];
    sequence.state = "cancelled";
    sequence.retirementReason = reason;
    this.#sequences.delete(sequence);
    const retirements: Retirement[] = [];
    for (const record of sequence.routes) {
      if (record.state !== "provisional" && record.state !== "live") continue;
      record.state = "retiring";
      record.retirementReason = reason;
      if (record.route) retirements.push({ sequence, record, route: record.route, reason });
    }
    return this.#finishRetirements(retirements);
  }

  #finishRetirements(retirements: readonly Retirement[]): unknown[] {
    const failures: unknown[] = [];
    const affected = new Set<KeySequence>();
    for (const { sequence, record, route, reason } of retirements) {
      if (record.state !== "retiring") continue;
      affected.add(sequence);
      // Publish terminal ownership before observable cleanup. Reentrant
      // registration/lane disposal or another capture cannot cancel this
      // exact route twice while its callback is running.
      record.state = "retired";
      try {
        route.cancel(reason);
      } catch (error) {
        failures.push(error);
      } finally {
        const capture = record.capture;
        if (capture) {
          capture.records.delete(record);
          record.capture = undefined;
          if (capture.records.size === 0) this.#captures.delete(capture);
        }
      }
    }
    for (const sequence of affected) this.#pruneSequence(sequence);
    return failures;
  }

  #pruneSequence(sequence: KeySequence): void {
    if (sequence.state === "cancelled" || sequence.state === "retired") return;
    if (
      sequence.routes.some(
        (record) =>
          record.state === "provisional" || record.state === "live" || record.state === "retiring",
      )
    )
      return;
    if (this.#routes.get(sequence.routeKey) === sequence) this.#routes.delete(sequence.routeKey);
    this.#sequences.delete(sequence);
    sequence.state = "retired";
    for (const record of sequence.routes)
      if (record.state === "completed") record.state = "retired";
  }

  #releaseCapturedRecord(record: RouteRecord): void {
    const capture = record.capture;
    if (!capture) return;
    capture.records.delete(record);
    record.capture = undefined;
    if (capture.records.size === 0) this.#captures.delete(capture);
  }

  #makeLane(name: string): { lane: RegistrationLane; receipt: KeyboardRegistrationLane } {
    const lane: RegistrationLane = {
      name,
      registrations: new Set(),
      active: true,
    };
    const push: KeyboardRegistrationPort["push"] = (handlerName, handler, options = {}) =>
      this.#register(lane, handlerName, () => ({ deliver: handler, cancel() {} }), options);
    const pushRoute: KeyboardRegistrationPort["pushRoute"] = (handlerName, factory, options = {}) =>
      this.#register(lane, handlerName, factory, options);
    const registrations: KeyboardRegistrationPort = Object.freeze({ push, pushRoute });
    const receipt: KeyboardRegistrationLane = Object.freeze({
      registrations,
      current: () => !this.#disposed && lane.active && this.#lanes.has(lane),
      retire: () => {
        this.#retireLane(lane);
      },
    });
    this.#lanes.add(lane);
    this.#laneRecords.set(receipt, lane);
    return { lane, receipt };
  }

  #retireLane(lane: RegistrationLane): void {
    if (!lane.active) return;
    lane.active = false;
    this.#lanes.delete(lane);
    for (const registration of lane.registrations) {
      registration.active = false;
      for (const handlers of Object.values(this.#handlers)) {
        const index = handlers.indexOf(registration);
        if (index >= 0) handlers.splice(index, 1);
      }
    }
    lane.registrations.clear();
    const failures = this.#retireRecords(
      (record) => record.registration.lane === lane,
      "registration-disposed",
    );
    if (failures.length)
      throw new AggregateError(failures, `Keyboard lane ${lane.name} retirement failed`);
  }

  #initialLanes(event: KeyInput, plan: KeyDispatchInitialPlan): readonly RegistrationLane[] {
    if (event.kind !== "down" || event.repeat)
      throw new Error("Keyboard initial lanes are only valid for a non-repeat key down");
    if (plan.lanes.length === 0) throw new Error("Keyboard initial lane plan cannot be empty");
    const seen = new Set<RegistrationLane>();
    const lanes: RegistrationLane[] = [];
    for (const receipt of plan.lanes) {
      const lane = this.#laneRecords.get(receipt);
      if (!lane) throw new Error("Keyboard registration lane belongs to another keyboard");
      if (!lane.active || !this.#lanes.has(lane))
        throw new Error("Keyboard registration lane is retired");
      if (seen.has(lane)) throw new Error("Keyboard initial lane plan contains a duplicate lane");
      seen.add(lane);
      lanes.push(lane);
    }
    return Object.freeze(lanes);
  }

  #complete(sequence: KeySequence): void {
    sequence.state = "retired";
    this.#sequences.delete(sequence);
    for (const record of sequence.routes) {
      if (record.state === "completed") record.state = "retired";
      if (record.state === "provisional") {
        record.state = "retiring";
        record.retirementReason = sequence.retirementReason ?? "terminal-blocked";
      }
    }
  }
}
