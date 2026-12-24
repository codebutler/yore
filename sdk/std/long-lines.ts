// What an editor that lays a line out whole can hold: a line of millions of
// characters would use up the memory.

import { TAB_SIZE } from "./tabs.ts";

/** A shorter line costs too little to count. */
export const LONG_LINE_UNITS = 16 * 1024;
/** What an editor may have laid out at once: the lines in view, and those it
 *  keeps from scrolling. */
const LINES_LAID_OUT = 128;
/** Characters laid out for the longest lines together. A line is laid out
 *  whole, and that takes 150 to 190 bytes a character (measured in CanvasKit),
 *  twice over while it is edited. */
export const LONG_LINES_LIMIT_UNITS = 2 * 1024 * 1024;

/** The most a text of `length` can take when laid out: each character may be a
 *  tab, which is drawn as spaces. */
export const mostLaidOut = (length: number): number => length * TAB_SIZE;

function laidOut(line: string): number {
  let tabs = 0;
  for (let at = line.indexOf("\t"); at >= 0; at = line.indexOf("\t", at + 1)) tabs++;
  return line.length + tabs * (TAB_SIZE - 1);
}

/** Characters laid out for the longest lines of `text` together; 0 for a text
 *  too short to matter. */
export function longLineUnits(text: string): number {
  if (mostLaidOut(text.length) <= LONG_LINES_LIMIT_UNITS) return 0;
  const long: number[] = [];
  for (let from = 0; from <= text.length; ) {
    const newline = text.indexOf("\n", from);
    const to = newline < 0 ? text.length : newline;
    // A lone CR ends a line too.
    if (mostLaidOut(to - from) >= LONG_LINE_UNITS)
      for (const line of text.slice(from, to).split("\r")) {
        const units = laidOut(line);
        if (units >= LONG_LINE_UNITS) long.push(units);
      }
    from = to + 1;
  }
  long.sort((a, b) => b - a);
  return long.slice(0, LINES_LAID_OUT).reduce((sum, length) => sum + length, 0);
}

/** Whether the lines of `text` can be laid out without using up the memory. A
 *  large file of ordinary lines can: only what shows is laid out. */
export function linesFit(text: string): boolean {
  return longLineUnits(text) <= LONG_LINES_LIMIT_UNITS;
}
