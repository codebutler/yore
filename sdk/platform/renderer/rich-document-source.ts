import type { RichBlockFlow } from "./rich-block-flow.ts";
import type { RichTextTreeNode, RichTextTreePoint } from "./rich-text-contract.ts";
import { resolveRichTreePoint } from "./rich-text-selection.ts";

type Paragraph = Extract<RichBlockFlow, { kind: "paragraph" }>;
/** Paragraph-local UTF-16 position; an empty paragraph still has its own block. */
export interface RichParagraphPosition {
  readonly block: number;
  readonly offset: number;
}

function requiredAt<T>(items: readonly T[], index: number, label: string): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`${label} ${String(index)} is missing`);
  return item;
}

// Container offsets are child boundaries, not character offsets. In particular,
// a boundary before a block sorts before every position inside that block.
export function compareRichTreePoints(a: RichTextTreePoint, b: RichTextTreePoint): number {
  let common = 0;
  while (common < a.path.length && common < b.path.length && a.path[common] === b.path[common])
    common++;
  if (common === a.path.length && common === b.path.length) return Math.sign(a.offset - b.offset);
  if (common === a.path.length)
    return a.offset <= requiredAt(b.path, common, "Rich tree path") ? -1 : 1;
  if (common === b.path.length)
    return b.offset <= requiredAt(a.path, common, "Rich tree path") ? 1 : -1;
  return Math.sign(
    requiredAt(a.path, common, "Rich tree path") - requiredAt(b.path, common, "Rich tree path"),
  );
}

/** Read-only index over the existing paragraph sources. It never reserializes
 * or edits the worker's tree, and empty paragraphs retain their structural
 * identity even when the document's flat offset space gives them the same offset. */
export class RichDocumentSource {
  readonly paragraphs: readonly Paragraph[];
  readonly #root: RichTextTreeNode;
  readonly #bounds: readonly { start: RichTextTreePoint; end: RichTextTreePoint }[];

  constructor(
    flow: RichBlockFlow,
    private readonly isEmbed: (node: RichTextTreeNode) => boolean,
  ) {
    if (flow.kind !== "block" || flow.node.nodeType !== 11)
      throw new Error("Rich document source requires the fragment's block flow");
    this.#root = flow.node;
    const paragraphs: Paragraph[] = [];
    const visit = (item: RichBlockFlow): void => {
      if (item.kind === "paragraph") paragraphs.push(item);
      else item.children.forEach(visit);
    };
    visit(flow);
    if (!paragraphs.length) throw new Error("Rich document source requires an empty paragraph");
    this.paragraphs = Object.freeze(paragraphs);
    this.#bounds = paragraphs.map(({ path, from, to }) => ({
      start: { path, offset: from },
      end: { path, offset: to },
    }));
  }

  #check(point: RichTextTreePoint): void {
    const node = resolveRichTreePoint(this.#root, point);
    if (node.nodeType === 8) throw new Error("Rich caret must be outside comment content");
    let ancestor = this.#root;
    for (let depth = 0; ; depth++) {
      if (this.isEmbed(ancestor) || ancestor.tagName === "BR")
        throw new Error("Rich caret must be outside atomic content");
      if (depth === point.path.length) break;
      ancestor = requiredAt(
        ancestor.childNodes,
        requiredAt(point.path, depth, "Rich tree path"),
        "Rich tree child",
      );
    }
  }

  compare(a: RichTextTreePoint, b: RichTextTreePoint): number {
    this.#check(a);
    this.#check(b);
    return compareRichTreePoints(a, b);
  }

  /** A boundary already inside a paragraph stays there. Between block subtrees,
   * affinity chooses the preceding end or following start. Document outer
   * boundaries clamp to the first/last paragraph, including empty ones. */
  position(point: RichTextTreePoint, affinity: -1 | 1 = 1): RichParagraphPosition {
    this.#check(point);
    let low = 0,
      high = this.#bounds.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (
        compareRichTreePoints(
          requiredAt(this.#bounds, middle, "Paragraph boundary").start,
          point,
        ) <= 0
      )
        low = middle + 1;
      else high = middle;
    }
    const before = low - 1;
    if (
      before >= 0 &&
      compareRichTreePoints(point, requiredAt(this.#bounds, before, "Paragraph boundary").end) <= 0
    )
      return {
        block: before,
        offset: requiredAt(this.paragraphs, before, "Paragraph").source.offset(point),
      };
    if (affinity > 0 && low < this.paragraphs.length) return { block: low, offset: 0 };
    if (before < 0) return { block: 0, offset: 0 };
    return {
      block: before,
      offset: requiredAt(this.paragraphs, before, "Paragraph").source.text.length,
    };
  }

  point(position: RichParagraphPosition, affinity: -1 | 1 = 1): RichTextTreePoint {
    const paragraph = Number.isInteger(position.block)
      ? this.paragraphs[position.block]
      : undefined;
    if (!paragraph) throw new RangeError("Rich paragraph position is outside the document");
    return paragraph.source.point(position.offset, affinity);
  }
}
