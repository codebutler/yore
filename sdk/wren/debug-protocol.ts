import { defined as checkedInvariant } from "./invariants.ts";
// The shared-memory control block between a worker VM and its client: the
// debugger (Wrench W2) and the watchdog (W3). Leaf module: no wasm, no DOM.
//
// A stopped VM blocks its worker thread inside the line hook
// (`Atomics.wait`), and a runaway one never returns to its event loop, so
// neither can receive messages. Everything the client sends while the
// program runs or is stopped therefore goes through this block: resume
// commands, pause requests, breakpoint edits and the watchdog's End. The
// worker sends each stop to the client as an ordinary message.
//
// While stopped, the client may also send commands (evaluate, expand a value,
// set the next statement, compile a hot swap): it writes one into the
// mailbox, a second shared buffer, and stores COMMAND in the resume word. The
// worker services it on the stopped thread, posts the reply as a message and
// waits again. Code a command runs may call host methods; those calls go the
// other way (a posted "syncCall", answered in the mailbox, SYNC raised).

/** Int32 word indices. */
export const RESUME = 0; // 0 while stopped; the client stores a RESUME_CODES value
export const PAUSE = 1; // 1 = stop at the next line of the caller's source
export const VERSION = 2; // bumped after every breakpoint edit
export const ABORT = 3; // watchdog End: the tag of the interpret to abort (0 = none)
/** ABORT's value for "end whatever runs": the VM is being disposed. */
export const ABORT_ANY = -1;
export const SYNC = 4; // 0 while a sync host call waits; the client stores 1 with the reply
export const COUNT = 5; // number of breakpoint lines that follow
export const LINES = 6; // first breakpoint line (user numbering)

/** The runtime error an End raises. Must match WATCHDOG_MESSAGE in
 *  vendor/wren/wren_host.c. */
export const WATCHDOG_MESSAGE = "Ended: the script was not responding.";

export const MAX_BREAKPOINTS = 4096;
export const CONTROL_BYTES = (LINES + MAX_BREAKPOINTS) * Int32Array.BYTES_PER_ELEMENT;

/** Resume codes, shared with wren_host.c's RESUME_* enum. */
export const RESUME_CODES = {
  continue: 1,
  stepInto: 2,
  stepOver: 3,
  stepOut: 4,
} as const;

/** Stored in RESUME instead of a resume code: a command is in the mailbox. */
export const COMMAND = 16;

export type WrenDebugAction = keyof typeof RESUME_CODES;
export type WrenStopReason = "breakpoint" | "step" | "pause" | "error";

/** Stop reasons, keyed by wren_host.c's STOP_* enum. */
export const STOP_REASONS: Readonly<Record<number, WrenStopReason | undefined>> = {
  1: "breakpoint",
  2: "step",
  3: "pause",
  4: "error",
};

export type WrenDebugVariable = {
  name: string;
  /** Class name ("Num", "List", "Point"); "Class" when the value is a class. */
  type: string;
  /** Display text. Never produced by running Wren code (no toString). */
  value: string;
  /** How many children it expands into: list items, map entries or
   *  instance fields. 0 = not expandable. */
  children: number;
};

/** Where a value a debugger shows lives, so it can be expanded: a root, then
 *  child indexes (list item, map entry in iteration order, field). Valid
 *  only while the program stays stopped. */
export type WrenValueRef = {
  root:
    | { kind: "frame"; frame: number; index: number }
    | { kind: "global"; index: number }
    /** An evaluation's result, by the handle the evaluation returned. */
    | { kind: "result"; handle: number };
  path: readonly number[];
};

export type WrenEvaluation =
  | {
      ok: true;
      value: WrenDebugVariable;
      /** Expands the value (see WrenValueRef), or null when it has no children. */
      ref: WrenValueRef | null;
    }
  | { ok: false; kind: "compile" | "runtime"; message: string };

/** wrenSetFrameLine's result. */
export type WrenSetLineResult = "moved" | "not-stopped" | "no-statement" | "out-of-scope";
export const SET_LINE_RESULTS: readonly WrenSetLineResult[] = [
  "moved",
  "not-stopped",
  "no-statement",
  "out-of-scope",
];

