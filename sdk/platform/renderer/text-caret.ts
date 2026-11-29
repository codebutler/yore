import type { Rect } from "./types.ts";

export type TextCaretStyle = "block" | "bar" | "underline";
export const DEFAULT_TEXT_CARET_STYLE: TextCaretStyle = "block";

export function parseTextCaretStyle(value: string | null | undefined): TextCaretStyle {
  return value === "bar" || value === "underline" ? value : DEFAULT_TEXT_CARET_STYLE;
}

/** Paint geometry only: insertion, selection, and IME anchors keep their thin caret. */
export function textCaretRect(
  caret: Pick<Rect, "left" | "top" | "height">,
  style: TextCaretStyle,
  cellWidth: number,
  fontSize: number = caret.height,
): Rect {
  const width = style === "bar" ? 1 : Math.max(1, cellWidth);
  // Line leading belongs to layout, not to the painted character cell. In a
  // compact input the full strut can reach past the inset focus frame.
  const cellHeight = Math.min(caret.height, fontSize);
  const height = style === "underline" ? Math.min(2, cellHeight) : cellHeight;
  const top = caret.top + (caret.height - cellHeight) / 2 + cellHeight - height;
  return {
    left: caret.left,
    top,
    right: caret.left + width,
    bottom: top + height,
    width,
    height,
  };
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The character covered by a block; a trailing insertion point covers one space. */
export function textCaretCharacter(text: string, offset: number): string {
  const character = graphemes.segment(text.slice(offset))[Symbol.iterator]().next().value?.segment;
  return !character || /[\r\n\t]/.test(character) ? " " : character;
}
