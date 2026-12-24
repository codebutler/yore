import { defined as checkedInvariant } from "../invariants.ts";
import { debugFlag } from "../../platform/perf-debug.ts";
import { itemAt } from "../../std/array.ts";
import { propertyAt } from "../../std/record.ts";
// Descriptor + implementation → the host method tables `createVM` takes. One
// generic handler per member, keyed by the descriptor, never by class or app:
// it validates the wire arg with the scripting dictionary's `validateArgs`,
// unmarshals handles and callbacks, calls the implementation, and marshals the
// result back. Errors the implementation throws propagate unchanged — their
// message is what the calling fiber aborts with.
//
// Everything that must not outlive a VM (the handle table, event
// subscriptions, callbacks into the VM) is per `bindHost` call; one call per
// VM, disposed with it.

import { mapHostResult } from "../host-result.ts";
import { YoreError } from "../../std/errors.ts";
import { promiseFrom } from "../../std/promise.ts";
import { wrenString } from "../../std/wren-literal.ts";
import { typeMatches, validateArgs } from "../../system/scripting/dictionary.ts";
import { forProgram, strangersAtWork } from "../../system/program/internal/calling.ts";
import {
  cameWithYore,
  makeProgram,
  programSpec,
  type Program,
} from "../../system/program/internal/program.ts";
import { desktopEnvironment } from "../../system/environment.ts";
import {
  ctorList,
  instanceClass,
  isA,
  lineage,
  type AnyDesc,
  type Caller,
  type ClassDesc,
  type EventCoalesce,
  type EventDesc,
  type Instance,
  type ServiceBinding,
} from "./define.ts";
import {
  ANSWER,
  BLOCK,
  DROPPED,
  ENDED,
  FAILED,
  OWN,
  RELEASE,
  eventMethodName,
  reachable,
  RESUME,
} from "./emit-wren.ts";
import { deferKeyDefault, type KeyDeferral } from "../../gui/internal/key-hold.ts";
import { currentLoads, withLoadContext } from "../../gui/internal/load-context.ts";
import { withWebAccess } from "../../gui/internal/web-access.ts";
import { programWebAccess } from "./program-web.ts";
import { keyHoldDbg } from "../../platform/tab-routing-debug.ts";
import { decodeStringLists } from "./string-lists.ts";
import { flagLog } from "../../platform/perf-debug.ts";
import type { JsonValue } from "../../std/json-value.ts";
import { localSlot, type Params, type WrenType } from "./types.ts";

const noop = (): void => {};

function requiredBinding<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error(`wren bindings: missing ${name}.`);
  return value;
}

/** A JSON host member. `oneWay`: applied as a post (`Host.post`), which no
 *  fiber waits on, so it is never parked (see `register`). */
export type JsonMethod = ((json: string, oneWay?: boolean) => string | Promise<string>) & {
  /** The same member, for a post whose arguments are positional slots. */
  readonly slots?: SlotMethod;
};
export type BinMethod = (bytes: Uint8Array) => Uint8Array | string | Promise<Uint8Array | string>;
/** One typed slot of a positional post (wren_host.c's `host_call_local`). */
export type WireSlot = number | string | boolean | Uint8Array | null | undefined;
/** A post whose arguments cross as positional typed slots
 *  (`LocalHost_.local("__wren.postArgs", wire, …)`): the receiver's id when
 *  the member has one, then each parameter in declared order, each slot as
 *  `localSlot` classifies its type (emit-wren's `postArgs`). */
export type SlotMethod = (slots: readonly WireSlot[]) => string | Promise<string>;

/** A handle on the wire: `{"__ref": [className, id]}`. */
export interface WireRef {
  readonly __ref: readonly [string, string];
}

export interface BindContext {
  /** Queue glue on the VM as library code: how the host calls a Wren block
   *  back (`Callbacks_.fireQueue_`). Tail-queued behind the running interpret. */
  readonly interpretLibrary?: (source: string) => Promise<number> | number;
  /** A callback's glue failed to queue (the VM died). */
  readonly onWarn?: (error: unknown) => void;
  /** The caller of a block just handed to the host, when the embedder knows
   *  its owner better than the running block's caller. An event block names
   *  what it subscribed to (`subscribed`: the instance and the event), so
   *  the embedder can tell whose it is from the object itself. An owned
   *  synchronous callback names that object in `owner`, with no event. */
  readonly blockCaller?: (
    id: number,
    subscribed?: SubscribedBlock,
    owner?: object,
  ) => Partial<Caller> | undefined;
  /** A subscribed event's arguments could not be encoded for this block. */
  readonly onEventError?: (id: number, error: unknown) => void;
  /** A block's interpret settled. `id` is the callback fired or released;
   *  `failed` names the block that failed. `idle` means no block interpret
   *  or merged call remains pending. An early failure is reported as soon
   *  as it occurs inside a parked call, while its interpret still runs;
   *  successful early blocks also report at their end. `run` identifies one
   *  invocation, independently of its callback's stable `id`. */
  readonly onBlockSettled?: (settled: {
    readonly kind: "fire" | "release";
    readonly id: number;
    readonly run: number | null;
    readonly failed: number | null;
    readonly idle: boolean;
    readonly early?: boolean;
  }) => void;
  /** The most block calls that may wait while the script is busy, for a
   *  program whose events do not stop coming (a chat room's). One more is not
   *  run, and `onDropped` is told, unless its block has none waiting: a timer
   *  or an answer comes once, and would be waited for forever. A call that
   *  merges into a waiting one is never dropped, nor is one the host waits for
   *  (an awaited event's).
   *  Absent: no limit. */
  readonly waitingBlocks?: { readonly limit: number; readonly onDropped: () => void };
  /** Test harnesses: a waited host call (`wire`, `<module>.<Class>.<member>`)
   *  starts waiting, each time it does — as `park`'s `onWait` for an
   *  embedder's own call. `answered` reports whether that wait was answered
   *  early; `call` names the call across its waits. A harness drives the
   *  program from here (a headless run's queued
   *  actions while a dialog waits). */
  readonly onWait?: (wire: string, answered: () => boolean, call: number) => unknown;
  /** Who is calling, for each host call: the window a dialog sheets onto,
   *  the signal that ends what the call starts. Default: no window, and a
   *  signal aborted when these bindings are disposed (the VM ends). A block
   *  records what this answers when it is handed over, and its own host
   *  calls get that, read again (getters) when they run; a block whose
   *  recorded signal has aborted is not fired. */
  readonly caller?: () => Partial<Caller>;
  /** Fail closed for some bindings: for a descriptor this answers with a
   *  reason, every host member of its binding throws `<Class>.<member>
   *  <reason>` instead of running (a design-time sandbox refuses the services
   *  nothing fakes). Null/absent: the binding runs. */
  readonly refuse?: (desc: ServiceBinding["desc"]) => string | null;
  /** For a descriptor this answers with a reason, every host member the
   *  binding LEAVES OUT (a partial stub) throws `<Class>.<member> <reason>`
   *  instead of answering nothing (which the VM reports as bad JSON). */
  readonly refuseOmitted?: (desc: ServiceBinding["desc"]) => string | null;
  /** Descriptors offered by the language but not implemented by this host.
   * Register named refusals without inventing service implementations. */
  readonly unavailable?: readonly {
    readonly desc: ServiceBinding["desc"];
    readonly reason: string;
  }[];
  /** Fail closed for single host members: for a member's wire name
   *  (`<module>.<Class>.<member>`) this answers with a reason, and the member
   *  throws `<Class>.<member> <reason>` instead of running, in a binding that
   *  is otherwise bound. Checked on each call, so an embedder can revoke a
   *  member after bootstrap. Null/absent: it runs. */
  readonly refuseMember?: (wire: string) => string | null;
  /** The program these bindings serve, when the per-call caller does not
   *  name one. Default: a nameless program whose end() disposes the
   *  bindings. */
  readonly program?: Program;
  /** Classes to dispatch beyond those the services' types reach — a
   *  subclass only ever handed over as its parent type, say. */
  readonly classes?: readonly ClassDesc[];
  /** Instances whose ids the EMBEDDER owns (Wrench's controls, forms and
   *  menu items, named by the designer's ids and declared as Wren `var`s
   *  before the host has built them). Looked up on every call, never
   *  cached — the embedder may rebuild an object under the same id (a form
   *  loaded again). `resolve` throws its own message for an id that names
   *  nothing live. */
  readonly instances?: {
    resolve(id: string): Instance<ClassDesc> | undefined;
    idOf(instance: object): string | undefined;
  };
  /** The generated modules the VM carries (a packaged program's,
   *  GeneratedBindingsSource.modules), or absent for every one. A handle
   *  then crosses as its nearest class in one of them, or "main" (an
   *  embedder's): the VM can load no other class. One with no such class is
   *  refused by name. */
  readonly carriedModules?: ReadonlySet<string>;
}

/** What an event block subscribed to: the host instance whose event it is
 *  (a widget's, a form's) and the event's name. */
export interface SubscribedBlock {
  readonly instance: object;
  readonly event: string;
}