/** A command the client sends to a stopped worker. */
export type DebugCommand =
  | { op: "evaluate"; frame: number; source: string; expression: boolean }
  | { op: "children"; ref: WrenValueRef }
  /** Set next statement, in the caller's numbering (the debug offset applies). */
  | { op: "setLine"; line: number }
  /** Interpret top-level code on the stopped thread (a hot swap's class). */
  | { op: "interpret"; source: string }
  /** wrenReplaceMethods on the stopped thread. */
  | { op: "replace"; target: string; source: string };

export type DebugReply =
  | { op: "evaluate"; result: WrenEvaluation }
  | { op: "children"; children: WrenDebugVariable[] }
  | { op: "setLine"; result: WrenSetLineResult }
  | { op: "interpret"; result: number }
  | { op: "replace"; code: number; detail: string };

// ── The mailbox: one message at a time, either direction ─────────────────
/** Mailbox size. A command or host-call reply larger than this fails. */
export const MAILBOX_BYTES = 1 << 20;
const HEADER = 8; // Int32 length, Int32 flags

/** Writes a message: its bytes and flags (1 = the host call failed). */
export function writeMailbox(mailbox: SharedArrayBuffer, bytes: Uint8Array, flags = 0): void {
  if (bytes.length > mailbox.byteLength - HEADER) {
    throw new Error("wren: debugger message too large");
  }
  const header = new Int32Array(mailbox, 0, 2);
  new Uint8Array(mailbox, HEADER, bytes.length).set(bytes);
  header[1] = flags;
  header[0] = bytes.length;
}

/** A copy of the message in the mailbox. */
export function readMailbox(mailbox: SharedArrayBuffer): { bytes: Uint8Array; flags: number } {
  const header = new Int32Array(mailbox, 0, 2);
  const length = Math.max(
    0,
    Math.min(checkedInvariant(header[0], "required header[0]"), mailbox.byteLength - HEADER),
  );
  return {
    bytes: new Uint8Array(mailbox, HEADER, length).slice(),
    flags: checkedInvariant(header[1], "required header[1]"),
  };
}

export function writeMailboxJSON(mailbox: SharedArrayBuffer, value: unknown): void {
  writeMailbox(mailbox, new TextEncoder().encode(JSON.stringify(value)));
}

export function readMailboxText(mailbox: SharedArrayBuffer): { text: string; flags: number } {
  const { bytes, flags } = readMailbox(mailbox);
  return { text: new TextDecoder().decode(bytes), flags };
}

/** A frame as the worker reports it: the compiled module and line. */
export type RawDebugFrame = {
  function: string;
  /** "" for Wren's built-in core module. */
  module: string;
  line: number;
  variables: WrenDebugVariable[];
};

export type RawDebugPause = {
  /** Native callback context captured before debugger evaluation or unwind. */
  context?: number;
  reason: WrenStopReason;
  /** Compiled line in module "main". */
  line: number;
  /** The error, for an "error" stop. */
  message?: string;
  frames: RawDebugFrame[];
  /** Top-level variables the caller's source declared. */
  globals: WrenDebugVariable[];
};

/** Writes a breakpoint set for the worker to pick up. */
export function writeBreakpoints(words: Int32Array, lines: readonly number[]): void {
  const unique = [...new Set(lines.filter((line) => Number.isInteger(line) && line > 0))];
  const kept = unique.slice(0, MAX_BREAKPOINTS);
  for (let i = 0; i < kept.length; i++)
    Atomics.store(words, LINES + i, checkedInvariant(kept[i], "required kept[i]"));
  Atomics.store(words, COUNT, kept.length);
  // The version is bumped last: a reader that copied a half-written set sees
  // a newer version on its next poll and copies again.
  Atomics.add(words, VERSION, 1);
}

/** Reads the current breakpoint set, or null if it has not changed. */
export function readBreakpoints(
  words: Int32Array,
  seen: number,
): { version: number; lines: number[] } | null {
  const version = Atomics.load(words, VERSION);
  if (version === seen) return null;
  const count = Math.min(Atomics.load(words, COUNT), MAX_BREAKPOINTS);
  const lines: number[] = [];
  for (let i = 0; i < count; i++) lines.push(Atomics.load(words, LINES + i));
  return { version, lines };
}
