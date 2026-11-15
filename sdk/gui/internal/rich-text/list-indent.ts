import { editRichListItems } from "./list-items.ts";
import type { RichDocumentState, RichDocumentOptions } from "./document.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";

/** Move selected items beneath their preceding sibling in one transaction. */
export function indentRichList(
  state: RichDocumentState,
  options: RichDocumentOptions,
): RichDocumentState {
  return editRichListItems(state, options, "Indent list", ({ root, selected, replaceChildren }) => {
    const visit = (node: RichHtmlNode): RichHtmlNode => {
      if (options.offsets?.isEmbed?.(node)) return node;
      const children = node.childNodes.map(visit);
      if (node.tagName !== "UL" && node.tagName !== "OL") return replaceChildren(node, children);
      const output: RichHtmlNode[] = [];
      let previous = -1;
      children.forEach((child, index) => {
        const original = node.childNodes[index];
        if (original && selected.has(original) && previous >= 0) {
          const parent = output[previous];
          if (!parent) throw new RangeError(`Previous list item ${String(previous)} is missing`);
          const last = parent.childNodes.at(-1);
          const nested =
            last && last.tagName === node.tagName
              ? replaceChildren(last, [...last.childNodes, child])
              : {
                  nodeType: 1,
                  namespace: "http://www.w3.org/1999/xhtml",
                  tagName: node.tagName,
                  attributes: {},
                  childNodes: [child],
                };
          output[previous] = replaceChildren(
            parent,
            last && last.tagName === node.tagName
              ? [...parent.childNodes.slice(0, -1), nested]
              : [...parent.childNodes, nested],
          );
        } else {
          output.push(child);
          if (child.tagName === "LI" && (!original || !selected.has(original)))
            previous = output.length - 1;
        }
      });
      return replaceChildren(node, output);
    };
    return visit(root);
  });
}
