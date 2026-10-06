import { editRichListItems } from "./list-items.ts";
import { convertRichLists } from "./list-conversion.ts";
import { richListOrdinals } from "./list-numbering.ts";
import type { RichDocumentState, RichDocumentOptions } from "./document.ts";
import type { RichHtmlNode } from "./html.ts";

const isList = (node: RichHtmlNode | undefined) => node?.tagName === "UL" || node?.tagName === "OL";

/** Lift selected nested items one level; following content stays after the
 * lifted item's text, preserving document order rather than becoming reordered
 * siblings before it. Top-level items lose their markers. */
export function outdentRichList(
  state: RichDocumentState,
  options: RichDocumentOptions,
): RichDocumentState {
  const topLevel = new Map<RichHtmlNode, Set<number>>();
  const result = editRichListItems(
    state,
    options,
    "Outdent list",
    ({ root, selected, parents, replaceChildren }) => {
      if (!selected.size) return root;
      const top = [...selected].filter((item) => parents.get(parents.get(item)!)?.tagName !== "LI");
      if (top.length) {
        if (top.length !== selected.size)
          throw new Error("Outdenting mixed list depths requires a combined structural conversion");
        for (const item of top) {
          const list = parents.get(item)!;
          const indices = topLevel.get(list) ?? new Set<number>();
          indices.add(list.childNodes.indexOf(item));
          topLevel.set(list, indices);
        }
        return root;
      }
      const visit = (node: RichHtmlNode): RichHtmlNode[] => {
        if (options.offsets?.isEmbed?.(node)) return [node];
        if (node.tagName !== "LI") return [replaceChildren(node, node.childNodes.flatMap(visit))];
        const segments: { node: RichHtmlNode; children: RichHtmlNode[] }[] = [
          { node, children: [] },
        ];
        for (const child of node.childNodes) {
          if (!isList(child) || !child.childNodes.some((item) => selected.has(item))) {
            segments.at(-1)!.children.push(...visit(child));
            continue;
          }
          const ordinals = richListOrdinals(child);
          let fragment: RichHtmlNode[] = [],
            firstIndex = 0,
            fragments = 0;
          const flush = () => {
            if (!fragment.length) return;
            const attributes = { ...child.attributes };
            if (fragments++) delete attributes.id;
            const firstOrdinal = [...ordinals.keys()].find((index) => index >= firstIndex);
            if (firstOrdinal !== undefined) attributes.start = String(ordinals.get(firstOrdinal));
            segments.at(-1)!.children.push({ ...child, attributes, childNodes: fragment });
            fragment = [];
          };
          child.childNodes.forEach((item, index) => {
            if (selected.has(item)) {
              flush();
              segments.push({ node: item, children: item.childNodes.flatMap(visit) });
            } else {
              if (!fragment.length) firstIndex = index;
              fragment.push(...visit(item));
            }
          });
          flush();
        }
        return segments.map((segment) => replaceChildren(segment.node, segment.children));
      };
      return visit(root)[0];
    },
  );
  return topLevel.size ? convertRichLists(state, topLevel, null, options) : result;
}
