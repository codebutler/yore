// The toolkit's heading type scale: the size a heading of each level is drawn
// at, in pixels, level 1 first. `Heading` takes its default size and weight
// from it, and MarkdownView's default document look (Help's) uses the same
// sizes, so a heading built in code and one written in Markdown match.

/** Heading sizes in pixels for levels 1 to 6. */
export const HEADING_SIZES = [28, 22, 18, 16, 14, 13] as const;

/** Every heading level is bold (faux bold in faces with no bold cut). */
export const HEADING_WEIGHT = "bold";

/** The size a heading of `level` (1 to 6) is drawn at. */
export function headingSize(level: 1 | 2 | 3 | 4 | 5 | 6): number {
  const size = HEADING_SIZES[level - 1];
  if (size === undefined) throw new RangeError(`Invalid heading level: ${String(level)}`);
  return size;
}
