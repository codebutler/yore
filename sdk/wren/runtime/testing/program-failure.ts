// A step of a driven program failed with the program's own error (a driver
// call, a fake clock's advance, a startup). Under Debug Test the program VM
// stopped at that error first and its sheet was shown; the failure carries
// that stop (`stop`) so the runner can tell the test VM's stop for this
// failure — the same error, seen again from the test — from any other stop,
// by identity rather than by comparing messages. Leaf module.

import type { RunPause } from "../runtime.ts";

export class ProgramFailure extends Error {
  /** The program's debugger stop at the error that caused this failure,
   *  when the program was debugged and stopped there; else null. */
  readonly stop: RunPause | null;

  constructor(message: string, stop: RunPause | null) {
    super(message);
    this.name = "ProgramFailure";
    this.stop = stop;
  }
}

/** The program was stopped (its signal aborted) before its boot gave an
 *  answer. A boot that had already failed for its own reason reports that
 *  reason instead, even when the signal aborts while it is being torn down. */
export class ProgramStopped extends Error {
  constructor() {
    super("the program was ended before it started");
    this.name = "ProgramStopped";
  }
}
