import type { RichTextTreeNode } from "./rich-text-contract.ts";

/** Page's atomic objects in the admitted tree: a FancyText `svg` and a Clipart
 * `img`. Each is one character of the editing offset space and is never
 * descended into, by the worker and by every renderer alike. */
export function isRichEmbed(node: RichTextTreeNode): boolean {
  const classes = (node.attributes?.class ?? "").split(/\s+/u);
  return (
    (node.tagName === "svg" && classes.includes("fancytext")) ||
    (node.tagName === "IMG" && classes.includes("clipart"))
  );
}
