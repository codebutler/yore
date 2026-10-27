// Renderers supply their own allocation/geometry limits. Only the visible
// excerpt policy is shared; the editing owner always retains the full source.
export const RICH_PARAGRAPH_EXCERPT = 256;

export function richParagraphCapacityNotice(reason = "Paragraph too large to display"): string {
  return `${reason}. Showing an excerpt; other paragraphs remain editable.`;
}
