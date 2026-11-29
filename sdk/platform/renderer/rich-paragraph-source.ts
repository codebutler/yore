import { BLOCK_TAGS, buildOffsetMap } from "../text-offsets.ts";
import type { OffsetMap } from "../text-offsets.ts";
import type { RichTextTreeNode, RichTextTreePoint } from "./rich-text-contract.ts";
import { resolveRichTreePoint } from "./rich-text-selection.ts";

/** Source relation for one admitted inline paragraph subtree. This reuses the
 * document's offset vocabulary without adding a synthetic block-closing newline.
 * Block decomposition and styling belong to the document layout compiler. */
export class RichParagraphSource {
  readonly text: string;
  readonly hardBreaks: readonly number[];
  readonly #map: OffsetMap;
  readonly #paths = new WeakMap<RichTextTreeNode, readonly number[]>();
  readonly #container: RichTextTreeNode;
  readonly #mappedRoot: RichTextTreeNode;
  readonly #from: number;
  readonly #to: number;

  constructor(
    private readonly root: RichTextTreeNode,
    path: readonly number[],
    private readonly isEmbed: (node: RichTextTreeNode) => boolean,
    slice?: { readonly from: number; readonly to: number },
  ) {
    const paragraph = resolveRichTreePoint(root, { path, offset: 0 });
    if (paragraph.nodeType !== 1 && paragraph.nodeType !== 11)
      throw new Error("Rich paragraph source requires a container");
    if (isEmbed(paragraph)) throw new Error("An atomic object is not a paragraph");
    const from = slice?.from ?? 0,
      to = slice?.to ?? paragraph.childNodes.length;
    if (
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) ||
      from < 0 ||
      to < from ||
      to > paragraph.childNodes.length
    )
      throw new RangeError("Invalid rich paragraph child slice");
    this.#container = paragraph;
    this.#from = from;
    this.#to = to;
    // A read-only mapping view: children retain their admitted identities and
    // every returned point refers to the original parent, never this wrapper.
    this.#mappedRoot = { ...paragraph, childNodes: paragraph.childNodes.slice(from, to) };
    const breaks: RichTextTreeNode[] = [];
    const visit = (node: RichTextTreeNode, at: readonly number[], first: boolean): void => {
      this.#paths.set(node, Object.freeze([...at]));
      if (isEmbed(node)) return;
      if (!first && node.nodeType === 1 && BLOCK_TAGS.has(node.tagName ?? ""))
        throw new Error("Nested blocks require document layout decomposition");
      if (node.namespace === "http://www.w3.org/1999/xhtml" && node.tagName === "BR") {
        breaks.push(node);
        return;
      }
      node.childNodes.forEach((child, index) => {
        visit(child, [...at, index + (first ? from : 0)], false);
      });
    };
    visit(this.#mappedRoot, path, true);
    this.#map = buildOffsetMap(this.#mappedRoot, {
      isBlock: () => false,
      isEmbed: (node) => isEmbed(node as RichTextTreeNode),
    });
    this.text = this.#map.text;
    this.hardBreaks = Object.freeze(
      breaks.map((node) => {
        const span = this.#map.spanOf(node);
        if (!span) throw new Error("Rich paragraph hard break has no source span");
        return span.start;
      }),
    );
  }

  offset(point: RichTextTreePoint): number {
    const node = resolveRichTreePoint(this.root, point);
    if (node.nodeType === 8 || this.isEmbed(node) || node.tagName === "BR")
      throw new Error("Rich caret must be outside atomic or comment content");
    if (node === this.#container && (point.offset < this.#from || point.offset > this.#to))
      throw new Error("Rich caret is outside this paragraph");
    const offset =
      node === this.#container
        ? this.#map.offsetOf(this.#mappedRoot, point.offset - this.#from)
        : this.#map.offsetOf(node, point.offset);
    if (offset === null) throw new Error("Rich caret is outside this paragraph");
    return offset;
  }

  point(offset: number, affinity: -1 | 1 = 1): RichTextTreePoint {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > this.text.length)
      throw new RangeError("Rich source offset is outside this paragraph");
    const point = this.#map.pointAt(offset, affinity < 0 ? "end" : "start");
    const path = this.#paths.get(point.node as RichTextTreeNode);
    if (!path) throw new Error("Rich source boundary has no admitted tree path");
    return { path, offset: point.offset + (point.node === this.#mappedRoot ? this.#from : 0) };
  }
}
