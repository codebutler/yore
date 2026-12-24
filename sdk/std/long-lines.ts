// What an editor that lays a line out whole can hold, and still be typed in: a
// line of millions of characters would use up the memory, and each key there
// would take seconds.

import { TAB_SIZE } from "./tabs.ts";

/** A shorter line costs too little to count. */
export const LONG_LINE_UNITS = 16 * 1024;
/** What an editor may have laid out at once: the lines in view, and those it
 *  keeps from scrolling. */
const LINES_LAID_OUT = 128;
/** Characters of one line. Each key lays its line out again, whole: 0.1 s for a
 *  line this long on a fast computer, some 0.8 s on a slow one. */
export const LONG_LINE_LIMIT_UNITS = 256 * 1024;
/** Characters of the longest lines together, which may all be laid out at
 *  once: Text took 0.8 to 0.9 GB with this many in one line. */
export const LONG_LINES_LIMIT_UNITS = 1024 * 1024;

/** The most a text of `length` can take when laid out: each character may be a
 *  tab, which is drawn as spaces. */
export const mostLaidOut = (length: number): number => length * TAB_SIZE;

function laidOut(line: string): number {
  let tabs = 0;
  for (let at = line.indexOf("\t"); at >= 0; at = line.indexOf("\t", at + 1)) tabs++;
  return line.length + tabs * (TAB_SIZE - 1);
}

/** The long lines of a text, in characters laid out; both 0 for a text too
 *  short to matter. */
interface LongLines {
  /** Past the limit of one line, in all lines. */
  readonly past: number;
  /** In the longest lines together. */
  readonly together: number;
}

function longLines(text: string): LongLines {
  if (mostLaidOut(text.length) <= LONG_LINE_LIMIT_UNITS) return { past: 0, together: 0 };
  let past = 0;
  const long: number[] = [];
  for (let from = 0; from <= text.length; ) {
    const newline = text.indexOf("\n", from);
    const to = newline < 0 ? text.length : newline;
    // A lone CR ends a line too.
    if (mostLaidOut(to - from) >= LONG_LINE_UNITS)
      for (const line of text.slice(from, to).split("\r")) {
        const units = laidOut(line);
        past += Math.max(0, units - LONG_LINE_LIMIT_UNITS);
        if (units >= LONG_LINE_UNITS) long.push(units);
      }
    from = to + 1;
  }
  long.sort((a, b) => b - a);
  const together = long.slice(0, LINES_LAID_OUT).reduce((sum, length) => sum + length, 0);
  return { past, together };
}

const fit = ({ past, together }: LongLines): boolean =>
  past === 0 && together <= LONG_LINES_LIMIT_UNITS;

/** Whether the lines of `text` can be laid out, and typed in, on any computer. A
 *  large file of ordinary lines can: only what shows is laid out. */
export function linesFit(text: string): boolean {
  return fit(longLines(text));
}

/** Whether a change from `before` to `after` makes lines too long, or those that
 *  are too long already longer still. Such lines can always be made shorter. */
export function linesOutgrow(before: string, after: string): boolean {
  const to = longLines(after);
  if (fit(to)) return false;
  const from = longLines(before);
  return (
    to.past > from.past || (to.together > LONG_LINES_LIMIT_UNITS && to.together > from.together)
  );
}
