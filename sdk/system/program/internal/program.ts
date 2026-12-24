// The Program handle: the system's name for one running program, made by the
// program's embedder (a Wren VM's `createVM({ program })`, Wrench's run) and
// supplied to the binding of every host call that asks for one, like the
// caller's Window and AbortSignal. A script never passes or makes one.
//
// A program that is an app (a made app, G3) is also told how the desktop
// launches it: files to open, URLs for its scheme, a launch while it runs.
// The embedder hands each one over with `deliverIntent`; the program hears
// them through Program.onOpen / onUrl / onLaunch. One that arrives before
// the program listens for its kind (a cold launch by a double-clicked file:
// the file comes before Form_Load subscribes) waits for the first listener.

import type { JsonValue } from "../../../std/json-value.ts";

/** What an embedder says about the program it runs. */
export interface ProgramSpec {
  /** Its name: a project's, a script's, a droplet's. */
  readonly title: string;
  /** The folder it lives in ("" when it has none). */
  readonly path: string;
  /** The registry app it runs as ("" when it is not one: Scribe's script,
   *  a run in the IDE's own). */
  readonly app?: string;
  /** The desktop's own TypeScript (an app's factory, AppFactoryContext.program):
   *  trusted code, never asked whether it may act as the user
   *  (`checkProgramMay`). A Wren program never is (the bindings refuse to
   *  run a script as one). */
  readonly trusted?: boolean;
  /** A Wren program that ships with the desktop (a bundled `.wap` in /Apps,
   *  read from a file the user cannot change: program-session.ts `shipped`).
   *  Still a script with a Program of its own, but the desktop's like a
   *  native app: never asked before it acts as the user or tells another
   *  app (`checkProgramMay`, `Apps.tell`). */
  readonly shipped?: boolean;
  /** What it runs, for the question about the network
   *  (scripting/internal/program-network.ts). Absent: not known. */
  source?(this: void): ProgramSource;
  /** An app of its own on the user's computer, built with the project in it: no
   *  file of the desktop's, and nobody here to ask about the network. */
  readonly packaged?: boolean;
  /** End it now: its embedder stops it (its VM is disposed). */
  end(): void;
  /** Read a file beside the program's project by its relative name (a
   *  checked one: Program.resource). Absent: it has none (a made app from
   *  the Droplets folder, a script). */
  resource?(this: void, name: string): Promise<Uint8Array>;
  /** Ask the program (a verb, an export) the way its embedder tracks its
   *  asks — so a handler block that fails fails its own ask. Absent: asked
   *  directly (`ask`). */
  ask?(kind: AskKind, name: string, value: JsonValue): Promise<JsonValue>;
  /** The terminal it runs in (system/terminal.ts), when it runs as a
   *  command. Absent: it has none. */
  readonly terminal?: ProgramTerminal;
}

/** The text a program runs. */
export interface ProgramSource {
  /** The script, or the project. */
  readonly text: string;
  /** The libraries it brings, by path. */
  readonly libraries?: Readonly<Record<string, string>>;
  /** The texts of the libraries it reads from files of their own. */
  readonly imported?: readonly string[];
  /** Whether the text was written here as this run started (`wasWrittenHere`):
   *  an editor says so, whose file moves on while the program runs. */
  readonly own?: Promise<boolean>;
  /** The user is editing it (a run in Scribe or Wrench): what they answer is
   *  kept by its name and folder, since the text is another one next time. */
  readonly edited?: boolean;
}

/** A program's terminal, as its embedder attaches it: what `Terminal.args`,
 *  `readLine` and `write` reach. */
export interface ProgramTerminal {
  /** The arguments after the program's name, read when asked. */
  args(): readonly string[];
  /** The next line of input without its line break; null at its end. */
  readLine(): Promise<string | null>;
  /** Write text, without a line break. */
  write(text: string): void;
}

/** Something another program or the desktop asks the program (R7): a verb
 *  (`Apps.tell`) or an export of its document. Answered once. */
export type AskKind = "verb" | "export";

/** One ask on its way: its value, and how it is answered. */
export interface ProgramAsk {
  readonly kind: AskKind;
  readonly name: string;
  readonly value: JsonValue;
  /** Answer it (the first answer or failure wins; later ones are ignored). */
  answer(value: JsonValue): void;
  /** Fail it with `message`: the asker's call fails. */
  fail(message: string): void;
}

