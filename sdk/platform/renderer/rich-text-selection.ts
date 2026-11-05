import type { RichTextTreeNode, RichTextTreePoint } from "./rich-text-contract.ts";

/** Validate a worker boundary without rescanning the document's offset text. */
export function resolveRichTreePoint(
  root: RichTextTreeNode,
  point: RichTextTreePoint,
): RichTextTreeNode {
  if (!point || !Array.isArray(point.path)) throw new Error("Rich selection path is invalid");
  let node = root;
  for (const index of point.path) {
    if (!Number.isInteger(index) || index < 0 || index >= node.childNodes.length)
      throw new Error("Rich selection path is invalid");
    const child = node.childNodes[index];
    if (!child) throw new Error("Rich selection path is invalid");
    node = child;
  }
  const length =
    node.nodeType === 3 || node.nodeType === 8 ? (node.data ?? "").length : node.childNodes.length;
  if (!Number.isInteger(point.offset) || point.offset < 0 || point.offset > length)
    throw new Error("Rich selection boundary is invalid");
  return node;
}

/** The path of a node in the tree, or null when it is not in it. */
export function richTreePath(
  root: RichTextTreeNode,
  target: RichTextTreeNode,
): readonly number[] | null {
  if (root === target) return [];
  for (let index = 0; index < root.childNodes.length; index++) {
    const child = root.childNodes[index];
    if (!child) continue;
    const inner = richTreePath(child, target);
    if (inner) return [index, ...inner];
  }
  return null;
}
