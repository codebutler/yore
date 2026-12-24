import type { EditingSelection } from "./editing-session-contract.ts";
import { TAB_SIZE } from "../../std/tabs.ts";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const nextColumn = (column: number, text: string) =>
  text === "\t" ? column + TAB_SIZE - (column % TAB_SIZE) : column + 1;
const lineStart = (text: string, offset: number) =>
  offset === 0 ? 0 : text.lastIndexOf("\n", offset - 1) + 1;

/** Logical columns match the previous rectangle gesture: tabs use tab stops,
 * grapheme clusters occupy one column, and short lines stop at their end. */
export function editorColumn(text: string, offset: number): number {
  let column = 0;
  for (const { segment } of graphemes.segment(text.slice(lineStart(text, offset), offset)))
    column = nextColumn(column, segment);
  return column;
}

export function editorRectangle(
  text: string,
  anchor: number,
  head: number,
  anchorColumn = editorColumn(text, anchor),
  extraColumns = 0,
): EditingSelection[] {
  const headColumn = editorColumn(text, head) + extraColumns;
  const from = lineStart(text, Math.min(anchor, head));
  const last = lineStart(text, Math.max(anchor, head));
  const ranges: EditingSelection[] = [];
  for (let start = from; start <= last; ) {
    const newline = text.indexOf("\n", start);
    const end =
      newline < 0
        ? text.length
        : newline > start && text[newline - 1] === "\r"
          ? newline - 1
          : newline;
    const line = text.slice(start, end);
    const at = (target: number) => {
      let column = 0;
      for (const { segment, index } of graphemes.segment(line)) {
        if (column >= target) return start + index;
        column = nextColumn(column, segment);
      }
      return end;
    };
    ranges.push({ anchor: at(anchorColumn), focus: at(headColumn) });
    if (newline < 0) break;
    start = newline + 1;
  }
  return ranges;
}
