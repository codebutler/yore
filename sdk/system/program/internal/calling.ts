// Which program the work under way is done for.
//
// Most of what a program asks of the desktop takes its Program as an argument.
// A file is reached through too many hands for that: a script's own read, a
// document it opens, an archive, a kept version, all end at one file system.
// So the host keeps the calling program with the work, across every wait in it,
// and the file system asks here.
//
// A browser cannot do that: it knows the program only until the call first
// waits (`callContextUntilWait`). A file system there asks as an operation is
// called, and a service that waits before it gets to a file takes the program
// along itself (`keepCaller`).
//
// Where nothing is bound, or a browser's work has waited, nobody knows who
// asks, and that is not the desktop.
import type { Program } from "./program.ts";

/** Keeps a value with the work a call starts, across its awaits, timers and
 *  callbacks (Bun's AsyncLocalStorage). */
export interface CallingContext {
  run<T>(program: Program | null, call: () => T): T;
  current(): Program | null;
  /** It forgets the program once the call waits. */
  readonly untilWait?: boolean;
}

/** Knows the program while the call it made runs, and not after its first
 *  wait: all that a browser can tell. */
export function callContextUntilWait(): CallingContext {
  let at: Program | null = null;
  return {
    untilWait: true,
    run(program, call) {
      const before = at;
      at = program;
      try {
        return call();
      } finally {
        at = before;
      }
    },
    current: () => at,
  };
}

let context: CallingContext | null = null;

export function bindCallingContext(next: CallingContext): () => void {
  if (context) throw new Error("The calling context is already bound");
  context = next;
  return () => {
    if (context === next) context = null;
  };
}

/** `call`, done for `program`. */
export function forProgram<T>(program: Program, call: () => T): T {
  return context ? context.run(program, call) : call();
}

/** `call`, done by the desktop itself: what a dialog shows and reads while the
 *  user is in it is the user's doing, whoever opened it. */
export function forDesktop<T>(call: () => T): T {
  return context?.current() ? context.run(null, call) : call();
}

/** The program the work under way is done for; null for the desktop's own, and
 *  where that is not known. */
export function callingProgram(): Program | null {
  return context?.current() ?? null;
}

/** Who the work under way is done for: a program, `null` for the desktop, and
 *  `undefined` where that is not known: no context is bound, or it is one that
 *  forgets. */
export function caller(): Program | null | undefined {
  return context?.current() ?? (context && !context.untilWait ? null : undefined);
}

/** Runs calls for the program at work now, however long the work has waited by
 *  then. Taken before the first wait. */
export function keepCaller(): <T>(call: () => T) => T {
  const program = callingProgram();
  return (call) => (program ? forProgram(program, call) : call());
}
