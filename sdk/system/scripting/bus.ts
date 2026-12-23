/**
 * Listens for desktop events (a window opened, a file added) and sends events of your own to other scripts.
 *
 * A script may listen to the public topics — `window.opened`,
 * `window.closed`, `window.minimized`, `app.changed`, `vfs.itemAdded`,
 * `vfs.itemChanged`, `vfs.itemRemoved`, the events apps declare — and to any
 * topic that does not start with `yore.`, which is where scripts talk to
 * each other. It may emit only topics no app or the desktop owns.
 *
 * A handler never runs in the middle of other code: it runs once the
 * script is free, so an `emit` is answered after the current code
 * finishes. Every subscription ends when the script does.
 *
 * @example
 * ```wren
 * import "system/scripting/bus" for Bus
 * Bus.on("script.hi") {|p| System.print("got " + p) }
 * Bus.emit("script.hi", "yo")
 * System.print("after") //> after
 * //> got yo
 * ```
 *
 * @wren-service
 */

import { emit as busEmit, on as busOn } from "../bus.ts";
import { YoreError } from "../../std/errors.ts";
import type { JsonValue } from "../../std/json-value.ts";
import { safeJsonable } from "./internal/safe-jsonable.ts";
import {
  PUBLIC_TOPICS,
  isEmittableByScript,
  isPublicTopic,
  isUntold,
} from "./internal/system-events.ts";
import { listEventTopics, validateArgs } from "./dictionary.ts";
import { APPS } from "../apps.ts";
import { programSpec, type Program } from "../program/internal/program.ts";

/** How long a subscription lasts. */
export interface SubscribeOptions {
  /** Ends the subscription when aborted (the calling program ended). */
  readonly signal?: AbortSignal;
}

/** Makes a Subscription: assigned by its static block (the constructor is private). */
let subscription: (cancel: () => void, signal?: AbortSignal) => Subscription;

/** A subscription `Bus.on` or `Bus.onAny` made: cancel it to stop listening. */
export class Subscription {
  #cancel: (() => void) | null;

  static {
    subscription = (cancel, signal) => new Subscription(cancel, signal);
  }

  private constructor(cancel: () => void, signal?: AbortSignal) {
    this.#cancel = cancel;
    if (signal?.aborted) this.cancel();
    else
      signal?.addEventListener(
        "abort",
        () => {
          this.cancel();
        },
        { once: true },
      );
  }

  /** Whether it still delivers events. */
  get active(): boolean {
    return this.#cancel !== null;
  }

  /** Stops it for good. */
  cancel(): void {
    const cancel = this.#cancel;
    this.#cancel = null;
    cancel?.();
  }
}

/** A payload as scripts see it: plain JSON (windows, nodes, functions dropped). */
const payloadOf = (payload: unknown): JsonValue => (safeJsonable(payload) ?? null) as JsonValue;

/**
 * Calls handler with each event's payload on topic, until cancelled.
 *
 * Aborts with `UNKNOWN_TOPIC` for an internal `yore.*` topic no app
 * declares, and with `NOT_AVAILABLE` for the `vfs.*` topics where Yore runs
 * on a computer's own files (`Files.watch` follows a folder there).
 *
 * @example
 * ```wren
 * import "system/scripting/bus" for Bus
 * var s = Bus.on("vfs.itemAdded") {|e| System.print("added " + e["path"]) }
 * s.cancel()
 * System.print(s.active) //> false
 * ```
 *
 * @wren-callback handler cancel
 */
export function on(
  topic: string,
  handler: (payload: JsonValue) => void,
  options: SubscribeOptions = {},
): Subscription {
  if (!isPublicTopic(topic)) throw new YoreError(`no public topic "${topic}"`, "UNKNOWN_TOPIC");
  if (isUntold(topic))
    throw new YoreError(
      `nothing tells of "${topic}" on this computer: watch the folder with Files.watch`,
      "NOT_AVAILABLE",
    );
  return subscription(
    busOn(topic, (payload: unknown) => {
      handler(payloadOf(payload));
    }),
    options.signal,
  );
}

/**
 * Calls handler with the topic and payload of every event on the public topics, until cancelled.
 *
 * @example
 * ```wren
 * import "system/scripting/bus" for Bus
 * var s = Bus.onAny {|topic, payload| System.print(topic) }
 * s.cancel()
 * ```
 *
 * @wren-callback handler cancel
 */
export function onAny(
  handler: (topic: string, payload: JsonValue) => void,
  options: SubscribeOptions = {},
): Subscription {
  const offs = Object.keys(PUBLIC_TOPICS).map((topic) =>
    busOn(topic, (payload: unknown) => {
      handler(topic, payloadOf(payload));
    }),
  );
  return subscription(() => {
    for (const off of offs) off();
  }, options.signal);
}

/** Who is sending. */
export interface EmitOptions {
  /** The calling program (supplied for a script): an app's program may send
   *  the topics its app declares. */
  readonly program?: Program;
}

/**
 * Sends payload to every listener on topic (other scripts included).
 *
 * Aborts with `TOPIC_OWNED` for a topic the desktop or another app owns:
 * those events are theirs to send. A made app sends the events it declares
 * (Project Properties ▸ Scripting), and their payload must hold what the
 * declaration says (else `BAD_ARGS`).
 *
 * @example
 * ```wren
 * import "system/scripting/bus" for Bus
 * Bus.emit("script.done", {"count": 3})
 * ```
 */
export function emit(topic: string, payload?: JsonValue, options: EmitOptions = {}): void {
  const app = options.program ? programSpec(options.program).app : "";
  const own = app ? listEventTopics(APPS).get(topic) : undefined;
  if (own && own.appId === app) {
    validateArgs({ args: own.decl.payload }, payload ?? null, `${app} event ${own.eventName}`);
  } else if (!isEmittableByScript(topic))
    throw new YoreError(
      `scripts cannot emit "${topic}": it is owned by the system or an app`,
      "TOPIC_OWNED",
    );
  busEmit(topic, payloadOf(payload ?? null));
}

/**
 * The desktop's public topics, the ones onAny listens to.
 *
 * @example
 * ```wren
 * import "system/scripting/bus" for Bus
 * System.print(Bus.publicTopics().contains("window.opened")) //> true
 * ```
 */
export function publicTopics(): string[] {
  return Object.keys(PUBLIC_TOPICS);
}