export interface HostBindings {
  readonly methods: Record<string, JsonMethod>;
  readonly binMethods: Record<string, BinMethod>;
  /** A positional post's slots as the wire map its JSON twin would carry:
   *  for an embedder that answers a member with its own JSON method. */
  readonly slotArgs: Record<string, (slots: readonly WireSlot[]) => Record<string, unknown>>;
  /** Intern a host instance and return the wire ref Wren's `Refs_.get`
   *  turns into its proxy — for an embedder handing the VM an object it did
   *  not ask for (a form's controls), and for tests. */
  ref(instance: object): WireRef;
  /** Fire a block made in the VM through the normal callback delivery path.
   *  `awaited`: the answer settles once the block has run (rejected when it
   *  failed), as an awaited event's fire does; otherwise it settles at once. */
  fire(id: number, args: readonly JsonValue[], awaited?: boolean): Promise<void>;
  /** Running blocks, outermost first. */
  runningBlocks(): readonly number[];
  /** The active callback delivery; one token per invocation, even recursively. */
  currentDelivery(): { readonly block: number; readonly run: number } | null;
  /** The native callback active at this host boundary; null for unowned code. */
  callingBlock(): number | null;
  /** Apply one captured host boundary synchronously. A returned promise keeps
   *  the Caller it received; it does not leave ambient context installed. */
  withCallContext<T>(context: number | undefined, action: () => T): T;
  /** The block the host fired last (the one a call that fired a block just
   *  handed its arguments to) and a serial that counts every fire, or null:
   *  an embedder ties what it asked of a block to that block's settling. */
  lastFired(): { readonly block: number; readonly serial: number; readonly run: number } | null;
  /** A block's interpret is queued or running (including one parked in a host call). */
  blocksBusy(): boolean;
  /** The VM is waiting in a host call parked by the bindings. */
  parked(): boolean;
  /** Park the reply of an embedder's OWN host call (not a binding's) so it
   *  can be answered early with blocks, as a binding's promise is: the
   *  Wren side waits on it through `Callbacks_.resume_(Host.callJSON(…))`.
   *  Each time the call starts waiting, `onWait` can drive a harness; its
   *  `answered` function reports whether that wait was answered early.
   *  `result` settles the call. */
  park(
    result: Promise<string> | (() => Promise<string>),
    onWait?: (answered: () => boolean) => void,
  ): Promise<string>;
  /** Test harnesses: deliver host arguments to an instance's subscribed
   *  event blocks, as its generated hook would. */
  deliverEvent(
    instance: object,
    event: string,
    args: Record<string, unknown>,
  ): void | Promise<void>;
  /** The host instance a wire ref names (one the VM sent back: a control
   *  code made with `Button.new()` and hands to `this.add`), or undefined. */
  resolve(ref: unknown): Instance<ClassDesc> | undefined;
  /** An interpret is starting: clear a block that aborted in the prior one. */
  interpretStarted(): void;
  /** Sweep an early-answer ticket whose interpret ended before RESUME. */
  interpretEnded(): void;
  /** Give an embedder's key sample the bindings' answer token. */
  answerToken(deferral: KeyDeferral): number;
  /** Drop an adopted callback by id when its embedder-owned lifetime ends. */
  releaseCallback(id: number): void;
  /** Suspend the key hold ceiling while the VM debugger is stopped. */
  debugPaused(paused: boolean): void;
  dispose(): void;
}

type ErasedMethod = (args: Record<string, unknown>, caller: Caller) => unknown;
type ErasedInstance = {
  readonly props: Record<
    string,
    { get(caller?: Caller): unknown; set?(value: unknown, caller?: Caller): unknown }
  >;
  readonly methods: Record<string, ErasedMethod>;
  readonly wire?: (
    fire: Record<string, (args: Record<string, unknown>) => void | Promise<void>>,
  ) => unknown;
  readonly events?: Record<
    string,
    | ((fire: (args: Record<string, unknown>) => void | Promise<void>, caller: Caller) => void)
    | undefined
  >;
};

/** Subscribe the host side of one event of a handle instance — its
 *  generated adapter's lazy hook, the one an `on<Event>` block subscribes —
 *  for an embedder that routes the event itself (Wrench's form handlers).
 *  False when the instance's class has no such event. */
export function subscribeHostEvent(
  instance: object,
  event: string,
  fire: (args: Record<string, unknown>) => void | Promise<void>,
  caller?: Partial<Caller>,
): boolean {
  const hook = (instance as unknown as ErasedInstance).events?.[event];
  if (!hook) return false;
  hook(fire, (caller ?? {}) as Caller);
  return true;
}

/** Whether a value passes a type's wire check. Asked of every alternative
 *  of a oneOf, so it must not throw for a miss: a rowKeys of 5,000 numbers
 *  against `String or Num` built 5,000 errors (about 28 ms an update). */
function validates(ty: WrenType, value: unknown): boolean {
  return typeMatches(ty, value);
}

const td = new TextDecoder();

// Bytes inside a value or a block's args cross the JSON wire as text, one
// character (U+0000–U+00FF) per byte; the VM turns that back into a Wren
// String of those bytes (`Refs_.bytes`), the way a whole bytes return
// arrives. A whole bytes param or return still rides `Host.callBin`.
const BYTE_TEXT_CHUNK = 0x2000;

/** Bytes → wire text, one character per byte. */
export function byteText(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += BYTE_TEXT_CHUNK)
    out += String.fromCharCode(...bytes.subarray(i, i + BYTE_TEXT_CHUNK));
  return out;
}

/** Wire text → bytes (each character's low byte). */
export function textBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

/** Throws for a trusted Program: scripts never run with an app's own trust. */
function refuseTrusted(program: Program | undefined): void {
  if (program && programSpec(program).trusted)
    throw new Error(
      "A script cannot run as a trusted program: give it its own Program (ProgramSession does).",
    );
}

