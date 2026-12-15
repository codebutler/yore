import type { KeyInput } from "../../platform/keyboard.ts";
import { keyHoldDbg } from "../../platform/tab-routing-debug.ts";
import { holdForCommandKey, type ControlKeyDefault } from "./key-hold-policy.ts";

export type KeyVerdict = "prevent" | "default";
export type KeyOrigin = "widget" | "window";

export interface KeyDeferral {
  /** The first answer wins. A later answer is ignored and traced. */
  answer(verdict: KeyVerdict): void;
  readonly settled: boolean;
}

export interface KeyHoldOptions {
  readonly scope: object;
  readonly sample: KeyInput;
  readonly control: ControlKeyDefault | null | (() => ControlKeyDefault | null);
  readonly replay: () => unknown;
  readonly alive?: () => boolean;
  readonly phase?: "public" | "shortcut" | "explicit";
  readonly commandChord?: boolean;
}

interface PendingHold {
  context: KeyHoldContext;
  replay: () => unknown;
  alive: () => boolean;
  readonly start: number;
  timer?: ReturnType<typeof setTimeout>;
  resolved: boolean;
}

export interface KeyHoldTarget {
  readonly sample: KeyInput;
  readonly phase: "public" | "shortcut" | "explicit";
  defer(origin: KeyOrigin, paused?: () => boolean): KeyDeferral;
}

const queues = new WeakMap<object, PendingHold[]>();
const replaying = new WeakMap<object, PendingHold>();
const draining = new WeakSet();
const warnedScopes = new WeakSet();
const contexts: KeyHoldTarget[] = [];
let dispatchOrigin: KeyOrigin = "widget";
let ceilingMs = 1000;

/** Test-only timer control. */
export function setKeyHoldCeilingForTest(ms: number): () => void {
  const old = ceilingMs;
  ceilingMs = ms;
  return () => (ceilingMs = old);
}

/** The node whose key listeners are executing determines the default origin. */
export function withKeyDispatchOrigin<T>(origin: KeyOrigin, run: () => T): T {
  const previous = dispatchOrigin;
  dispatchOrigin = origin;
  try {
    return run();
  } finally {
    dispatchOrigin = previous;
  }
}

/** The current key route, including nested dispatches. */
export function withKeyHold<T>(context: KeyHoldTarget, run: () => T): T {
  contexts.push(context);
  try {
    return run();
  } finally {
    contexts.pop();
  }
}

export function currentKeyHold(): KeyHoldContext | null {
  const top = contexts.at(-1);
  return top instanceof KeyHoldContext ? top : null;
}

/** Valid only during a synchronous key-down dispatch. */
export function deferKeyDefault(
  opts: {
    origin?: KeyOrigin;
    paused?: () => boolean;
  } = {},
): KeyDeferral | null {
  const context = contexts.at(-1);
  if (!context || context.sample.kind !== "down" || context.sample.composing) return null;
  return context.defer(
    opts.origin ?? (context.phase === "shortcut" ? "window" : dispatchOrigin),
    opts.paused,
  );
}

function drain(scope: object): void {
  const queue = queues.get(scope);
  if (!queue || draining.has(scope)) return;
  draining.add(scope);
  try {
    while (queue[0]?.resolved) {
      const head = queue[0];
      if (head.timer) clearTimeout(head.timer);
      if (head.context.prevented) {
        keyHoldDbg("drop", { key: head.context.sample.key, why: "prevented" });
        queue.shift();
      } else if (!head.alive()) {
        keyHoldDbg("drop", { key: head.context.sample.key, why: "gone" });
        queue.shift();
      } else {
        const context = head.context;
        replaying.set(scope, head);
        try {
          const executed = head.replay();
          keyHoldDbg("replay", {
            key: context.sample.key,
            phase: context.phase,
            executor: typeof executed === "string" ? executed : "none",
            ms: performance.now() - head.start,
          });
        } finally {
          replaying.delete(scope);
        }
        // A shortcut hold replaces this head, retaining its FIFO position.
        if (head.context === context) queue.shift();
      }
    }
    if (!queue.length) queues.delete(scope);
  } finally {
    draining.delete(scope);
  }
}

