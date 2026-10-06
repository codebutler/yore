interface SelectionRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Selection includes line separators, which have no glyph extent. Extend
 * those rows to the viewport edge and union touching pieces so translucent
 * selection paint is applied once even across styled text runs. */
export function editorSelectionRects(
  text: string,
  anchor: number,
  focus: number,
  glyphs: readonly SelectionRect[],
  caret: (offset: number) => SelectionRect,
  right: number,
  hidden: (offset: number) => boolean,
  lineHeight?: number,
): SelectionRect[] {
  const from = Math.min(anchor, focus),
    to = Math.max(anchor, focus);
  if (from === to) return [];
  const rects: SelectionRect[] = glyphs.map((rect) => ({
    left: rect.left,
    top: rect.top - ((lineHeight ?? rect.height) - rect.height) / 2,
    width: rect.width,
    height: lineHeight ?? rect.height,
  }));
  for (let at = text.indexOf("\n", from); at >= 0 && at < to; at = text.indexOf("\n", at + 1)) {
    if (hidden(at)) continue;
    // Use the LF position even for CRLF. DOM ranges around CR can span both
    // sides of an empty row; LF identifies the actual terminating row.
    const end = caret(at);
    const height = lineHeight ?? end.height;
    rects.push({
      left: end.left,
      top: end.top - (height - end.height) / 2,
      width: Math.max(0, right - end.left),
      height,
    });
  }
  rects.sort((a, b) => a.top - b.top || a.left - b.left);
  const result: SelectionRect[] = [];
  for (const rect of rects) {
    if (rect.width <= 0 || rect.height <= 0) continue;
    const previous = result.at(-1);
    if (
      previous &&
      Math.abs(previous.top - rect.top) < 0.5 &&
      Math.abs(previous.height - rect.height) < 0.5 &&
      rect.left <= previous.left + previous.width + 0.5
    ) {
      result[result.length - 1] = {
        ...previous,
        width: Math.max(previous.left + previous.width, rect.left + rect.width) - previous.left,
      };
    } else result.push(rect);
  }
  return result;
}