/** One way the desktop launched the program. */
export type ProgramIntent =
  | { readonly kind: "open"; readonly paths: readonly string[] }
  | { readonly kind: "url"; readonly url: string; readonly scheme: string; readonly rest: string }
  | { readonly kind: "launch" }
  | { readonly kind: "action"; readonly action: string; readonly path: string };

type IntentKind = ProgramIntent["kind"];
type Listener = (intent: ProgramIntent) => void;
/** A system part of the program that answers some intents itself (a
 *  document kind takes the files to open): true when it took this one. */
type Claimer = (intent: ProgramIntent) => boolean;

interface ProgramState {
  readonly spec: ProgramSpec;
  readonly listeners: Map<IntentKind, Set<Listener>>;
  /** Who takes intents before the listeners hear them, oldest first. */
  readonly claimers: Set<Claimer>;
  /** Intents no listener has heard yet, oldest first. */
  readonly pending: ProgramIntent[];
  /** Who answers each verb and export, by kind and name. */
  readonly answerers: Map<string, (ask: ProgramAsk) => void>;
  /** Asks handed to their answerer and not answered yet. */
  readonly open: Set<{ reject(error: Error): void }>;
  /** The URL the desktop launched it with (a made app opened by an
   *  invite), or null. */
  launchUrl: string | null;
}

let make: (spec: ProgramSpec) => Program;
let read: (program: Program) => ProgramState;

/**
 * A running program: what its embedder said about it. Scripts never hold one:
 * each call is given its caller's. (It generates as a value with no fields:
 * it never crosses, and its class carries the module's statics.)
 */
export class Program {
  static {
    make = (spec) => new Program(spec);
    read = (program) => program.#state;
  }
  readonly #state: ProgramState;
  private constructor(spec: ProgramSpec) {
    this.#state = {
      spec,
      listeners: new Map(),
      claimers: new Set(),
      pending: [],
      answerers: new Map(),
      open: new Set(),
      launchUrl: null,
    };
  }
}

/** The Program an embedder supplies for the program it runs. */
export function makeProgram(spec: ProgramSpec): Program {
  return make(spec);
}

/** What the embedder said about `program`. */
export function programSpec(program: Program): ProgramSpec {
  return read(program).spec;
}

/** Whether `program` is the desktop's own code or came with it: not asked, and
 *  not kept from what only Yore's programs open. */
export function cameWithYore(program: Program): boolean {
  const { trusted, shipped } = read(program).spec;
  return trusted === true || shipped === true;
}

/** Whether the user answers for the program's use of the network: not for the
 *  desktop's own, what comes with it, or an app built to run alone. */
export function answersAboutNetwork(program: Program): boolean {
  const { trusted, shipped, packaged } = read(program).spec;
  return !trusted && !shipped && !packaged;
}

/** Hand the program one launch: its listeners for that kind hear it now,
 *  or (a file or URL) the first one to subscribe does. */
export function deliverIntent(program: Program, intent: ProgramIntent): void {
  if (offerIntent(program, intent)) return;
  const state = read(program);
  const listeners = state.listeners.get(intent.kind);
  if (!listeners?.size) {
    // A relaunch nobody hears is over: only files and URLs are kept.
    if (intent.kind !== "launch") state.pending.push(intent);
    return;
  }
  // A copy: a listener may stop listening while the others hear it.
  for (const listener of Array.from(listeners)) listener(intent);
}

/** The intents of `kind` no listener has heard yet, oldest first. */
export function waitingIntents<K extends IntentKind>(
  program: Program,
  kind: K,
): Extract<ProgramIntent, { kind: K }>[] {
  return read(program).pending.filter(
    (i): i is Extract<ProgramIntent, { kind: K }> => i.kind === kind,
  );
}

/** Listen for one kind of launch until `signal` aborts. Intents of that
 *  kind that waited for a listener are heard at once, in order. */
export function listenForIntents(
  program: Program,
  kind: IntentKind,
  listener: Listener,
  signal?: AbortSignal,
): void {
  if (signal?.aborted) return;
  const state = read(program);
  let set = state.listeners.get(kind);
  if (!set) state.listeners.set(kind, (set = new Set()));
  set.add(listener);
  signal?.addEventListener("abort", () => set.delete(listener), { once: true });
  const waiting = state.pending.filter((i) => i.kind === kind);
  if (!waiting.length) return;
  state.pending.splice(0, state.pending.length, ...state.pending.filter((i) => i.kind !== kind));
  for (const intent of waiting) listener(intent);
}

