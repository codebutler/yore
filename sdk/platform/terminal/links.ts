import type { TerminalCell } from "./grid.ts";

/** Bare links and OSC 8 share the cell URI contract. Soft wraps do not break a URL. */
export function terminalLinks(
  lines: (readonly TerminalCell[])[],
  wrapped: (row: number) => boolean,
) {
  if (!lines.some((line) => line.some((cell) => cell.text.includes(":")))) return false;
  let text = "";
  const positions: { row: number; column: number; start: number; end: number }[] = [];
  for (let row = 0; row < lines.length; row++) {
    if (row && !wrapped(row)) text += "\n";
    const line = lines[row];
    if (!line) continue;
    for (let column = 0; column < line.length; column++) {
      const cell = line[column];
      if (!cell) continue;
      if (!cell.width) continue;
      const start = text.length;
      text += cell.text;
      positions.push({ row, column, start, end: text.length });
    }
  }
  let found = false;
  const edited = new Map<number, TerminalCell[]>();
  for (const match of text.matchAll(/(?:https?|ftp):\/\/[^\s<>"']+/gu)) {
    found = true;
    let uri = match[0].replace(/[.,;:!?]+$/u, "");
    const delimiters: readonly (readonly [string, string])[] = [
      ["(", ")"],
      ["[", "]"],
      ["{", "}"],
    ];
    for (const [open, close] of delimiters)
      while (uri.endsWith(close) && uri.split(close).length > uri.split(open).length)
        uri = uri.slice(0, -1);
    const start = match.index!,
      end = start + uri.length;
    for (const p of positions) {
      if (p.end <= start || p.start >= end) continue;
      const sourceLine = lines[p.row];
      const cell = sourceLine?.[p.column];
      if (!sourceLine || !cell) continue;
      if (cell.link) continue; // An explicit OSC 8 target wins.
      let line = edited.get(p.row);
      if (!line) {
        line = [...sourceLine];
        edited.set(p.row, line);
        lines[p.row] = line;
      }
      line[p.column] = { ...cell, link: uri };
    }
  }
  return found;
}
