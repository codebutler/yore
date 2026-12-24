// Which program the work under way is done for.
//
// Most of what a program asks of the desktop takes its Program as an argument.
// A file is reached through too many hands for that: a script's own read, a
// document it opens, an archive, a kept version, all end at one file system.
// Where files are the computer's own, the host keeps the calling program with
// the work, across every wait in it, and the file system asks here.
//
// In a browser nothing is bound: the files there are Yore's own, and none of
// them starts a program or holds a key of the computer's. Anywhere else nothing
// bound is no answer: nobody knows then who asks, which is not the desktop.
import type { Program } from "./program.ts";

/** Keeps a value with the work a call starts, across its awaits, timers and
 *  callbacks (Bun's AsyncLocalStorage). */
export interface CallingContext {
  run<T>(program: Program | null, call: () => T): T;
  current(): Program | null;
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
 *  where no context is bound. */
export function callingProgram(): Program | null {
  return context?.current() ?? null;
}

/** Who the work under way is done for: a program, `null` for the desktop, and
 *  `undefined` where that is not known, since no context is bound. */
export function caller(): Program | null | undefined {
  return context ? context.current() : undefined;
}
