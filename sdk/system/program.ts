// The running program, for the program itself: its name, its folder, and
// ending it. The Program handle is made by whatever runs the program (see
// program/internal/program.ts) and supplied to each call, never passed.

/**
 * The running program: the one making the call — a Wrench project, a Scribe
 * script, a droplet, a page's server code.
 *
 * @example
 * ```wren
 * import "system/program" for Program
 * System.print(Program.title() is String) //> true
 * ```
 *
 * @wren-service
 */

import { programSpec, type Program } from "./program/internal/program.ts";

export { Program } from "./program/internal/program.ts";

/**
 * The program's name: a project's, a script's, a droplet's.
 *
 * @example
 * ```wren
 * import "system/program" for Program
 * System.print("Running %(Program.title())")
 * ```
 */
export function title(program: Program): string {
  return programSpec(program).title;
}

/**
 * The folder the program lives in ("" when it has none).
 *
 * @example
 * ```wren
 * import "system/program" for Program
 * System.print(Program.path() is String) //> true
 * ```
 */
export function path(program: Program): string {
  return programSpec(program).path;
}

/**
 * Ends the program at once. A Wrench program's forms close without their
 * Unload handlers (VB's End); a script stops where it is.
 *
 * @example
 * ```wren
 * import "system/program" for Program
 * if (false) Program.end()
 * ```
 */
export function end(program: Program): void {
  programSpec(program).end();
}
