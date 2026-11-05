import { editRichListItems } from "./list-items.ts";
import { convertRichLists } from "./list-conversion.ts";
import { richListOrdinals } from "../../../platform/renderer/rich-list-numbering.ts";
import {
  transactRichDocument,
  type RichDocumentState,
  type RichDocumentOptions,
} from "./document.ts";
import { richTreePoint } from "./selection.ts";
import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";

const isList = (node: RichHtmlNode | undefined) => node?.tagName === "UL" || node?.tagName === "OL";

/** Lift selected nested items one level; following content stays after the
 * lifted item's text, preserving document order rather than becoming reordered
 * siblings before it. Top-level items lose their markers. */
export function outdentRichList(
  state: RichDocumentState,
  options: RichDocumentOptions,
): RichDocumentState {
  const topLevel: {
    path: readonly number[];
    kind: string;
    count: number;
    indices: Set<number>;
    ordinals: ReadonlyMap<number, number>;
  }[] = [];
  const result = editRichListItems(
    state,
    options,
    "Outdent list",
    ({ root, selected, parents, currentNode, replaceChildren }) => {
      if (!selected.size) return root;
      const parentOf = (item: RichHtmlNode): RichHtmlNode | undefined => parents.get(item);
      const top = [...selected].filter((item) => {
        const parent = parentOf(item);
        return !parent || parentOf(parent)?.tagName !== "LI";
      });
      const visit = (node: RichHtmlNode): RichHtmlNode[] => {
        if (options.offsets?.isEmbed?.(node)) return [node];
        if (node.tagName !== "LI") return [replaceChildren(node, node.childNodes.flatMap(visit))];
        const segments: { node: RichHtmlNode; children: RichHtmlNode[] }[] = [
          { node, children: [] },
        ];
        for (const child of node.childNodes) {
          if (!isList(child) || !child.childNodes.some((item) => selected.has(item))) {
            const segment = segments.at(-1);
            if (!segment) throw new Error("Outdent segment stack is empty");
            segment.children.push(...visit(child));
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
            const segment = segments.at(-1);
            if (!segment) throw new Error("Outdent segment stack is empty");
            segment.children.push({ ...child, attributes, childNodes: fragment });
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
      const changed = visit(root)[0];
      if (!changed) throw new Error("Outdent produced no root node");
      // Nested lifting can insert siblings before a top-level target. Resolve
      // its new parent/index before admission, then retain that structural path.
      const locate = (node: RichHtmlNode): void => {
        if (options.offsets?.isEmbed?.(node)) return;
        if (isList(node)) {
          const indices = new Set(
            node.childNodes.flatMap((item, index) => (top.includes(item) ? [index] : [])),
          );
          if (indices.size) {
            if (!node.tagName) throw new Error("Outdent list has no tag name");
            const firstIndex = indices.values().next().value;
            const firstItem = firstIndex === undefined ? undefined : node.childNodes[firstIndex];
            const originalList = firstItem ? parents.get(firstItem) : undefined;
            if (!originalList) throw new Error("Outdent lost the original list");
            const oldOrdinals = richListOrdinals(originalList);
            const ordinals = new Map<number, number>();
            originalList.childNodes.forEach((item, index) => {
              const ordinal = oldOrdinals.get(index);
              const at = node.childNodes.indexOf(currentNode(item));
              if (ordinal !== undefined && at >= 0) ordinals.set(at, ordinal);
            });
            topLevel.push({
              path: richTreePoint(changed, node, 0).path,
              kind: node.tagName,
              count: node.childNodes.length,
              indices,
              ordinals,
            });
          }
        }
        for (const child of node.childNodes) locate(child);
      };
      locate(changed);
      if (topLevel.reduce((sum, target) => sum + target.indices.size, 0) !== top.length)
        throw new Error("Rich list outdent lost a top-level target");
      return changed;
    },
  );
  if (!topLevel.length) return result;
  const targets = new Map<RichHtmlNode, ReadonlySet<number>>();
  const numbering = new Map<RichHtmlNode, ReadonlyMap<number, number>>();
  for (const target of topLevel) {
    const list: RichHtmlNode = resolveRichTreePoint(result.current.root, {
      path: target.path,
      offset: 0,
    });
    if (
      list.tagName !== target.kind ||
      list.childNodes.length !== target.count ||
      [...target.indices].some((index) => list.childNodes[index]?.tagName !== "LI")
    )
      throw new Error("Rich list admission changed outdent targets");
    targets.set(list, target.indices);
    numbering.set(list, target.ordinals);
  }
  const converted = convertRichLists(result, targets, null, options, numbering);
  // Both transformations are private preparation. Publish one revision and one
  // history entry against the original source, even for a mixed-depth range.
  return transactRichDocument(
    state,
    {
      baseRevision: state.revision,
      label: "Outdent list",
      edits: [
        {
          type: "children",
          path: [],
          from: 0,
          to: state.current.root.childNodes.length,
          children: converted.current.root.childNodes,
        },
      ],
      selection: converted.current.selection,
      treeSelection: converted.current.treeSelection,
    },
    options,
  );
}
