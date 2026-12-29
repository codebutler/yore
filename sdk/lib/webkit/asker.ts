// Whose pages an app's web engine shows. A page can read what its address
// leads to, and the program that opened it can read the page: so the file
// system asks about a page's files as about the program's own. The engine asks
// for them later, from its own loop, and names no program.
import { callingProgram, forProgram } from "../../system/program/internal/calling.ts";
import type { Program } from "../../system/program/internal/program.ts";

export interface PageAsker {
  /** A page is opened now, by the program at work. */
  opened(): void;
  /** `answer`, given for the program whose pages these are. */
  answer<T>(answer: () => T): T;
}

/** Once a program that is not the app's own has opened a page, every answer is
 *  for it (the last one): the engine is one for all of the app's pages. */
export function createPageAsker(): PageAsker {
  let program: Program | null = null;
  return {
    opened() {
      program = callingProgram() ?? program;
    },
    answer: (answer) => (program ? forProgram(program, answer) : answer()),
  };
}
