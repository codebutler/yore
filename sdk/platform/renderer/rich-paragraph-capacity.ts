// A rich paragraph keeps its full source in the editing owner. Each renderer
// supplies its own capacity: DOM is bounded by browser layout cost, while Skia
// also refuses paragraphs that exceed its native allocation, line geometry,
// or repeated-measurement budget. Both use the same excerpt and notice.
export const RICH_PARAGRAPH_EXCERPT = 256;

export function richParagraphOverCapacity(length: number, capacity: number): boolean {
  return length >= capacity;
}

export function richParagraphCapacityNotice(reason = "Paragraph too large to display"): string {
  return `${reason}. Showing an excerpt; hidden positions appear at its edge. Other paragraphs remain editable.`;
}
