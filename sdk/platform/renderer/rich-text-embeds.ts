import { propertyAt } from "../../std/record.ts";
import type { RichTextTreeNode } from "./rich-text-contract.ts";

/** Page's atomic objects in the admitted tree: a FancyText `svg`, a Clipart
 * `img` and a picture `img` (a dropped image's bytes as a data URL). Each is
 * one character of the editing offset space and is never descended into, by
 * the worker and by every renderer alike. */
export function isRichEmbed(
  node: Partial<Pick<RichTextTreeNode, "tagName" | "attributes">>,
): boolean {
  const classes = (
    (node.attributes ? propertyAt(node.attributes, "class") : undefined) ?? ""
  ).split(/\s+/u);
  return (
    (node.tagName === "svg" && classes.includes("fancytext")) ||
    (node.tagName === "IMG" && (classes.includes("clipart") || classes.includes("picture")))
  );
}

/** A picture's source: a PNG, JPEG, GIF or WebP image inline as base64. */
export const RICH_PICTURE_SOURCE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;

/** Which of Page's objects an embed is. */
export function richEmbedKind(node: RichTextTreeNode): "fancytext" | "clipart" | "picture" {
  if (node.tagName === "svg") return "fancytext";
  return (propertyAt(node.attributes, "class") ?? "").split(/\s+/u).includes("picture")
    ? "picture"
    : "clipart";
}
