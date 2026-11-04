// The running program's terminal: its command-line arguments, its line
// input and its output, for a program that runs as a command. The terminal
// is the program's own, supplied by whatever runs it (ProgramSpec.terminal,
// program/internal/program.ts): a made terminal app's Terminal tab or shell
// pipe, the Wrench IDE's run, the test runner's fake terminal.

/**
 * The terminal a command-line program runs in: the arguments it was opened
 * with, a line of input at a time, and output. A Wrench project whose App
 * Type is Terminal (Project Properties ▸ App) has one; any other program
 * has none, and every member aborts with `NO_TERMINAL`.
 *
 * @example
 * ```wren
 * import "system/terminal" for Terminal
 * if (false) {
 *   Terminal.write("Your name? ")
 *   var name = Terminal.readLine()
 *   System.print("Hello, %(name)!")
 * }
 * ```
 *
 * @wren-service
 */

import { programSpec, type Program, type ProgramTerminal } from "./program/internal/program.ts";
import { YoreError } from "../std/errors.ts";

/** The calling program's terminal, or the error that says it has none. */
function terminalOf(program: Program): ProgramTerminal {
  const terminal = programSpec(program).terminal;
  if (!terminal)
    throw new YoreError(
      "This program has no terminal: only a terminal app has one (Project Properties ▸ App ▸ Type).",
      "NO_TERMINAL",
    );
  return terminal;
}

/**
 * The arguments after the program's name on the command line that opened it (none when it was opened from the desktop).
 *
 * @example
 * ```wren
 * import "system/terminal" for Terminal
 * if (false) {
 *   var args = Terminal.args()
 *   if (args.count > 0) System.print("Hello, %(args[0])!")
 * }
 * ```
 */
export function args(program: Program): string[] {
  return [...terminalOf(program).args()];
}

/** Each terminal's last read in line (`readLine`): the next one starts once
 *  it has its answer. */
const reads = new WeakMap<ProgramTerminal, Promise<void>>();

/**
 * Waits for the next line typed into the terminal and returns it without its line break; null at the end of the input.
 *
 * Reads are answered in the order they were asked: a timer's block that
 * reads while another read waits gets the line after that one's.
 *
 * @example
 * ```wren
 * import "system/terminal" for Terminal
 * if (false) {
 *   var line = Terminal.readLine()
 *   while (line != null) {
 *     System.print(line.count)
 *     line = Terminal.readLine()
 *   }
 * }
 * ```
 */
export async function readLine(program: Program): Promise<string | null> {
  const terminal = terminalOf(program);
  // One read at a time, in the order asked: a block that runs while a read
  // waits (a timer's, inside the waiting call) may read too, and gets the
  // line after the one the earlier read is waiting for.
  const before = reads.get(terminal) ?? Promise.resolve();
  const mine = before.then(() => terminal.readLine());
  reads.set(
    terminal,
    mine.then(
      () => {},
      () => {},
    ),
  );
  return mine;
}

/**
 * Writes a value's text to the terminal, without a line break (`System.print` adds one).
 *
 * @example
 * ```wren
 * import "system/terminal" for Terminal
 * if (false) Terminal.write("> ")
 * ```
 *
 * @wren-text text
 */
export function write(program: Program, text: string): void {
  terminalOf(program).write(text);
}
