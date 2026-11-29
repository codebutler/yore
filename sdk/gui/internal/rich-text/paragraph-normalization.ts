import { splitRichInlineLines } from "./inline-lines.ts";
import { BLOCK_TAGS, buildOffsetMap, type OffsetMapOpts } from "../../../platform/text-offsets.ts";
import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import type { RichTextTreeSelection } from "../../../platform/renderer/rich-text-contract.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";
import { richTreePoint } from "./selection.ts";

function requiredAt<T>(items: readonly T[], index: number, label: string): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`${label} ${String(index)} is missing`);
  return item;
}

/** Wrap selected inline runs in paragraph containers, retaining endpoint node
 * identity through the rewrite. Never wrap list/table structural children. */
export function normalizeRichParagraphs(
  root: RichHtmlNode,
  selection: RichTextTreeSelection,
  from: number,
  to: number,
  options: OffsetMapOpts = {},
  targetTag?: string,
) {
  const split = splitRichInlineLines(root, selection, from, to, options, targetTag);
  root = split.root;
  selection = split.selection;
  const map = buildOffsetMap(root, options);
  const points = [selection.anchor, selection.focus].map((point) => ({
    node: resolveRichTreePoint(root, point),
    offset: point.offset,
  }));
  const mapped = points.map((point) => ({ ...point }));
  const isBlock = (node: RichHtmlNode) =>
    (options.isBlock ?? ((tag: string) => BLOCK_TAGS.has(tag)))(node.tagName ?? "");
  const contains = (node: RichHtmlNode, target: RichHtmlNode): boolean =>
    node === target || node.childNodes.some((child) => contains(child, target));
  const visit = (node: RichHtmlNode): RichHtmlNode => {
    if (options.isEmbed?.(node)) return node;
    const children = node.childNodes.map(visit);
    const canWrap =
      node.nodeType === 11 ||
      (node.namespace === "http://www.w3.org/1999/xhtml" &&
        (["LI", "TD", "TH"].includes(node.tagName ?? "") ||
          // A DIV or BLOCKQUOTE of inline content is itself a paragraph.
          (["DIV", "BLOCKQUOTE"].includes(node.tagName ?? "") && node.childNodes.some(isBlock))));
    const output: RichHtmlNode[] = [];
    const boundaries = new Map<number, { node: RichHtmlNode; offset: number }>();
    const indices = new Map<number, number>();
    let index = 0;
    while (index < children.length) {
      indices.set(index, output.length);
      if (!canWrap || isBlock(requiredAt(node.childNodes, index, "Paragraph child"))) {
        output.push(requiredAt(children, index++, "Normalized child"));
        continue;
      }
      const start = index;
      while (
        index < children.length &&
        !isBlock(requiredAt(node.childNodes, index, "Paragraph child")) &&
        requiredAt(node.childNodes, index, "Paragraph child").tagName !== "BR"
      )
        index++;
      const contentEnd = index;
      const separator =
        node.childNodes[index]?.tagName === "BR" ? node.childNodes[index++] : undefined;
      const end = index;
      const original = node.childNodes.slice(start, end);
      const touched =
        from === to
          ? points.some(
              (point) =>
                (point.node === node &&
                  point.offset >= start &&
                  (point.offset < end || (point.offset === end && end === children.length))) ||
                original.some((child) => contains(child, point.node)),
            )
          : original.some((child) => {
              const span = map.spanOf(child);
              return span && span.start < to && span.end > from;
            });
      if (touched) {
        const splitRequired = (child: RichHtmlNode): boolean =>
          !options.isEmbed?.(child) &&
          child.childNodes.some(
            (nested) => nested.tagName === "BR" || isBlock(nested) || splitRequired(nested),
          );
        if (original.some(splitRequired))
          throw new Error("Rich paragraph normalization requires splitting inline line boundaries");
        const paragraph: RichHtmlNode = {
          nodeType: 1,
          namespace: "http://www.w3.org/1999/xhtml",
          tagName: "P",
          attributes: {},
          childNodes:
            contentEnd === start && separator ? [separator] : children.slice(start, contentEnd),
        };
        output.push(paragraph);
        for (let offset = start; offset <= end; offset++)
          boundaries.set(offset, {
            node: paragraph,
            offset: Math.min(offset - start, contentEnd - start),
          });
        points.forEach((point, i) => {
          if (point.node === separator && contentEnd !== start)
            mapped[i] = { node: paragraph, offset: contentEnd - start };
        });
      } else {
        for (let offset = start; offset < end; offset++) {
          indices.set(offset, output.length);
          output.push(requiredAt(children, offset, "Normalized child"));
        }
      }
    }
    indices.set(children.length, output.length);
    if (canWrap && !children.length && from === to && points.some((point) => point.node === node)) {
      const paragraph: RichHtmlNode = {
        nodeType: 1,
        namespace: "http://www.w3.org/1999/xhtml",
        tagName: "P",
        attributes: {},
        childNodes: [],
      };
      output.push(paragraph);
      boundaries.set(0, { node: paragraph, offset: 0 });
    }
    const result =
      output.length === node.childNodes.length &&
      output.every((child, i) => child === node.childNodes[i])
        ? node
        : { ...node, childNodes: output };
    points.forEach((point, i) => {
      if (point.node !== node) return;
      const mappedBoundary = boundaries.get(point.offset);
      if (mappedBoundary) mapped[i] = mappedBoundary;
      else {
        const mappedOffset =
          node.nodeType === 3 || node.nodeType === 8 ? point.offset : indices.get(point.offset);
        if (mappedOffset === undefined)
          throw new RangeError("Paragraph selection boundary is missing");
        mapped[i] = { node: result, offset: mappedOffset };
      }
    });
    return result;
  };
  const changed = visit(root);
  return {
    root: changed,
    selection: {
      anchor: richTreePoint(
        changed,
        requiredAt(mapped, 0, "Mapped selection").node,
        requiredAt(mapped, 0, "Mapped selection").offset,
      ),
      focus: richTreePoint(
        changed,
        requiredAt(mapped, 1, "Mapped selection").node,
        requiredAt(mapped, 1, "Mapped selection").offset,
      ),
    },
  };
}