export class KeyHoldContext {
  readonly sample: KeyInput;
  readonly phase: "public" | "shortcut" | "explicit";
  readonly #options: KeyHoldOptions;
  readonly #answers: Array<{
    origin: KeyOrigin;
    verdict: KeyVerdict | null;
    paused?: () => boolean;
  }> = [];
  #held: PendingHold | null = null;
  #closed = false;
  #commandChord = false;
  readonly #start = performance.now();

  constructor(options: KeyHoldOptions) {
    this.#options = options;
    this.sample = options.sample;
    this.phase = options.phase ?? "explicit";
    this.#commandChord = options.commandChord ?? false;
  }

  get hasDeferrals(): boolean {
    return this.#answers.length > 0;
  }

  get prevented(): boolean {
    return this.#answers.some((a) => a.verdict === "prevent");
  }

  get commandsDeferred(): boolean {
    return this.#commandChord;
  }

  deferCommands(): void {
    this.#commandChord = true;
  }

  defer(origin: KeyOrigin, paused?: () => boolean): KeyDeferral {
    const answer = { origin, verdict: null as KeyVerdict | null, paused };
    this.#answers.push(answer);
    return {
      get settled() {
        return answer.verdict !== null;
      },
      answer: (verdict) => {
        if (answer.verdict !== null || (this.#closed && !this.#held)) {
          keyHoldDbg("late", { key: this.sample.key, verdict });
          return;
        }
        answer.verdict = verdict;
        keyHoldDbg("answer", {
          key: this.sample.key,
          verdict,
          source: origin,
          ms: performance.now() - (this.#held?.start ?? this.#start),
        });
        if (this.#held) {
          this.#held.resolved = this.prevented || this.#answers.every((a) => a.verdict !== null);
          drain(this.#options.scope);
        }
      },
    };
  }

  /** Close dispatch. An answered synchronous prevent is returned to the router. */
  commit(alreadySuppressed = false): { held: boolean; prevented: boolean } {
    this.#closed = true;
    if (!this.#answers.length) return { held: false, prevented: false };
    if (alreadySuppressed) return { held: false, prevented: false };
    if (this.prevented) return { held: false, prevented: true };
    if (this.#answers.every((a) => a.verdict !== null)) return { held: false, prevented: false };
    const widget = this.#answers.some((a) => a.origin === "widget");
    const window = this.#answers.some((a) => a.origin === "window");
    const hold = holdForCommandKey(
      this.sample,
      typeof this.#options.control === "function" ? this.#options.control() : this.#options.control,
      widget,
      window,
      this.#commandChord,
    );
    if (!hold) {
      keyHoldDbg("unheld", { key: this.sample.key, phase: this.phase });
      return { held: false, prevented: false };
    }
    const prior = replaying.get(this.#options.scope);
    const slot: PendingHold = prior ?? {
      context: this,
      replay: this.#options.replay,
      alive: this.#options.alive ?? (() => true),
      start: this.#start,
      resolved: false,
    };
    if (prior) {
      slot.context = this;
      slot.replay = this.#options.replay;
      slot.alive = this.#options.alive ?? (() => true);
      slot.resolved = false;
    }
    this.#held = slot;
    if (!prior) {
      const queue = queues.get(this.#options.scope) ?? [];
      queue.push(slot);
      queues.set(this.#options.scope, queue);
    }
    const timeout = () => {
      if (slot.resolved) return;
      if (this.#answers.some((a) => a.paused?.())) {
        slot.timer = setTimeout(timeout, ceilingMs);
        return;
      }
      keyHoldDbg("answer", {
        key: this.sample.key,
        verdict: "default",
        source: "ceiling",
        ms: performance.now() - slot.start,
      });
      if (!warnedScopes.has(this.#options.scope)) {
        warnedScopes.add(this.#options.scope);
        console.warn(
          `[focus-key-hold] Key ${this.sample.key} waited over ${String(ceilingMs)} ms; replaying its default.`,
        );
      }
      for (const answer of this.#answers) if (answer.verdict === null) answer.verdict = "default";
      slot.resolved = true;
      drain(this.#options.scope);
    };
    slot.timer = setTimeout(timeout, Math.max(0, ceilingMs - (performance.now() - slot.start)));
    keyHoldDbg("hold", {
      key: this.sample.key,
      phase: this.phase,
      widget,
      window,
      commandChord: this.#commandChord,
    });
    return { held: true, prevented: false };
  }
}

/** External key routes, such as a desktop visual, use the same queue. */
export function beginKeyHold(
  options: Omit<KeyHoldOptions, "control" | "phase"> & {
    readonly control?: ControlKeyDefault | null;
  },
): KeyHoldContext {
  return new KeyHoldContext({ ...options, control: options.control ?? null, phase: "explicit" });
}

/**
 * Runs `run` under a key-hold observer that tracks sync prevention and async
 * `deferKeyDefault()` verdicts without queuing or replaying locally. Calls
 * `onVerdict` once the dispatch settles (synchronously when no async deferral
 * remains pending, or asynchronously as soon as a deferral prevents or all
 * deferrals answer). Used by `RemoteRoot` to forward worker verdicts back to
 * main's `ShadowTree` hold.
 */
export function runObservedKeyHold<T>(
  sample: KeyInput,
  run: () => T,
  isSyncPrevented: (result: T) => boolean,
  onVerdict: (verdict: KeyVerdict) => void,
): T {
  const answers: Array<{ verdict: KeyVerdict | null }> = [];
  let finishedSync = false;
  let reported = false;
  const finish = (verdict: KeyVerdict): void => {
    if (reported) return;
    reported = true;
    onVerdict(verdict);
  };
  const target: KeyHoldTarget = {
    sample,
    phase: "public",
    defer: () => {
      const entry: { verdict: KeyVerdict | null } = { verdict: null };
      answers.push(entry);
      return {
        get settled() {
          return entry.verdict !== null;
        },
        answer: (verdict) => {
          if (entry.verdict !== null) return;
          entry.verdict = verdict;
          if (!finishedSync) return;
          if (verdict === "prevent") finish("prevent");
          else if (answers.every((item) => item.verdict !== null)) finish("default");
        },
      };
    },
  };
  let result!: T;
  try {
    result = withKeyHold(target, run);
  } catch (error) {
    finishedSync = true;
    finish("default");
    throw error;
  }
  finishedSync = true;
  if (isSyncPrevented(result) || answers.some((item) => item.verdict === "prevent")) {
    finish("prevent");
  } else if (answers.every((item) => item.verdict !== null)) {
    finish("default");
  }
  return result;
}
