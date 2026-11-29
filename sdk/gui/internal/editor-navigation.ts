import { itemAt } from "../../std/array.ts";
/** Go-to-line syntax uses a one-based line and an optional zero-based column,
 * matching the existing editor command. Relative values start at the caret's
 * line; percentages address the current document's line count. */
export function editorLineDestination(
  value: string,
  currentLine: number,
  lineCount: number,
): { line: number; column: number } | null {
  const parts = /^([+-]?)([0-9]*)(?::([0-9]+))?(%)?$/.exec(value);
  if (!parts) return null;
  const [, sign, digits, , percent] = parts;
  const column = itemAt(parts, 3);
  let line = currentLine;
  if (digits) {
    let distance = Number(digits);
    if (percent) distance = (distance / 100) * lineCount;
    line = sign ? currentLine + (sign === "-" ? -distance : distance) : distance;
    if (percent) line = Math.round(line);
  }
  return {
    line: Math.max(1, Math.min(lineCount, line)),
    column: Number(column ?? 0),
  };
}
