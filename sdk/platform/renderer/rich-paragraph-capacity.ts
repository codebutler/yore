// A rich paragraph keeps its full source in the editing owner. Both renderers
// bound only its presentation once a single paragraph approaches the native
// text raster allocation (2,097,152 UTF-16 units, with 65,536 reserved for
// styled context). The excerpt is deliberately short enough for either host.
export const RICH_PARAGRAPH_CAPACITY = 2_031_616;
export const RICH_PARAGRAPH_EXCERPT = 256;

export function richParagraphOverCapacity(length: number): boolean {
  return length >= RICH_PARAGRAPH_CAPACITY;
}

export function richParagraphCapacityNotice(reason = "Paragraph too large to display"): string {
  return `${reason}. Showing an excerpt; other paragraphs remain editable.`;
}