/** Offer `intent` to the program's claimers only: whether one took it. */
export function offerIntent(program: Program, intent: ProgramIntent): boolean {
  for (const claimer of Array.from(read(program).claimers)) if (claimer(intent)) return true;
  return false;
}

/** `claimer` takes the intents it answers (it returns true) before any
 *  listener hears them, until `signal` aborts. Intents that waited for a
 *  listener are offered at once: the ones it takes stop waiting, the rest
 *  wait on. */
export function claimIntents(program: Program, claimer: Claimer, signal?: AbortSignal): void {
  if (signal?.aborted) return;
  const state = read(program);
  state.claimers.add(claimer);
  signal?.addEventListener("abort", () => state.claimers.delete(claimer), { once: true });
  const waiting = [...state.pending];
  state.pending.splice(0, state.pending.length, ...waiting.filter((i) => !claimer(i)));
}

/** `handler` answers the program's asks of `kind` named `name` (a verb, an
 *  export format) until `signal` aborts; the latest handler wins. */
export function answerAsks(
  program: Program,
  kind: AskKind,
  name: string,
  handler: (ask: ProgramAsk) => void,
  signal?: AbortSignal,
): void {
  if (signal?.aborted) return;
  const answerers = read(program).answerers;
  const key = `${kind}:${name}`;
  answerers.set(key, handler);
  signal?.addEventListener(
    "abort",
    () => {
      if (answerers.get(key) === handler) answerers.delete(key);
    },
    { once: true },
  );
}

/** Whether the program answers asks of `kind` named `name` now. */
export function answersAsk(program: Program, kind: AskKind, name: string): boolean {
  return read(program).answerers.has(`${kind}:${name}`);
}

/** One ask on its way: its answer, and the embedder's way to give up on it
 *  (its handler finished, or failed, without answering). */
export interface PendingAsk {
  readonly answer: Promise<JsonValue>;
  abandon(error: Error): void;
}

/** Ask the program: its answerer gets the ask now, and `answer` settles
 *  with its answer — or rejects (code NOT_ANSWERED) when nothing answers
 *  that name, or the embedder gives up on it (`abandon`, abandonAsks). */
export function ask(program: Program, kind: AskKind, name: string, value: JsonValue): PendingAsk {
  const state = read(program);
  const answerer = state.answerers.get(`${kind}:${name}`);
  if (!answerer)
    return {
      answer: Promise.reject(
        Object.assign(new Error(`the program answers no ${kind} ${name}`), {
          code: "NOT_ANSWERED",
        }),
      ),
      abandon() {},
    };
  let abandon: (error: Error) => void = () => {};
  const answer = new Promise<JsonValue>((resolve, reject) => {
    let done = false;
    const entry = {
      reject(error: Error) {
        if (done) return;
        done = true;
        state.open.delete(entry);
        reject(error);
      },
    };
    state.open.add(entry);
    abandon = (error) => {
      entry.reject(error);
    };
    answerer({
      kind,
      name,
      value,
      answer(result) {
        if (done) return;
        done = true;
        state.open.delete(entry);
        resolve(result);
      },
      fail(message) {
        entry.reject(new Error(message));
      },
    });
  });
  return {
    answer,
    abandon: (error) => {
      abandon(error);
    },
  };
}

/** Ask the program as its embedder tracks asks (ProgramSpec.ask), else
 *  directly: its answer. */
export function askProgram(
  program: Program,
  kind: AskKind,
  name: string,
  value: JsonValue,
): Promise<JsonValue> {
  const spec = programSpec(program);
  return spec.ask ? spec.ask(kind, name, value) : ask(program, kind, name, value).answer;
}

/** Give up on every ask the program has not answered (its code finished
 *  without answering, failed, or ended): each rejects with `error`. */
export function abandonAsks(program: Program, error: () => Error): void {
  for (const entry of Array.from(read(program).open)) entry.reject(error());
}

/** The desktop launched the program with `url` (an invite, a link): kept
 *  from the launch, never replaced by a later one. */
export function noteLaunchUrl(program: Program, url: string): void {
  const state = read(program);
  state.launchUrl ??= url;
}

/** The URL the desktop launched the program with, or null. */
export function launchUrlOf(program: Program): string | null {
  return read(program).launchUrl;
}
