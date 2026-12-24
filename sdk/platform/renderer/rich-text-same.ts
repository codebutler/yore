import type { RichTextTreeNode } from "./rich-text-contract.ts";

type Attributes = Readonly<Record<string, string>> | undefined;

function sameRecord(left: Attributes, right: Attributes): boolean {
  if (left === right) return true;
  const a = left ?? {},
    b = right ?? {};
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/** Whether two nodes are the same but for their text and what they hold. */
export function sameRichNode(left: RichTextTreeNode, right: RichTextTreeNode): boolean {
  return (
    left.nodeType === right.nodeType &&
    left.tagName === right.tagName &&
    left.namespace === right.namespace &&
    sameRecord(left.attributes, right.attributes) &&
    sameRecord(left.attributeNamespaces, right.attributeNamespaces)
  );
}

/** Whether two trees say the same, whichever objects they are made of. */
export function sameRichTree(left: RichTextTreeNode, right: RichTextTreeNode): boolean {
  const pending: [RichTextTreeNode, RichTextTreeNode][] = [[left, right]];
  while (pending.length) {
    const pair = pending.pop();
    if (!pair) break;
    const [a, b] = pair;
    if (a === b) continue;
    if (!sameRichNode(a, b) || a.data !== b.data || a.childNodes.length !== b.childNodes.length)
      return false;
    if (Boolean(a.templateContent) !== Boolean(b.templateContent)) return false;
    if (a.templateContent && b.templateContent)
      pending.push([a.templateContent, b.templateContent]);
    for (const [index, child] of a.childNodes.entries()) {
      const other = b.childNodes[index];
      if (!other) return false;
      pending.push([child, other]);
    }
  }
  return true;
}
