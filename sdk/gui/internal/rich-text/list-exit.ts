import { requiredValue } from "../invariant.ts";
import { buildOffsetMap, type OffsetMapOpts } from "../../../platform/text-offsets.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";

const isList = (node: RichHtmlNode) => node.tagName === "UL" || node.tagName === "OL";

/** Exit one empty list item, or outdent it by one list level. Splitting a list
 * preserves its attributes (including explicit numbering) and never duplicates
 * its ID. The caller publishes this together with any preceding selection edit. */
export function exitRichListItem(
  root: RichHtmlNode,
  item: RichHtmlNode,
  offsets: OffsetMapOpts = {},
) {
  const parents = new Map<RichHtmlNode, { parent: RichHtmlNode; index: number }>();
  const stack = [root];
  while (stack.length) {
    const node = requiredValue(stack.pop(), "list-exit.ts: expected stack.pop()");
    if (offsets.isEmbed?.(node)) continue;
    node.childNodes.forEach((child, index) => {
      parents.set(child, { parent: node, index });
      stack.push(child);
    });
  }
  const entry = parents.get(item);
  const list = entry?.parent;
  const listEntry = list && parents.get(list);
  if (item.tagName !== "LI" || !entry || !list || !isList(list) || !listEntry)
    throw new Error("Rich list exit requires an owned list item");
  if (buildOffsetMap(item, offsets).text.replace(/\n/g, "") !== "")
    throw new Error("Rich list exit requires an empty item");
  const before = list.childNodes.slice(0, entry.index);
  const after = list.childNodes.slice(entry.index + 1);
  const { id: _id, ...withoutId } = list.attributes;
  const leading = before.length ? [{ ...list, childNodes: before }] : [];
  const trailing = after.length
    ? [{ ...list, attributes: before.length ? withoutId : list.attributes, childNodes: after }]
    : [];
  const parent = listEntry.parent;
  let target = list;
  let replacement: readonly RichHtmlNode[];
  let lifted: RichHtmlNode;
  if (parent.tagName === "LI" && listEntry.index === parent.childNodes.length - 1) {
    const outer = parents.get(parent);
    if (!outer || !isList(outer.parent))
      throw new Error("Rich nested list exit requires a structural item conversion");
    lifted = { ...item };
    // Match the existing browser's outdent shape: retained nested list fragments
    // become siblings around the lifted item, retaining their indentation.
    target = parent;
    replacement = [
      ...(listEntry.index
        ? [{ ...parent, childNodes: parent.childNodes.slice(0, listEntry.index) }]
        : []),
      ...leading,
      lifted,
      ...trailing,
    ];
  } else {
    lifted = { ...item, tagName: isList(parent) ? "LI" : "DIV" };
    replacement = [...leading, lifted, ...trailing];
  }
  if (!buildOffsetMap(lifted, offsets).length) {
    const br: RichHtmlNode = {
      nodeType: 1,
      tagName: "BR",
      namespace: "http://www.w3.org/1999/xhtml",
      attributes: {},
      childNodes: [],
    };
    const previous = lifted;
    const fill = (node: RichHtmlNode): RichHtmlNode => {
      const last = node.childNodes.at(-1);
      return last?.nodeType === 1
        ? { ...node, childNodes: [...node.childNodes.slice(0, -1), fill(last)] }
        : { ...node, childNodes: [...node.childNodes, br] };
    };
    lifted = fill(lifted);
    replacement = replacement.map((node) => (node === previous ? lifted : node));
  }
  const replace = (node: RichHtmlNode): RichHtmlNode => ({
    ...node,
    childNodes: node.childNodes.flatMap((child) =>
      child === target ? replacement : [replace(child)],
    ),
  });
  const next = replace(root);
  const caret = buildOffsetMap(next, offsets).spanOf(lifted)?.start;
  if (caret === undefined) throw new Error("Rich list exit lost its caret block");
  return { root: next, caret, caretTarget: lifted };
}