export function bindHost(services: readonly ServiceBinding[], ctx: BindContext = {}): HostBindings {
  const methods: Record<string, JsonMethod> = {};
  const slotArgs: Record<string, (slots: readonly WireSlot[]) => Record<string, unknown>> = {};
  const binMethods: Record<string, BinMethod> = {};
  // The traces every waited call would ask about, read once per binding: a
  // persistent read per call cost more than many a member's own work (a
  // form's Repeater makes some forty calls a row).
  const blockDbg = debugFlag("yore.wren.blockDebug");
  const callerDbg = debugFlag("yore.wren.callerDebug");
  let disposed = false;
  let paused = false;
  let nextAnswer = 0;
  const tokens = new Map<number, KeyDeferral>();
  const answerFrames: number[][] = [];
  const answerToken = (deferral: KeyDeferral): number => {
    const token = ++nextAnswer;
    tokens.set(token, deferral);
    keyHoldDbg("token", { token });
    return token;
  };
  const resolveAnswer = (token: number, verdict: "prevent" | "default", source: string): void => {
    const deferral = tokens.get(token);
    if (!deferral) return;
    tokens.delete(token);
    deferral.answer(verdict);
    keyHoldDbg("answer", { token, verdict, source });
  };
  const resolveFrame = (frame: readonly number[], source: string): void => {
    for (const token of frame) resolveAnswer(token, "default", source);
  };
  const waited = (source: string): void => {
    const frame = answerFrames.at(-1);
    if (frame) resolveFrame(frame, source);
  };
  const strangers = strangersAtWork();
  // The default caller's lifetime: the VM's.
  const lifetime = new AbortController();
  // What the embedder does not say defaults to: no window, the VM's lifetime.
  // A script never acts with the desktop's own trust: a trusted Program (an
  // app factory's) skips every "may this program act as you?" question, so
  // an embedder that handed one to its scripts would let them act unasked.
  refuseTrusted(ctx.program);
  const program =
    ctx.program ??
    makeProgram({
      title: "",
      path: "",
      end: () => {
        lifetime.abort();
      },
    });
  // ── Whose blocks run ───────────────────────────────────────────────────
  //
  // A block runs as the caller that handed it over: a timer's tick opens
  // its dialog on the form whose code started the timer, and what it starts
  // ends with that form. The block runner posts BLOCK as each block starts
  // and ends, so the innermost running block's caller answers.

  /** The caller each block was handed over by (`ctx.caller` then). */
  const owners = new Map<number, Partial<Caller>>();
  /** Caller retained for a block released by its own callback (e.g. a timer
   *  cancelling itself inside its tick, or a one-shot callback releasing right
   *  after firing) until its running/queued invocation finishes. */
  const runningOwners = new Map<number, Partial<Caller>>();
  let hostContext: number | undefined;
  const releasedContext: Partial<Caller> = {
    window: null,
    signal: AbortSignal.abort(),
  };
  const callingBlock = (): number | null =>
    hostContext === undefined ? (running.at(-1) ?? null) : hostContext || null;
  const suppliedCaller = (): Partial<Caller> | undefined => {
    if (hostContext)
      return owners.get(hostContext) ?? runningOwners.get(hostContext) ?? releasedContext;
    const top = hostContext === undefined ? running.at(-1) : undefined;
    return (
      (top === undefined ? undefined : (owners.get(top) ?? runningOwners.get(top))) ??
      ctx.caller?.()
    );
  };
  /** Blocks running now, innermost last. */
  const running: number[] = [];
  /** The run each entry of `running` is: the token its fire was given
   *  (`fireCallback`), so what settles a run is that run's own posts. */
  const runningRuns: number[] = [];
  /** The runs whose interpret is queued or running, and the block of each. */
  const queuedRuns = new Map<number, number>();
  let nextDispatch = 0;
  const failedDispatches = new Map<number, number>();
  let inflight = 0;
  /** The fire interprets among them (block events waiting their turn). */
  let firesInflight = 0;

  /** Each adopted block's release when its caller's signal aborts. */
  const releaseOnAbort = new Map<number, () => void>();

  function adopt(id: number, subscribed?: SubscribedBlock, ownerInstance?: object): void {
    const explicit = ctx.blockCaller?.(id, subscribed, ownerInstance);
    const owner = explicit || suppliedCaller();
    if (owner) owners.set(id, owner);
    liveState(id);
    // A block ends with its caller (a form that unloads, a program that
    // ends): its subscriptions go and the VM lets go of it.
    const signal = owner?.signal;
    if (signal && signal !== lifetime.signal) {
      // The VM's side waits a microtask: a program ending disposes its VM
      // right after its lifetime aborts, and a disposed VM releases nothing.
      const release = () => {
        releaseBlock(id, "abort");
      };
      if (signal.aborted) queueMicrotask(release);
      else {
        signal.addEventListener("abort", release, { once: true });
        releaseOnAbort.set(id, () => {
          signal.removeEventListener("abort", release);
        });
      }
    }
    if (debugFlag("yore.wren.callerDebug"))
      flagLog(
        "yore.wren.callerDebug",
        "wren-caller",
        "adopt",
        id,
        owner?.window?.name() ?? "program",
      );
  }

  /** Whether a block's caller has ended (its form unloaded, its program
   *  ended): then it is not fired. */
  function ended(id: number): boolean {
    return owners.get(id)?.signal?.aborted === true;
  }

  const caller = (): Caller => {
    const supplied = suppliedCaller();
    refuseTrusted(supplied?.program);
    return {
      window: null,
      signal: lifetime.signal,
      program,
      app: { app: programSpec(supplied?.program ?? program).app ?? null },
      // Read only by a member that opens a floating surface.
      get environment() {
        return desktopEnvironment();
      },
      ...supplied,
    };
  };
  /** Whose the widgets a host call makes are: read only when it makes one. */
  const webAccess = () => programWebAccess(suppliedCaller()?.program ?? program);
  let nextId = 0;
  const ids = new Map<object, string>();
  interface LiveEntry {
    instance: ErasedInstance;
    cls: ClassDesc;
    subs: Map<string, number[]>;
    wired: Set<string>;
    unwire?: () => void;
  }
  const live = new Map<string, LiveEntry>();
  /** Event subscriptions by callback id, so a form unload releases only the
   * subscriptions it owns instead of scanning every live handle. */
  const subscriptions = new Map<number, Array<{ entry: LiveEntry; event: string }>>();

  function fireEventHook(
    entry: LiveEntry,
    name: string,
    e: EventDesc,
    args: Record<string, unknown> | null | undefined,
  ): void | Promise<void> {
    const callbacks = [...(entry.subs.get(name) ?? [])];
    const runs: Promise<void>[] = [];
    try {
      if (callbacks.length) {
        const list = blockArgs(
          e.args,
          withSource(e, args ?? {}, entry.instance),
          `${entry.cls.name}.${name}`,
        );
        const merge = mergeOf(e.coalesce, args ?? {});
        for (const id of callbacks) {
          const [wire, token] = heldBlockArgs(e, list);
          const label = e.awaited ? `${entry.cls.name}.${name}` : undefined;
          runs.push(fireCallback(id, wire, merge, token, e.borrowed, label));
        }
      }
    } catch (error) {
      const id = itemAt(callbacks, 0);
      if (id !== undefined && ctx.onEventError) ctx.onEventError(id, error);
      else throw error;
    }
    if (e.awaited) return Promise.all(runs).then(noop);
  }

  // ── Awaited runs (EventDesc.awaited) ───────────────────────────────────
  //
  // Each fire of an awaited event's block waits for that run to end. Every
  // fire is a RUN with a token of its own (`fireCallback`); the block runner
  // posts it back as the run starts (BLOCK), ends (BLOCK, negated id),
  // fails (FAILED) or does not happen (DROPPED: released before its turn),
  // so each awaited run settles exactly once, with its own result, however a
  // block's runs interleave. A run End stopped is still on the stack when
  // its interpret ends (ENDED) and fails there; one that never happens (the
  // VM disposed) fails too: whoever waits (a Form's show) must not take it
  // as done.
  /** Each awaited run by its token: `label` names what failed
   *  (`MediaControls.Download`), `loads` the forms whose Loads it was fired
   *  inside (load-context.ts: a Form fires its Load inside its own), so a
   *  later run of the same block is inside only the Loads it was fired in. */
  const awaitedRuns = new Map<
    number,
    {
      label: string;
      loads: ReadonlySet<object>;
      resolve(): void;
      reject(error: Error): void;
    }
  >();
  let nextRun = 0;
  /** Every form whose Load the running code is inside, or null for none:
   *  the Loads of EVERY running run, not only the innermost. A block nested
   *  in a Load block's parked call (a timer while Load sleeps, another
   *  form's Load that the block showed) is inside that Load too: the VM has
   *  one stack, so waiting there for any Load under it would wait for itself. */
  function loadOwners(): ReadonlySet<object> | null {
    let owners: Set<object> | null = null;
    for (const run of runningRuns) {
      const loads = awaitedRuns.get(run)?.loads;
      if (!loads?.size) continue;
      owners ??= new Set();
      for (const owner of loads) owners.add(owner);
    }
    return owners;
  }
  function awaitRun(run: number, label: string): Promise<void> {
    const loads = currentLoads();
    return new Promise<void>((resolve, reject) => {
      awaitedRuns.set(run, { label, loads, resolve, reject });
    });
  }
  function runEnded(run: number, failed: boolean): void {
    const awaited = awaitedRuns.get(run);
    if (!awaited) return;
    awaitedRuns.delete(run);
    // The block's own error has been reported by its run (the error hook):
    // BLOCK_FAILED tells a host not to report it again. An awaited event's
    // host must wrap it: one that let it propagate would hand a script a
    // bare `BLOCK_FAILED: <label> failed` (a future awaited event that
    // does not wrap it would leak exactly that).
    if (failed) awaited.reject(new YoreError(`${awaited.label} failed`, "BLOCK_FAILED"));
    else awaited.resolve();
  }
  function runDropped(run: number): void {
    const awaited = awaitedRuns.get(run);
    if (!awaited) return;
    awaitedRuns.delete(run);
    awaited.reject(new Error(`${awaited.label} did not run`));
  }

  // ── Callbacks into the VM ──────────────────────────────────────────────

  /** Queue glue on the VM; settles once it has run (or failed). */
  function queue(
    source: string,
    kind: "fire" | "release",
    id: number,
    dispatch?: number,
    run: number | null = null,
  ): Promise<void> {
    if (disposed) {
      if (run !== null) queuedRuns.delete(run);
      return Promise.resolve();
    }
    if (!ctx.interpretLibrary)
      throw new Error("wren bindings: this VM cannot be called back (no interpretLibrary).");
    inflight++;
    if (kind === "fire") firesInflight++;
    const settle = (rc: number): void => {
      inflight--;
      if (kind === "fire") firesInflight--;
      // Ordinary block failures arrive in FAILED even though their reporting
      // boundary lets this interpret return 0. End re-aborts past that
      // boundary; its still-running block names the stopped interpret.
      const reported = dispatch === undefined ? undefined : failedDispatches.get(dispatch);
      const failed = reported ?? (rc === 2 ? (running.at(-1) ?? null) : null);
      if (dispatch !== undefined) failedDispatches.delete(dispatch);
      const idle = inflight === 0 && ![...backlogs.values()].some((calls) => calls.length);
      if (blockDbg)
        flagLog("yore.wren.blockDebug", "wren-block", "settled", {
          kind,
          id,
          rc,
          failed,
          inflight,
          idle,
        });
      if (run !== null) queuedRuns.delete(run);
      ctx.onBlockSettled?.({ kind, id, run, failed, idle });
    };
    try {
      return Promise.resolve(ctx.interpretLibrary(source)).then(
        (rc) => {
          settle(rc);
        },
        (error: unknown) => {
          ctx.onWarn?.(error);
          settle(-1);
        },
      );
    } catch (error) {
      inflight--;
      if (kind === "fire") firesInflight--;
      if (run !== null) queuedRuns.delete(run);
      throw error;
    }
  }

  function queueBlock([id, json, run]: Call): Promise<void> {
    const dispatch = ++nextDispatch;
    queuedRuns.set(run, id);
    return queue(
      `Callbacks_.fireQueue_(${String(dispatch)}, ${String(id)}, ${wrenString(json)}, ${String(run)})`,
      "fire",
      id,
      dispatch,
      run,
    );
  }

  /** Host args for a block → its positional wire list, validated in wire
   *  form (a handle is checked as the ref it crosses as). */
  function blockArgs(params: Params, args: Record<string, unknown>, where: string): unknown[] {
    const wire: Record<string, unknown> = {};
    for (const [k, ty] of Object.entries(params)) {
      const v = toWire(args[k] ?? null, ty);
      if (v != null || !ty.optional) wire[k] = v;
    }
    validateArgs({ args: params }, wire, where);
    return Object.keys(params).map((k) => wire[k] ?? null);
  }

  /** One block gets its own token on the sample carrying the local flag. */
  function heldBlockArgs(e: EventDesc, list: readonly unknown[]): [unknown[], number | undefined] {
    if (e.hold !== "key") return [[...list], undefined];
    let token: number | undefined;
    const deferral = deferKeyDefault({
      paused: () => paused,
    });
    if (!deferral) return [[...list], undefined];
    const index = Object.keys(e.args).indexOf("e");
    if (index < 0) throw new Error("wren bindings: held event has no preventDefault sample.");
    token = answerToken(deferral);
    const copy = [...list];
    copy[index] = { ...(copy[index] as Record<string, unknown>), __answer: token };
    return [copy, token];
  }

  /** An event's args with its sample's `source` filled in: the object whose
   *  event it is (a sample that declares one — every generated event
   *  sample does). */
  function withSource(
    e: EventDesc,
    args: Record<string, unknown>,
    instance: object,
  ): Record<string, unknown> {
    const sample = propertyAt(e.args, "e");
    if (sample?.type !== "value" || !sample.fields?.["source"]) return args;
    const given = args["e"];
    // An optional sample that is null (a RichTextEditor's EmbedClick outside
    // every embed) stays null: there is no value to name its source in.
    if (given == null) return args;
    return { ...args, e: { ...(given as object), source: instance } };
  }

  // ── Coalescing ──────────────────────────────────────────────────────────
  //
  // A flood of a coalescing event (MouseMove, a Resize, DragOver's "over"
  // moves: `EventDesc.coalesce`) must not queue one interpret per report.
  // A block's call still waiting to run takes a newer call's arguments
  // instead: in a parked call's lists in place (it runs once, with the
  // newest), and behind a queued interpret as a backlog sent once that
  // interpret has run (so the newest always runs last, and a burst costs
  // at most one more run — or one more each time another block's call is
  // queued meanwhile: the backlog goes first, so calls keep their arrival
  // order across blocks). A call merges only into the same block's latest
  // waiting call (the latest with the same `per` value), and only when
  // both match the rule. A non-mergeable waiting call is an ordering barrier;
  // mergeable snapshots from other blocks may be passed while searching.

  /** How one call of a coalescing event may merge. */
  interface CallMerge {
    /** It matches the rule's `when`: it may merge, and be merged into. */
    readonly match: boolean;
    /** Its `per` field's value (JSON), or null when the rule has none. */
    readonly per: string | null;
  }

  function mergeOf(rule: EventCoalesce | undefined, args: Record<string, unknown>) {
    if (!rule) return undefined;
    const given = args["e"];
    const fields = (given && typeof given === "object" ? given : args) as Record<string, unknown>;
    const merge: CallMerge = {
      match: !rule.when || fields[rule.when.field] === rule.when.equals,
      per: rule.per === undefined ? null : JSON.stringify(fields[rule.per] ?? null),
    };
    return merge;
  }

  /** A call a block is due: its id and arguments, its run's token, its key
   *  answer token, and whether it must run inside the host call it was fired
   *  in (a borrowed sample's, or an awaited event's: that call may be
   *  waiting for it). The block runner reads the first three
   *  (Callbacks_.resume_). */
  type Call = [
    id: number,
    json: string,
    run: number,
    answer?: number,
    borrowed?: boolean,
    awaited?: boolean,
  ];
  /** Whether a call runs inside the host call it was fired in. */
  const runsInside = (call: Call): boolean => call[4] === true || call[5] === true;
  /** The merge rule of each waiting call that has one. */
  const merges = new WeakMap<Call, CallMerge>();
  /** Coalescing blocks with a queued interpret not yet run: the calls that
   *  came meanwhile, in order. */
  const backlogs = new Map<number, Call[]>();

  /** Put `call` on `list`, or merge it into the block's latest waiting
   *  call without crossing a non-mergeable call. True when it merged. */
  function mergeInto(list: Call[], call: Call, merge: CallMerge | undefined): boolean {
    if (merge?.match) {
      for (let i = list.length - 1; i >= 0; i--) {
        const prior = checkedInvariant(list[i], "required list[i]");
        const was = merges.get(prior);
        if (!was?.match) break;
        if (prior[0] !== call[0] || (merge.per !== null && was.per !== merge.per)) continue;
        prior[1] = call[1];
        return true;
      }
    }
    if (merge) merges.set(call, merge);
    list.push(call);
    return false;
  }

  /** A block's queued interpret (a coalescing one's): its later calls wait
   *  in a backlog until it has run, then go out in order. */
  function track(id: number, ran: Promise<unknown>): void {
    const mine: Call[] = [];
    backlogs.set(id, mine);
    ran.then(
      () => {
        release(id, mine);
      },
      () => {
        release(id, mine);
      },
    );
  }

  /** Send a backlog's calls, unless it was sent already (`flushOthers`). */
  function release(id: number, backlog: Call[]): void {
    if (backlogs.get(id) !== backlog) return;
    backlogs.delete(id);
    for (const call of backlog) deliver(call, merges.get(call));
  }

  /** Before another block's call is queued, send every backlog that holds
   *  calls: they came first, so they run first (a Click after a burst of
   *  moves sees the newest move). */
  function flushOthers(id: number): void {
    // Chosen first: sending one changes the map.
    const queued = Array.from(backlogs).filter(([other, b]) => other !== id && b.length);
    for (const [other, backlog] of queued) release(other, backlog);
  }

  /** Fire block `id`: one run of it, with a token of its own. An awaited
   *  run (`awaited` names it, for its failure) answers the promise its end
   *  settles; it is counted before it is delivered, since a main-thread VM
   *  may run (and end) the block inside the delivery. An awaited run never
   *  merges into another: each settles with its own result. */
  function fireCallback(
    id: number,
    list: readonly unknown[],
    merge?: CallMerge,
    answer?: number,
    borrowed?: boolean,
    awaited?: string,
  ): Promise<void> {
    const run = ++nextRun;
    const settled = awaited === undefined ? Promise.resolve() : awaitRun(run, awaited);
    if (disposed) {
      runDropped(run);
      return settled;
    }
    const most = ctx.waitingBlocks;
    if (
      most &&
      awaited === undefined &&
      !merge?.match &&
      waitingCalls() >= most.limit &&
      hasWaiting(id)
    ) {
      if (answer !== undefined) resolveAnswer(answer, "default", "dropped");
      runDropped(run);
      most.onDropped();
      return settled;
    }
    lastFired = { block: id, serial: ++fireSerial, run };
    const call: Call = [id, JSON.stringify(list), run, answer, borrowed, awaited !== undefined];
    deliver(call, awaited === undefined ? merge : undefined);
    return settled;
  }
  /** The block the host fired last (`HostBindings.lastFired`). */
  let lastFired: { readonly block: number; readonly serial: number; readonly run: number } | null =
    null;
  let fireSerial = 0;

  /** The calls that have not reached the script yet. */
  function waitingCalls(): number {
    let count = firesInflight + nextWait.length;
    for (const lists of [due, held, backlogs]) {
      for (const list of lists.values()) count += list.length;
    }
    return count;
  }
  /** Whether a call of block `id` waits already, or runs. */
  function hasWaiting(id: number): boolean {
    if ([...queuedRuns.values()].includes(id)) return true;
    return [nextWait, ...due.values(), ...held.values(), ...backlogs.values()].some((list) =>
      list.some((call) => call[0] === id),
    );
  }

  function deliver(call: Call, merge: CallMerge | undefined): void {
    const [id, , run, token] = call;
    const resumeTicket = resuming.at(-1);
    if (disposed || ended(id)) {
      if (token !== undefined) resolveAnswer(token, "default", "dropped");
      runDropped(run);
      return;
    }
    const backlog = merge ? backlogs.get(id) : undefined;
    if (backlog) {
      if (blockDbg) flagLog("yore.wren.blockDebug", "wren-block", "fire", { id, path: "backlog" });
      mergeInto(backlog, call, merge);
    } else if (waiting) {
      // The VM is parked in a host call: answer it early with the block, so
      // the script runs it now and goes back to waiting (Callbacks_.resume_).
      if (blockDbg) flagLog("yore.wren.blockDebug", "wren-block", "fire", { id, path: "due" });
      if (!mergeInto(dueOf(waiting.ticket), call, merge)) waiting.wake();
    } else if (calling !== null) {
      if (blockDbg) flagLog("yore.wren.blockDebug", "wren-block", "fire", { id, path: "held" });
      mergeInto(heldOf(calling), call, merge);
    }
    // Answered early and not yet waiting again: it is the next wait's.
    else if (resumeTicket !== undefined) {
      if (blockDbg) flagLog("yore.wren.blockDebug", "wren-block", "fire", { id, path: "due" });
      mergeInto(dueOf(resumeTicket), call, merge);
    }
    // The program's own code is computing between host calls (a worker VM,
    // whose page fires while it runs): the block is its next wait's, as it
    // would be had it come due a moment later. Queued behind the interpret,
    // it ran only after the whole run, so a timer due during a Time.sleep
    // missed the sleep when the worker was slow to reach it. Not while a
    // block runs or waits its turn: blocks that come due then keep their
    // order after it, so one block's events never run inside another's wait.
    else if (interpreting && running.length === 0 && firesInflight === 0) {
      if (blockDbg)
        flagLog("yore.wren.blockDebug", "wren-block", "fire", { id, path: "next-wait" });
      mergeInto(nextWait, call, merge);
    } else {
      if (blockDbg) flagLog("yore.wren.blockDebug", "wren-block", "fire", { id, path: "queued" });
      flushOthers(id);
      const ran = queueBlock(call);
      if (merge) track(id, ran);
    }
  }

  // ── Blocks while a host call is parked ─────────────────────────────────
  //
  // The VM runs one host call at a time and is suspended inside it, so a
  // block that comes due then (a widget event while `dialog.result()` waits)
  // cannot run until the call returns. Instead the call returns early with
  // the due blocks; Wren runs them and asks to wait on it again (RESUME).
  // Due blocks belong to the call they were sent to: a nested call parked
  // while an outer one's blocks run never answers with the outer's.

  const due = new Map<number, Call[]>();
  let nextTicket = 0;
  const parked = new Map<number, Promise<string>>();
  /** What an embedder's park does each time it starts waiting (`park`). */
  const onWaits = new Map<number, (answered: () => boolean) => void>();
  /** The one host call the VM is waiting on now. */
  let waiting: { ticket: number; wake(): void } | null = null;
  /** An interpret is running (between its start and ENDED). */
  let interpreting = false;
  /** Blocks that came due while the script computed between host calls:
   *  the next wait answers early with them; an interpret that ends without
   *  waiting queues them, as before. */
  const nextWait: Call[] = [];
  const releasesAfterInterpret = new Set<number>();

  function dueOf(ticket: number): Call[] {
    let list = due.get(ticket);
    if (!list) due.set(ticket, (list = []));
    return list;
  }

  /** Blocks a call fired before it first awaited. They wake nothing: if the
   *  call is answered early for a later block they run first, in the order
   *  fired; if it settles without one, they run once the script is free,
   *  like any block (`Bus.emit`'s handler runs after the code that emitted). */
  const held = new Map<number, Call[]>();
  function heldOf(ticket: number): Call[] {
    let list = held.get(ticket);
    if (!list) held.set(ticket, (list = []));
    return list;
  }

  /** Calls answered early whose script has not asked to wait again
   *  (RESUME), outermost first. A nested wait must not erase its enclosing
   *  gap: after it finishes, new blocks still belong to the outer call. */
  const resuming: number[] = [];

  function resumed(ticket: number): void {
    const index = resuming.indexOf(ticket);
    if (index >= 0) resuming.splice(index, 1);
  }

  function interpretEnded(): void {
    interpreting = false;
    if (blockDbg) flagLog("yore.wren.blockDebug", "wren-block", "ended", { resuming });
    if (blockDbg && waiting !== null)
      flagLog("yore.wren.blockDebug", "wren-block", "ended-while-waiting", {
        ticket: waiting.ticket,
      });
    // An ended interpret will never RESUME any enclosing wait. Remove all
    // of them before delivering their unrun blocks, or delivery could put
    // a block back onto another dead ticket. Run tokens retain fire order
    // across nested tickets and each ticket's held/due lists.
    const calls: Call[] = nextWait.splice(0);
    for (const ticket of resuming.splice(0)) {
      parked.delete(ticket);
      onWaits.delete(ticket);
      const unrun = [...(held.get(ticket) ?? []), ...(due.get(ticket) ?? [])];
      held.delete(ticket);
      due.delete(ticket);
      calls.push(...unrun);
      if (blockDbg)
        flagLog("yore.wren.blockDebug", "wren-block", "dead-ticket", {
          ticket,
          requeued: unrun.map(([id]) => id),
        });
    }
    calls.sort((a, b) => a[2] - b[2]);
    for (const call of calls) deliver(call, merges.get(call));
    for (const id of releasesAfterInterpret) releaseInVM(id);
    releasesAfterInterpret.clear();
  }

  function park(ticket: number): Promise<string> {
    resumed(ticket);
    // Only the program's own wait takes them: a block's wait leaves them for
    // their turn after it (see deliver).
    if (nextWait.length && running.length === 0 && firesInflight === 0)
      for (const call of nextWait.splice(0)) mergeInto(dueOf(ticket), call, merges.get(call));
    const result = requiredBinding(parked.get(ticket), "parked call");
    return new Promise<string>((resolve, reject) => {
      // Once answered early, this wait is over: the call settling while its
      // blocks run (a dialog closed by its own OK) is its answer to the NEXT
      // wait, when Wren asks again (RESUME), so the call stays parked.
      let answered = false;
      const early = (includeOrdinary: boolean) => {
        if (waiting?.ticket === ticket) waiting = null;
        waited("waited");
        answered = true;
        if (parked.has(ticket)) resuming.push(ticket);
        const calls = held.get(ticket) ?? [];
        // In fire order (run tokens): a block that came due before the call
        // (the program's next wait's) runs before those the call fired.
        const run = [
          ...calls.filter((call) => includeOrdinary || runsInside(call)),
          ...dueOf(ticket).splice(0),
        ].sort((a, b) => a[2] - b[2]);
        const ordinary = includeOrdinary ? [] : calls.filter((call) => !runsInside(call));
        if (ordinary.length) held.set(ticket, ordinary);
        else held.delete(ticket);
        resolve(JSON.stringify({ __wren_resume: ticket, run }));
      };
      const settled = () => {
        if (blockDbg)
          flagLog("yore.wren.blockDebug", "wren-block", "park-settled", {
            ticket,
            held: (held.get(ticket) ?? []).map(([id]) => id),
          });
        if (waiting === me) waiting = null;
        resumed(ticket);
        parked.delete(ticket);
        due.delete(ticket);
        onWaits.delete(ticket);
        for (const call of held.get(ticket) ?? []) void queueBlock(call);
        held.delete(ticket);
      };
      const me = {
        ticket,
        wake: () => {
          early(true);
        },
      };
      // A later event waking the call follows ordinary events it fired
      // before waiting. A borrowed or awaited event is special: it alone
      // answers early, to finish before its frame is flushed or because the
      // call itself waits for it (Form.show waits for its Load blocks).
      if (dueOf(ticket).length) {
        early(true);
        return;
      }
      // A borrowed event carries a value whose lifetime ends with this
      // interpret (a Painter's frame). Run it inside the host call before
      // the worker flushes that frame. Ordinary held events remain queued
      // after the call, preserving their post-call ordering.
      if (held.get(ticket)?.some(runsInside)) {
        early(false);
        return;
      }
      waiting = me;
      if (answerFrames.at(-1)?.some((token) => tokens.has(token)))
        setTimeout(() => {
          if (waiting === me) waited("waited");
        }, 0);
      result.then(
        (value) => {
          if (blockDbg)
            flagLog("yore.wren.blockDebug", "wren-block", "park-result", {
              ticket,
              answered,
              held: (held.get(ticket) ?? []).map(([id]) => id),
            });
          if (answered) return;
          settled();
          resolve(value);
        },
        (error: unknown) => {
          if (answered) return;
          settled();
          // Preserve the host rejection reason across the parked-call boundary.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
          reject(error);
        },
      );
      // The embedder hands its next block now, or later while this waits.
      onWaits.get(ticket)?.(() => answered);
    });
  }

  /** A parked call's result, marked handled now: a call answered early (a
   *  borrowed or awaited block runs inside it) attaches its own handler only
   *  when the script waits on it again (RESUME), and on a worker VM the
   *  result can settle — reject, when an awaited Load fails — first. The
   *  handler that does attach still sees the rejection. */
  function settledLater(result: Promise<string>): Promise<string> {
    void result.catch(noop);
    return result;
  }

  /** The host call whose body is running synchronously now: a block it
   *  fires before it first awaits is held on it (`held`), so it runs in
   *  order with the blocks fired while the call waits. */
  let calling: number | null = null;

  /** Answer a binary host call. One whose answer is JSON (a string list or
   *  bytes argument, any result but bytes) parks like a JSON call, so
   *  blocks that come due while it waits run before it answers (the VM's
   *  `Callbacks_.resume_`); raw bytes back have no room for that and
   *  answer when the call does. */
  function binAnswer(
    wire: string,
    returns: WrenType,
    call: () => unknown,
  ): string | Uint8Array | Promise<string | Uint8Array> {
    if (returns.type === "bytes")
      return mapHostResult(call(), (result) => (result as Uint8Array | null) ?? new Uint8Array(0));
    return parkable(() => mapHostResult(call(), (result) => reply(result, returns)), wire);
  }

  /** Answer a JSON host call, early if blocks come due while it waits. */
  function parkable(body: () => string | Promise<string>, wire: string): string | Promise<string> {
    const ticket = ++nextTicket;
    const onWait = ctx.onWait;
    if (onWait) onWaits.set(ticket, (answered) => onWait(wire, answered, ticket));
    const outer = calling;
    calling = ticket;
    let result: string | Promise<string>;
    try {
      result = body();
    } catch (error) {
      // Keep failures on the parked path too: any borrowed/awaited blocks
      // already fired must retain their early-delivery ordering.
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- The parked path rejects with exactly what the body threw.
      result = Promise.reject(error);
    } finally {
      calling = outer;
    }
    // Hooks and held callbacks retain the parked path (borrowed callbacks
    // must run inside this call; ordinary callbacks keep their order).
    if (typeof result === "string" && !onWait && !held.has(ticket)) return result;
    parked.set(ticket, settledLater(Promise.resolve(result)));
    return park(ticket);
  }

  /** Each adopted block not released yet: its callback (if any) holds the
   *  same state, so a release by either route (its `release`, its caller's
   *  end) is seen by the other, and the entry goes with the release. */
  const blockStates = new Map<number, { released: boolean }>();
  function liveState(id: number): { released: boolean } {
    let state = blockStates.get(id);
    if (!state) blockStates.set(id, (state = { released: false }));
    return state;
  }

  function releaseInVM(id: number): void {
    if (!disposed) void queue(`Callbacks_.release(${String(id)})`, "release", id);
  }

  /** Let go of block `id`: the host forgets it (its owner, its event
   *  subscriptions) and the VM releases it, once. */
  function releaseBlock(id: number, origin: "callback" | "abort" | "vm"): void {
    const state = blockStates.get(id);
    if (!state || state.released) return;
    state.released = true;
    const owner = owners.get(id);
    if (
      origin === "callback" &&
      owner &&
      (running.includes(id) || inflight > 0 || nextWait.some(([block]) => block === id))
    ) {
      runningOwners.set(id, owner);
    }
    forget(id);
    const inVm = () => {
      // A one-shot callback fires and releases in the same turn. If its
      // invocation is waiting for the next host call, ENDED may still have
      // to enqueue it. Keep the VM reference until that enqueue happens.
      if (origin === "callback" && nextWait.some(([block]) => block === id))
        releasesAfterInterpret.add(id);
      else releaseInVM(id);
    };
    if (origin === "abort") queueMicrotask(inVm);
    else inVm();
  }

  /** The host's side of a released block. */
  function forget(id: number): void {
    blockStates.delete(id);
    owners.delete(id);
    backlogs.delete(id);
    releaseOnAbort.get(id)?.();
    releaseOnAbort.delete(id);
    for (const { entry, event } of subscriptions.get(id) ?? []) {
      const ids = entry.subs.get(event);
      if (ids)
        entry.subs.set(
          event,
          ids.filter((candidate) => candidate !== id),
        );
    }
    subscriptions.delete(id);
  }

  function callback(id: number, params: Params, where: string, rule?: EventCoalesce) {
    adopt(id);
    const state = liveState(id);
    const call = (args: Record<string, unknown> | null | undefined) => {
      if (!state.released)
        void fireCallback(id, blockArgs(params, args ?? {}, where), mergeOf(rule, args ?? {}));
    };
    return Object.assign(call, {
      release: () => {
        releaseBlock(id, "callback");
      },
    });
  }

  // ── Handles ────────────────────────────────────────────────────────────

  /** The class a handle of `cls` crosses as: itself, or with
   *  `ctx.carriedModules`, its nearest class the VM can load. */
  function wireClass(cls: ClassDesc): ClassDesc {
    const carried = ctx.carriedModules;
    if (!carried) return cls;
    for (let d: ClassDesc | null = cls; d; d = d.extends)
      if (d.module === "main" || carried.has(d.module)) return d;
    throw new Error(
      `${cls.name} cannot reach this program: ${cls.module} is not available in a standalone app`,
    );
  }

  function intern(instance: object): WireRef {
    const own = instanceClass(instance);
    if (!own) throw new Error("wren bindings: not a bound instance (use implement()).");
    const cls = wireClass(own);
    const owned = ctx.instances?.idOf(instance);
    if (owned !== undefined) return { __ref: [cls.name, owned] };
    let id = ids.get(instance);
    if (id === undefined) {
      id = `h${String(++nextId)}`;
      ids.set(instance, id);
      const entry = {
        instance: instance as ErasedInstance,
        // The host's own class: what a member's argument is checked against.
        cls: own,
        subs: new Map<string, number[]>(),
        wired: new Set<string>(),
        unwire: undefined as (() => void) | undefined,
      };
      live.set(id, entry);
      const events = allEvents(own);
      if (events.size && own.listeners === "host" && entry.instance.wire) {
        const fire: Record<string, (args: Record<string, unknown>) => void | Promise<void>> = {};
        for (const [name, e] of events) {
          fire[name] = (args) => fireEventHook(entry, name, e, args);
        }
        const unwire = entry.instance.wire(fire);
        if (typeof unwire === "function") entry.unwire = unwire as () => void;
      }
    }
    return { __ref: [cls.name, id] };
  }

  function resolve(ref: unknown, expected: { readonly name: string }, ctxName: string) {
    const id = (ref as WireRef).__ref[1];
    const entry = live.get(id) ?? owned(id);
    if (!entry) throw new Error(`${ctxName}: ${expected.name} ${id} no longer exists.`);
    if (!isA(entry.cls, expected))
      throw new Error(`${ctxName}: expected ${expected.name}, got ${entry.cls.name}.`);
    return entry;
  }

  /** An embedder-owned instance, as a (never cached) table entry. */
  function owned(id: string) {
    const instance = ctx.instances?.resolve(id);
    const cls = instanceClass(instance);
    if (!instance || !cls) return undefined;
    // Its events are the VM's to deliver (listeners "vm"): nothing to keep.
    return {
      instance: instance as unknown as ErasedInstance,
      cls,
      subs: new Map<string, number[]>(),
      wired: new Set<string>(),
    };
  }

  // ── Marshalling ────────────────────────────────────────────────────────

  /** The alternative of a oneOf a value belongs to (host side: an instance
   *  is its handle; wire side: a ref is). */
  function alternative(ty: WrenType, value: unknown, wire: boolean): WrenType | undefined {
    const alts = ty.anyOf ?? [];
    const cls = wire ? null : instanceClass(value);
    const isRef = wire && typeof value === "object" && value !== null && "__ref" in value;
    return alts.find((a) => {
      if (a.type === "handle") {
        if (wire) return isRef && isRefOf(value, a);
        return cls !== null && isA(cls, requiredBinding(a.cls, "handle class"));
      }
      return !isRef && !cls && validates(a, value);
    });
  }
  function isRefOf(value: unknown, alt: WrenType): boolean {
    const entry = live.get((value as WireRef).__ref[1]) ?? owned((value as WireRef).__ref[1]);
    return entry !== undefined && isA(entry.cls, requiredBinding(alt.cls, "handle class"));
  }

  function toWire(value: unknown, ty: WrenType): unknown {
    if (value == null) return null;
    switch (ty.type) {
      case "oneOf": {
        const alt = alternative(ty, value, false);
        return alt ? toWire(value, alt) : value;
      }
      case "handle":
        return intern(value as object);
      case "list":
        return (value as unknown[]).map((v) =>
          toWire(v, requiredBinding(ty.of, "list element type")),
        );
      case "value":
      case "record":
        if (!ty.fields)
          return ty.of
            ? Object.fromEntries(
                Object.entries(value as Record<string, unknown>).map(([k, v]) => [
                  k,
                  toWire(v, requiredBinding(ty.of, "list element type")),
                ]),
              )
            : value;
        return Object.fromEntries(
          Object.entries(value as Record<string, unknown>).map(([k, v]) => {
            const f = propertyAt(requiredBinding(ty.fields, "record fields"), k);
            return [k, f ? toWire(v, f) : v];
          }),
        );
      case "bytes":
        return value instanceof Uint8Array ? byteText(value) : value;
      default:
        return value;
    }
  }

  function fromWire(value: unknown, ty: WrenType, where: string): unknown {
    // Any value is taken as its text (null: "", unless null may mean none).
    // Wren text coercion deliberately accepts every value, including plain objects.
    // oxlint-disable-next-line typescript/no-base-to-string
    if (ty.type === "text") return value == null ? (ty.optional ? null : "") : String(value);
    if (value == null) return value;
    switch (ty.type) {
      case "oneOf": {
        const alt = alternative(ty, value, true);
        return alt ? fromWire(value, alt, where) : value;
      }
      case "handle":
        return resolve(value, requiredBinding(ty.cls, "handle class"), where).instance;
      case "fn":
        return callback(value as number, ty.params ?? {}, where, ty.coalesce);
      case "list":
        return (value as unknown[]).map((v) =>
          fromWire(v, requiredBinding(ty.of, "list element type"), where),
        );
      case "bytes":
        // Legacy byte strings use JavaScript coercion for non-buffer values.
        // oxlint-disable-next-line typescript/no-base-to-string
        return value instanceof Uint8Array ? value : textBytes(String(value));
      case "value":
      case "record":
        if (!ty.fields)
          return ty.of
            ? Object.fromEntries(
                Object.entries(value as Record<string, unknown>).map(([k, v]) => [
                  k,
                  fromWire(v, requiredBinding(ty.of, "list element type"), where),
                ]),
              )
            : value;
        return Object.fromEntries(
          Object.entries(value as Record<string, unknown>).map(([k, v]) => {
            const f = propertyAt(requiredBinding(ty.fields, "record fields"), k);
            return [k, f ? fromWire(v, f, where) : v];
          }),
        );
      default:
        return value;
    }
  }

  /** Wire map → the implementation's args: a null for a defaulted param
   *  dropped (so its default applies; any other omitted optional arrives as
   *  null), validated, unmarshalled. */
  function args(params: Params, raw: unknown, where: string): Record<string, unknown> {
    const given = { ...((raw ?? {}) as Record<string, unknown>) };
    for (const [k, ty] of Object.entries(params))
      if (ty.default !== undefined && given[k] == null) Reflect.deleteProperty(given, k);
    const checked = validateArgs({ args: params }, given, where);
    for (const [k, ty] of Object.entries(params))
      if (k in checked || ty.type === "text") checked[k] = fromWire(checked[k], ty, where);
    return checked;
  }

  function reply(value: unknown, returns: WrenType): string {
    return JSON.stringify(returns.type === "void" ? null : (toWire(value, returns) ?? null));
  }

  // ── Tables ─────────────────────────────────────────────────────────────

  /** Set while one refused binding is bound (see `BindContext.refuse`):
   *  its class and why. */
  let refusing: { readonly cls: string; readonly reason: string } | null = null;
  /** Set while one binding is bound whose omitted host members are refused. */
  let omitting: { readonly cls: string; readonly reason: string } | null = null;

  /** `BindContext.refuseMember` for one wire (`<module>.<Class>.<member>`). */
  function memberRefusal(wire: string): { readonly cls: string; readonly reason: string } | null {
    const reason = ctx.refuseMember?.(wire) ?? null;
    if (reason === null) return null;
    const [cls = wire] = wire.split(".").slice(-2);
    return { cls, reason };
  }

  /** One positional slot back to what the JSON wire carried for `ty`. */
  function fromSlot(v: WireSlot, ty: WrenType): unknown {
    if (v == null) return null;
    switch (localSlot(ty)) {
      case "scalar":
        // JSON has no NaN or infinity: JSON_ wrote null.
        return typeof v === "number" && !Number.isFinite(v) ? null : v;
      case "handle":
        return { __ref: [checkedInvariant(ty.cls, "required ty.cls").name, String(v)] };
      case "bytes":
        return v;
      default:
        // A value's cached wire text, or JSON the VM wrote.
        return JSON.parse(String(v));
    }
  }

  function register(
    wire: string,
    params: Params,
    returns: WrenType,
    allowed: (raw: Record<string, unknown>, args: Record<string, unknown>) => unknown,
    receiver = false,
  ): void {
    if (propertyAt(methods, wire) || propertyAt(binMethods, wire))
      throw new Error(`wren bindings: two bindings claim host method ${wire}.`);
    const bindingRefusal = refusing;
    const body = (raw: Record<string, unknown>, a: Record<string, unknown>) => {
      // What the member goes on to do is done for the calling program.
      const asks = suppliedCaller()?.program ?? program;
      if (!cameWithYore(asks)) strangers(true);
      return forProgram(asks, () => answer(raw, a));
    };
    const answer = (raw: Record<string, unknown>, a: Record<string, unknown>) => {
      const refused = bindingRefusal ?? memberRefusal(wire);
      if (refused)
        throw new Error(
          `${refused.cls}.${wire.slice(wire.lastIndexOf(".") + 1)} ${refused.reason}`,
        );
      return withWebAccess(webAccess, () => allowed(raw, a));
    };
    const run = (raw: Record<string, unknown>, a: Record<string, unknown>) => {
      try {
        if (callerDbg)
          flagLog(
            "yore.wren.callerDebug",
            "wren-caller",
            "call",
            wire,
            caller().window?.name() ?? "program",
          );
        // Called while blocks running as forms' Loads are on the stack:
        // inside every one of them, so those forms' own load()/show()
        // answer at once (load-context.ts).
        const loads = loadOwners();
        const result = mapHostResult(
          loads ? withLoadContext(loads, () => body(raw, a)) : body(raw, a),
          (value) => value,
        );
        return result instanceof Promise
          ? result.catch((error: unknown) => {
              throw coded(error);
            })
          : result;
      } catch (error) {
        throw coded(error);
      }
    };
    // A positional post: the receiver's id, then each param in order.
    const names = Object.keys(params);
    const decodeSlots = (slots: readonly WireSlot[]): Record<string, unknown> => {
      const raw: Record<string, unknown> = {};
      const at = receiver ? 1 : 0;
      if (receiver) raw.self = slots[0];
      for (let i = 0; i < names.length; i++)
        raw[requiredBinding(itemAt(names, i), "parameter name")] = fromSlot(
          slots[at + i],
          requiredBinding(
            params[requiredBinding(itemAt(names, i), "parameter name")],
            "slot parameter",
          ),
        );
      return raw;
    };
    slotArgs[wire] = decodeSlots;
    const slots: SlotMethod = (given) => {
      const raw = decodeSlots(given);
      return mapHostResult(run(raw, args(params, raw, wire)), (result) => reply(result, returns));
    };
    const bytesParam = Object.keys(params).find(
      (k) => requiredBinding(params[k], "parameter").type === "bytes",
    );
    const stringLists = Object.keys(params).filter((k) => {
      const type = checkedInvariant(params[k], "required params[k]");
      return type.type === "list" && type.of?.type === "string";
    });
    if (stringLists.length) {
      binMethods[wire] = (bytes) => {
        const decoded = decodeStringLists(bytes, stringLists.length, bytesParam !== undefined);
        flagLog(
          "yore.wren.listFrameDebug",
          "wren-list-frame",
          wire,
          bytes.length,
          decoded.lists.map((list) => list?.length ?? null),
        );
        const raw = { ...decoded.header };
        stringLists.forEach((name, i) => (raw[name] = decoded.lists[i]));
        if (bytesParam !== undefined) raw[bytesParam] = decoded.bytes;
        return binAnswer(wire, returns, () => run(raw, args(params, raw, wire)));
      };
      // One-way posts still use their existing JSON channel.
      methods[wire] = Object.assign(
        (json: string, oneWay?: boolean) => {
          const body = () => {
            const raw = (json ? JSON.parse(json) : null) as Record<string, unknown> | null;
            return mapHostResult(run(raw ?? {}, args(params, raw, wire)), (result) =>
              reply(result, returns),
            );
          };
          // A post has no fiber parked on it: a block it fires is delivered as
          // a host-initiated one (queued after the interpret that posted, on a
          // main-thread VM as on a worker), never held on a call nobody
          // answers.
          return oneWay ? body() : parkable(body, wire);
        },
        { slots },
      );
    } else if (bytesParam !== undefined || returns.type === "bytes") {
      binMethods[wire] = (bytes) => {
        const nl = bytes.indexOf(0x0a);
        const header: unknown = JSON.parse(td.decode(nl < 0 ? bytes : bytes.subarray(0, nl)));
        const raw = { ...(header as Record<string, unknown>) };
        if (bytesParam !== undefined) {
          const optional = checkedInvariant(params[bytesParam], "required bytesParam").optional;
          raw[bytesParam] = nl < 0 ? (optional ? null : new Uint8Array(0)) : bytes.slice(nl + 1);
        }
        return binAnswer(wire, returns, () => run(raw, args(params, raw, wire)));
      };
    } else {
      methods[wire] = Object.assign(
        (json: string, oneWay?: boolean) => {
          const body = () => {
            const raw = (json ? JSON.parse(json) : null) as Record<string, unknown> | null;
            return mapHostResult(run(raw ?? {}, args(params, raw, wire)), (result) =>
              reply(result, returns),
            );
          };
          // A post has no fiber parked on it: a block it fires is delivered as
          // a host-initiated one (queued after the interpret that posted, on a
          // main-thread VM as on a worker), never held on a call nobody
          // answers.
          return oneWay ? body() : parkable(body, wire);
        },
        { slots },
      );
    }
  }

  /** A host member the binding being bound leaves out: refused loudly when
   *  the context asks (`refuseOmitted`); else left to the VM, as a stub does. */
  function omit(wire: string, params: Params, returns: WrenType): void {
    const o = omitting;
    if (!o) return;
    register(wire, params, returns, () => {
      throw new Error(`${o.cls}.${wire.slice(wire.lastIndexOf(".") + 1)} ${o.reason}`);
    });
  }

  function bindService(b: ServiceBinding): void {
    const reason = ctx.refuse?.(b.desc) ?? null;
    refusing = reason === null ? null : { cls: b.desc.name, reason };
    const omitted = ctx.refuseOmitted?.(b.desc) ?? null;
    omitting = omitted === null ? null : { cls: b.desc.name, reason: omitted };
    try {
      bindOne(b);
    } finally {
      refusing = null;
      omitting = null;
    }
  }

  function bindUnavailable(desc: ServiceBinding["desc"], reason: string): void {
    const refused = (name: string, params: Params, returns: WrenType): void => {
      register(`${desc.wire}.${name}`, params, returns, () => {
        throw new Error(`${desc.name}.${name} ${reason}`);
      });
    };
    if (desc.kind === "class") {
      for (const [name, entries] of Object.entries(desc.constructors)) {
        const constructor = ctorList(entries).find((entry) => entry.where === "host");
        if (constructor) refused(name, constructor.params, { type: "handle", cls: desc });
      }
      // Handle members are registered by bindClass below, with this same
      // refusal captured before any receiver is looked up.
      return;
    }
    const members = desc.kind === "service" ? desc.methods : desc.statics;
    for (const [name, member] of Object.entries(members))
      if (member.where === "host") refused(name, member.params, member.returns);
    if (desc.kind === "service") {
      for (const [name, prop] of Object.entries(desc.props)) {
        if (prop.where !== "host") continue;
        refused(name, {}, prop.type);
        if (!prop.readOnly) refused(`${name}=`, { value: prop.type }, { type: "void" });
      }
      return;
    }
    const self: WrenType = {
      type: "value",
      cls: { name: desc.name, kind: "value" },
      fields: desc.allFields,
    };
    for (const [name, entries] of Object.entries(desc.constructors)) {
      const constructor = ctorList(entries).find((entry) => entry.where === "host");
      if (constructor) refused(name, constructor.params, self);
    }
    for (const [name, member] of Object.entries(desc.methods))
      if (member.where === "host") refused(name, { self, ...member.params }, member.returns);
    for (const [name, prop] of Object.entries(desc.staticProps))
      if (prop.where === "host") refused(name, {}, prop.type);
    for (const [name, prop] of Object.entries(desc.props))
      if (prop.where === "host") refused(name, { self }, prop.type);
  }

  function bindOne(b: ServiceBinding): void {
    if (b.desc.kind === "class") {
      // A class's host constructors: the new instance is the script's handle.
      const c = b.desc;
      const made = (b.impl as { constructors?: Record<string, ErasedMethod | undefined> })
        .constructors;
      for (const [name, entry] of Object.entries(c.constructors)) {
        const fn = made?.[name];
        if (!fn) continue;
        const constructor = ctorList(entry).find((x) => x.where === "host");
        if (!constructor) continue;
        const params = constructor.params;
        register(`${c.wire}.${name}`, params, { type: "handle", cls: c }, (_raw, a) =>
          fn(a, caller()),
        );
      }
      return;
    }
    const impl = b.impl as Record<string, ErasedMethod | undefined> & {
      props?: ErasedInstance["props"];
      statics?: Record<string, ErasedMethod | undefined>;
    };
    const members = b.desc.kind === "service" ? b.desc.methods : b.desc.statics;
    const group = b.desc.kind === "service" ? impl : (impl.statics ?? {});
    for (const [name, m] of Object.entries(members)) {
      // A stub leaves the member to whatever the VM already has; a VM
      // member has no host side.
      const fn = group[name];
      if (m.where !== "host") continue;
      if (!fn) {
        omit(`${b.desc.wire}.${name}`, m.params, m.returns);
        continue;
      }
      register(`${b.desc.wire}.${name}`, m.params, m.returns, (_raw, a) => fn(a, caller()));
    }
    if (b.desc.kind === "value") {
      bindValue(b);
      return;
    }
    for (const [name, p] of Object.entries(b.desc.props)) {
      const accessor = impl.props?.[name];
      if (p.where !== "host") continue;
      const wire = `${b.desc.wire}.${name}`;
      if (!accessor) {
        omit(wire, {}, p.type);
        if (!p.readOnly) omit(`${wire}=`, { value: p.type }, { type: "void" });
        continue;
      }
      register(wire, {}, p.type, () => accessor.get(caller()));
      if (!p.readOnly)
        register(`${wire}=`, { value: p.type }, { type: "void" }, (_raw, a) => {
          if (!accessor.set) throw new Error(`wren bindings: ${wire} has no setter.`);
          return accessor.set(a.value, caller());
        });
    }
  }

  /** A value's host constructors and host instance members: the value
   *  crosses as its fields, `self`. */
  function bindValue(b: ServiceBinding): void {
    if (b.desc.kind !== "value") return;
    const v = b.desc;
    const impl = b.impl as {
      constructors?: Record<string, ErasedMethod | undefined>;
      methods?: Record<string, ErasedMethod | undefined>;
      props?: Record<string, ((self: unknown) => unknown) | undefined>;
      staticProps?: Record<string, (() => unknown) | undefined>;
    };
    const self: WrenType = {
      type: "value",
      cls: { name: v.name, kind: "value" },
      fields: v.allFields,
    };
    const valueType: WrenType = self;
    for (const [name, entry] of Object.entries(v.constructors)) {
      for (const c of ctorList(entry)) {
        const fn = impl.constructors?.[name];
        if (!fn || c.where !== "host") continue;
        register(`${v.wire}.${name}`, c.params, valueType, (_raw, a) => fn(a, caller()));
      }
    }
    for (const [name, m] of Object.entries(v.methods)) {
      const fn = impl.methods?.[name];
      if (!fn || m.where !== "host") continue;
      register(`${v.wire}.${name}`, { self, ...m.params }, m.returns, (_raw, a) => fn(a, caller()));
    }
    for (const [name, p] of Object.entries(v.staticProps)) {
      const fn = impl.staticProps?.[name];
      if (!fn || p.where !== "host") continue;
      register(`${v.wire}.${name}`, {}, p.type, () => fn());
    }
    for (const [name, p] of Object.entries(v.props)) {
      const fn = impl.props?.[name];
      if (!fn || p.where !== "host") continue;
      register(`${v.wire}.${name}`, { self }, p.type, (_raw, a) => fn(a.self));
    }
  }

  function bindClass(c: ClassDesc): void {
    const self = (raw: Record<string, unknown>, where: string) => {
      const id = raw.self;
      if (typeof id !== "string") throw new Error(`${where}: missing receiver.`);
      return resolve({ __ref: [c.name, id] }, c, where);
    };
    for (const [name, p] of Object.entries(c.props)) {
      if (p.where !== "host") continue;
      const wire = `${c.wire}.${name}`;
      register(
        wire,
        {},
        p.type,
        (raw) => requiredBinding(self(raw, wire).instance.props[name], name).get(),
        true,
      );
      if (p.readOnly) continue;
      const setter = `${wire}=`;
      register(
        setter,
        { value: p.type },
        { type: "void" },
        (raw, a) => {
          const accessor = requiredBinding(self(raw, setter).instance.props[name], name);
          if (!accessor.set) throw new Error(`wren bindings: ${setter} has no setter.`);
          return accessor.set(a.value);
        },
        true,
      );
    }
    for (const [name, m] of Object.entries(c.methods)) {
      if (m.where !== "host") continue;
      const wire = `${c.wire}.${name}`;
      register(
        wire,
        m.params,
        m.returns,
        (raw, a) => requiredBinding(self(raw, wire).instance.methods[name], name)(a, caller()),
        true,
      );
    }
    // Events the VM delivers itself (listeners "vm") have no host side.
    for (const name of c.listeners === "host" ? Object.keys(c.events) : []) {
      const wire = `${c.wire}.${eventMethodName(name)}`;
      // The block stays in the VM; the host keeps its Callbacks_ id.
      register(
        wire,
        { fn: { type: "int" } },
        { type: "void" },
        (raw, a) => {
          const entry = self(raw, wire);
          // Event blocks have the same lifetime owner as ordinary callbacks;
          // the embedder hears what they subscribed to.
          adopt(a.fn as number, { instance: entry.instance, event: name });
          const list = entry.subs.get(name) ?? [];
          list.push(a.fn as number);
          entry.subs.set(name, list);
          const owned = subscriptions.get(a.fn as number) ?? [];
          owned.push({ entry, event: name });
          subscriptions.set(a.fn as number, owned);
          // A lazily wired event subscribes its hook on the first block.
          const lazy = entry.instance.events?.[name];
          if (lazy && !entry.wired.has(name)) {
            entry.wired.add(name);
            const e = requiredBinding(allEvents(entry.cls).get(name), "event");
            lazy((args) => fireEventHook(entry, name, e, args), caller());
          }
        },
        true,
      );
    }
  }

  const resetBlock = () => {
    if (running.length) flagLog("yore.wren.callerDebug", "wren-caller", "reset", [...running]);
    running.length = 0;
    runningRuns.length = 0;
    if (inflight === 0 && nextWait.length === 0) runningOwners.clear();
    for (const frame of answerFrames.splice(0)) resolveFrame(frame, "reset");
  };
  methods[OWN] = (json) =>
    promiseFrom(() => {
      const data: unknown = JSON.parse(json);
      if (!data || typeof data !== "object" || !("id" in data) || !("owner" in data))
        throw new Error("Invalid callback ownership request.");
      const { id, owner } = data;
      if (
        typeof id !== "number" ||
        !Number.isInteger(id) ||
        id < 1 ||
        id > 0x7fffffff ||
        blockStates.has(id)
      )
        throw new Error("Invalid or already adopted callback id.");
      if (typeof owner !== "string") throw new Error("Expected a live callback owner.");
      const entry = live.get(owner) ?? owned(owner);
      if (!entry) throw new Error("The callback owner no longer exists.");
      adopt(id, undefined, entry.instance);
      if (ended(id)) throw new Error("The callback owner has ended.");
      return "null";
    });
  methods[RELEASE] = (json) =>
    promiseFrom(() => {
      const id: unknown = JSON.parse(json);
      if (typeof id !== "number" || !Number.isInteger(id) || id < 1)
        throw new Error("Invalid callback release id.");
      releaseBlock(id, "vm");
      return "null";
    });
  methods[ANSWER] = (json) =>
    promiseFrom(() => {
      const [verb, data] = JSON.parse(json) as [string, number | number[]];
      if (verb === "preventDefault" || verb === "consume") {
        resolveAnswer(data as number, "prevent", "post");
      } else if (verb === "enter") {
        const frame = data as number[];
        answerFrames.push(frame);
        keyHoldDbg("enter", { tokens: frame });
      } else if (verb === "leave") {
        const frame = data as number[];
        let at = -1;
        for (let i = answerFrames.length - 1; i >= 0; i--)
          if (
            requiredBinding(itemAt(answerFrames, i), "answer frame").length === frame.length &&
            requiredBinding(itemAt(answerFrames, i), "answer frame").every((n, j) => n === frame[j])
          ) {
            at = i;
            break;
          }
        if (at >= 0) {
          for (const leaving of answerFrames.splice(at)) resolveFrame(leaving, "leave");
        }
        keyHoldDbg("leave", { tokens: frame });
      }
      return "null";
    });
  /** Take run `run` off the running stack, with anything above it: a block
   *  inside it that aborted never said it ended. */
  const leaveRun = (run: number): void => {
    const at = runningRuns.lastIndexOf(run);
    if (at < 0) return;
    const removed = running.slice(at);
    running.length = at;
    runningRuns.length = at;
    for (const id of removed) {
      if (!running.includes(id) && !nextWait.some(([block]) => block === id))
        runningOwners.delete(id);
    }
  };
  // A run starts (`[id, run]`) or ends (`[-id, run]`); a bare 0 resets the
  // stack (an interpret starting on a worker VM).
  methods[BLOCK] = (json) =>
    promiseFrom(() => {
      const posted = JSON.parse(json) as number | [number, number];
      if (typeof posted === "number") {
        interpreting = true;
        resetBlock();
        return "null";
      }
      const [n, run] = posted;
      if (n > 0) {
        running.push(n);
        runningRuns.push(run);
        flagLog("yore.wren.callerDebug", "wren-caller", "enter", n);
      } else {
        leaveRun(run);
        flagLog("yore.wren.callerDebug", "wren-caller", "leave", -n);
        runEnded(run, false);
        if (!queuedRuns.has(run))
          ctx.onBlockSettled?.({
            kind: "fire",
            id: -n,
            run,
            failed: null,
            idle: false,
            early: true,
          });
      }
      return "null";
    });
  methods[FAILED] = (json) =>
    promiseFrom(() => {
      const [id, early, dispatch, run] = JSON.parse(json) as [number, boolean, number, number];
      leaveRun(run);
      if (blockDbg)
        flagLog("yore.wren.blockDebug", "wren-block", "failed", {
          id,
          early,
          dispatch,
          running: [...running],
        });
      if (early)
        ctx.onBlockSettled?.({ kind: "fire", id, run, failed: id, idle: false, early: true });
      else if (dispatch >= 0) failedDispatches.set(dispatch, id);
      runEnded(run, true);
      return "null";
    });
  // A fired run that did not run (Callbacks_.runBlock_: its block was
  // released before its turn): if awaited, it fails.
  methods[DROPPED] = (json) =>
    promiseFrom(() => {
      runDropped(JSON.parse(json) as number);
      return "null";
    });
  // Wait again on a call answered early (Callbacks_.resume_).
  methods[RESUME] = (json) =>
    promiseFrom(() => {
      const ticket = JSON.parse(json) as number;
      if (!parked.has(ticket)) throw new Error("wren bindings: nothing is waiting on that call.");
      return park(ticket);
    });
  methods[ENDED] = () =>
    promiseFrom(() => {
      // A run still on the stack when its interpret ended was stopped (End,
      // the watchdog) past its own error handling: if awaited, it fails. Only
      // those runs: a later run of the same block, still queued, runs yet.
      for (let i = 0; i < runningRuns.length; i++) {
        const run = requiredBinding(itemAt(runningRuns, i), "running run");
        const id = requiredBinding(itemAt(running, i), "running block");
        runEnded(run, true);
        if (!queuedRuns.has(run))
          ctx.onBlockSettled?.({ kind: "fire", id, run, failed: id, idle: false, early: true });
      }
      interpretEnded();
      return "null";
    });
  for (const b of services) bindService(b);
  const unavailable = ctx.unavailable ?? [];
  for (const { desc, reason } of unavailable) bindUnavailable(desc, reason);
  for (const d of reachable([
    ...services.map((b) => b.desc as AnyDesc),
    ...(ctx.classes ?? []),
    ...unavailable.map(({ desc }) => desc),
  ])) {
    if (d.kind !== "class") continue;
    const reason = unavailable.find(({ desc }) => desc === d)?.reason;
    refusing = reason === undefined ? null : { cls: d.name, reason };
    try {
      bindClass(d);
    } finally {
      refusing = null;
    }
  }

  return {
    methods,
    binMethods,
    slotArgs,
    fire(id, args, awaited = false) {
      const label = awaited ? "the block" : undefined;
      return fireCallback(id, args, undefined, undefined, undefined, label);
    },
    runningBlocks: () => [...running],
    currentDelivery: () =>
      runningRuns.length
        ? {
            block: checkedInvariant(running.at(-1), "required running.at(-1)"),
            run: checkedInvariant(runningRuns.at(-1), "required runningRuns.at(-1)"),
          }
        : null,
    callingBlock,
    withCallContext(context, action) {
      const previous = hostContext;
      hostContext = context;
      try {
        return action();
      } finally {
        hostContext = previous;
      }
    },
    lastFired: () => lastFired,
    blocksBusy: () => inflight > 0 || [...backlogs.values()].some((calls) => calls.length),
    parked: () => waiting !== null,
    ref: (instance) => intern(instance),
    park(result, onWait) {
      const ticket = ++nextTicket;
      // Given its body, the call runs it parked from the start, as a
      // binding's call does (parkable): a block the body fires before it
      // first awaits (a toolkit Load block Form.show waits for) is held on
      // this call and answers it early, never queued behind it.
      let made: Promise<string>;
      if (typeof result === "function") {
        const outer = calling;
        calling = ticket;
        try {
          made = result();
        } finally {
          calling = outer;
        }
      } else made = result;
      parked.set(ticket, settledLater(made));
      if (onWait) onWaits.set(ticket, onWait);
      return park(ticket);
    },
    resolve(ref) {
      if (typeof ref !== "object" || ref === null || !("__ref" in ref)) return undefined;
      const id = (ref as WireRef).__ref[1];
      return (live.get(id) ?? owned(id))?.instance as Instance<ClassDesc> | undefined;
    },
    interpretStarted() {
      interpreting = true;
      resetBlock();
    },
    interpretEnded,
    answerToken,
    releaseCallback(id) {
      forget(id);
    },
    debugPaused(value) {
      paused = value;
    },
    deliverEvent(instance, event, args) {
      const ref = intern(instance);
      const entry = live.get(ref.__ref[1]);
      const e = entry ? allEvents(entry.cls).get(event) : undefined;
      if (!entry || !e)
        throw new Error(`wren bindings: ${entry?.cls.name ?? "?"} has no ${event} event.`);
      const list = blockArgs(e.args, withSource(e, args, instance), `${entry.cls.name}.${event}`);
      const merge = mergeOf(e.coalesce, args);
      const runs: Promise<void>[] = [];
      for (const id of entry.subs.get(event) ?? []) {
        const [wire, token] = heldBlockArgs(e, list);
        const label = e.awaited ? `${entry.cls.name}.${event}` : undefined;
        runs.push(fireCallback(id, wire, merge, token, e.borrowed, label));
      }
      if (e.awaited) return Promise.all(runs).then(noop);
      return undefined;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      strangers(false);
      for (const token of tokens.keys()) resolveAnswer(token, "default", "dropped");
      // Awaited runs that will never end: the program is gone.
      for (const run of awaitedRuns.keys()) runDropped(run);
      answerFrames.length = 0;
      nextWait.length = 0;
      releasesAfterInterpret.clear();
      lifetime.abort();
      for (const entry of live.values()) {
        try {
          entry.unwire?.();
        } catch (error) {
          ctx.onWarn?.(error);
        }
      }
      live.clear();
      ids.clear();
      owners.clear();
    },
  };
}

/** A thrown error as the script sees it. An error that carries a string
 *  `code` (a YoreError: UNKNOWN_APP, PERMISSION_DENIED) leads its message
 *  with it, so a script can tell failures apart: `UNKNOWN_APP: no app "x"`. */
function coded(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const code = (error as { code?: unknown }).code;
  if (typeof code !== "string" || !code || error.message.startsWith(`${code}:`)) return error;
  return new Error(`${code}: ${error.message}`);
}

/** Events declared on a class and its ancestors. */
/** A class's events and its ancestors', by name: kept per descriptor
 *  (descriptors never change), since every new handle asks. */
function allEvents(cls: ClassDesc): ReadonlyMap<string, EventDesc> {
  let out = eventsByClass.get(cls);
  if (out) return out;
  const map = new Map<string, EventDesc>();
  for (const c of lineage(cls)) for (const [k, e] of Object.entries(c.events)) map.set(k, e);
  eventsByClass.set(cls, (out = map));
  return out;
}
const eventsByClass = new WeakMap<ClassDesc, ReadonlyMap<string, EventDesc>>();
