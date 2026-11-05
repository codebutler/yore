import type { TerminalGrid } from "./grid.ts";

/** One ordering and cell style interpretation for every painter. */
export function terminalRuns(grid: TerminalGrid, rows?: ReadonlySet<number>) {
  const runs: {
    row: number;
    column: number;
    width: number;
    text: string;
    foreground: number;
    background: number;
    bold: boolean;
    italic: boolean;
    underline: boolean;
    strike: boolean;
    faint: boolean;
    paintBackground: boolean;
  }[] = [];
  const selection = grid.selection;
  const offset = (p: { row: number; column: number }) => p.row * grid.cols + p.column;
  const lo = selection ? Math.min(offset(selection.anchor), offset(selection.focus)) : -1;
  const hi = selection ? Math.max(offset(selection.anchor), offset(selection.focus)) : -1;
  for (let row = 0; row < grid.lines.length; row++) {
    if (rows && !rows.has(row)) continue;
    const line = grid.lines[row];
    if (!line) continue;
    for (let column = 0; column < line.length; column++) {
      const c = line[column];
      if (!c) continue;
      if (!c.width) continue;
      const selected =
        (grid.top + row) * grid.cols + column >= lo && (grid.top + row) * grid.cols + column < hi;
      let foreground = c.foreground,
        background = c.background;
      if (c.flags & 16) [foreground, background] = [background, foreground];
      if (selected) {
        background = grid.selectionBackground;
        foreground = grid.foreground;
      }
      runs.push({
        row,
        column,
        width: c.width,
        text: c.flags & 32 || c.image ? "" : c.text,
        foreground,
        background,
        paintBackground: selected || !(c.flags & 16 ? c.foregroundDefault : c.backgroundDefault),
        bold: !!(c.flags & 1),
        italic: !!(c.flags & 2),
        underline: !!(c.flags & 4),
        strike: !!(c.flags & 8),
        faint: !!(c.flags & 128),
      });
    }
  }
  return runs;
}
export const terminalHex = (rgb: number) => "#" + rgb.toString(16).padStart(6, "0");

/** Preserve the styled grapheme under an opaque block cursor, including wide cells. */
export function terminalCursorRun(grid: TerminalGrid, runs: ReturnType<typeof terminalRuns>) {
  const c = grid.cursor;
  const run = runs.find(
    (r) => r.row === c.row && r.column <= c.column && c.column < r.column + r.width,
  );
  if (!run) return null;
  return {
    ...run,
    foreground: run.background === grid.cursorColor ? grid.cursorColor ^ 0xffffff : run.background,
    faint: false,
  };
}
