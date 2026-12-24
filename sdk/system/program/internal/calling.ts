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
// asks, and that is not the desktop. What must stay closed is closed then while
// a program from elsewhere runs (`strangersRun`); a service that opens it says
// that it is the desktop at work (`byDesktop`).
import { provideWorkOrigin } from "../../../platform/work-origin.ts";
import type { Program } from "./program.ts";

/** Keeps a value with the work a call starts, across its awaits, timers and
 *  callbacks (Bun's AsyncLocalStorage). */
export interface CallingContext {
  run<T>(program: Program | null, call: () => T): T;
  /** Null for the desktop's own work, undefined where it is not known. */
  current(): Program | null | undefined;
}

/** Knows the program while the call it made runs, and not after its first
 *  wait: all that a browser can tell. */
export function callContextUntilWait(): CallingContext {
  let at: Program | null | undefined;
  return {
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
  const release = provideWorkOrigin(keepCaller);
  return () => {
    if (context !== next) return;
    context = null;
    release();
  };
}

/** `call`, done for `program`. */
export function forProgram<T>(program: Program, call: () => T): T {
  return context ? context.run(program, call) : call();
}

/** `call`, done by the desktop itself: what a dialog shows and reads while the
 *  user is in it is the user's doing, whoever opened it. */
export function forDesktop<T>(call: () => T): T {
  return !context || context.current() === null ? call() : context.run(null, call);
}

/** `work`, done by the desktop itself whenever it is called: how a service
 *  opens what it keeps from programs. */
export const byDesktop =
  <Args extends unknown[], Result>(work: (...args: Args) => Result) =>
  (...args: Args): Result =>
    forDesktop(() => work(...args));

/** The program the work under way is done for; null for the desktop's own, and
 *  where that is not known. */
export function callingProgram(): Program | null {
  return context?.current() ?? null;
}

/** Who the work under way is done for: a program, `null` for the desktop, and
 *  `undefined` where that is not known: no context is bound, or it is one that
 *  forgets. */
export function caller(): Program | null | undefined {
  return context?.current();
}

/** Runs calls for whoever is at work now, however long the work has waited by
 *  then. Taken before the first wait. */
export function keepCaller(): <T>(call: () => T) => T {
  const who = caller();
  return (call) => (context && who !== undefined ? context.run(who, call) : call());
}

// Whether programs that did not come with Yore run: here, and in the threads
// this one works for (an app's worker says so of its own).
let strangers = 0;
const hearers = new Set<(run: boolean) => void>();

export const strangersRun = (): boolean => strangers > 0;

/** Tells `hear` as the first one starts and the last one ends. */
export function onStrangers(hear: (run: boolean) => void): () => void {
  hearers.add(hear);
  return () => {
    hearers.delete(hear);
  };
}

/** One place where programs run says here whether there is one from elsewhere. */
export function strangersAtWork(): (run: boolean) => void {
  let here = false;
  return (run) => {
    if (run === here) return;
    here = run;
    const before = strangersRun();
    strangers += run ? 1 : -1;
    if (strangersRun() !== before) for (const hear of hearers) hear(run);
  };
}
