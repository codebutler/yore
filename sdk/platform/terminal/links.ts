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
    for (let column = 0; column < lines[row].length; column++) {
      const cell = lines[row][column];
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
    for (const [open, close] of [
      ["(", ")"],
      ["[", "]"],
      ["{", "}"],
    ])
      while (uri.endsWith(close) && uri.split(close).length > uri.split(open).length)
        uri = uri.slice(0, -1);
    const start = match.index!,
      end = start + uri.length;
    for (const p of positions) {
      if (p.end <= start || p.start >= end) continue;
      const cell = lines[p.row][p.column];
      if (cell.link) continue; // An explicit OSC 8 target wins.
      let line = edited.get(p.row);
      if (!line) {
        line = [...lines[p.row]];
        edited.set(p.row, line);
        lines[p.row] = line;
      }
      line[p.column] = { ...cell, link: uri };
    }
  }
  return found;
}
