// The shared-memory control block between a worker VM and its client: the
// debugger (Wrench W2) and the watchdog (W3). Leaf module: no wasm, no DOM.
//
// A stopped VM blocks its worker thread inside the line hook
// (`Atomics.wait`), and a runaway one never returns to its event loop, so
// neither can receive messages. Everything the client sends while the
// program runs or is stopped therefore goes through this block: resume
// commands, pause requests, breakpoint edits and the watchdog's End. The
// worker sends each stop to the client as an ordinary message.

/** Int32 word indices. */
export const RESUME = 0; // 0 while stopped; the client stores a RESUME_CODES value
export const PAUSE = 1; // 1 = stop at the next line of the caller's source
export const VERSION = 2; // bumped after every breakpoint edit
export const ABORT = 3; // 1 = abort the running interpret (watchdog End)
export const COUNT = 4; // number of breakpoint lines that follow
export const LINES = 5; // first breakpoint line (user numbering)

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

export type WrenDebugAction = keyof typeof RESUME_CODES;
export type WrenStopReason = "breakpoint" | "step" | "pause";

/** Stop reasons, keyed by wren_host.c's STOP_* enum. */
export const STOP_REASONS: Readonly<Record<number, WrenStopReason | undefined>> = {
  1: "breakpoint",
  2: "step",
  3: "pause",
};

export type WrenDebugVariable = {
  name: string;
  /** Class name ("Num", "List", "Point"); "Class" when the value is a class. */
  type: string;
  /** Display text. Never produced by running Wren code (no toString). */
  value: string;
};

/** A frame as the worker reports it: the compiled module and line. */
export type RawDebugFrame = {
  function: string;
  /** "" for Wren's built-in core module. */
  module: string;
  line: number;
  variables: WrenDebugVariable[];
};

export type RawDebugPause = {
  reason: WrenStopReason;
  /** Compiled line in module "main". */
  line: number;
  frames: RawDebugFrame[];
  /** Top-level variables the caller's source declared. */
  globals: WrenDebugVariable[];
};

/** Writes a breakpoint set for the worker to pick up. */
export function writeBreakpoints(words: Int32Array, lines: readonly number[]): void {
  const unique = [...new Set(lines.filter((line) => Number.isInteger(line) && line > 0))];
  const kept = unique.slice(0, MAX_BREAKPOINTS);
  for (let i = 0; i < kept.length; i++) Atomics.store(words, LINES + i, kept[i]!);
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
