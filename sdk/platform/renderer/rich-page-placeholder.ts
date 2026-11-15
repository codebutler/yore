import { requiredValue as checkedInvariant } from "../required-value.ts";
import type { RichTextTreeNode } from "./rich-text-contract.ts";

/** The editor's empty paragraph is structural: it holds the caret but is not
 * document content. Both renderers use this test for Page's hint. */
export function isEmptyRichPage(root: RichTextTreeNode): boolean {
  if (root.nodeType !== 11) return false;
  if (root.childNodes.length === 0) return true;
  if (root.childNodes.length !== 1) return false;
  const paragraph = checkedInvariant(root.childNodes[0], "required root.childNodes[0]");
  if (paragraph.nodeType !== 1 || paragraph.tagName !== "P") return false;
  if (paragraph.childNodes.length === 0) return true;
  return (
    paragraph.childNodes.length === 1 &&
    checkedInvariant(paragraph.childNodes[0], "required paragraph.childNodes[0]").nodeType === 1 &&
    checkedInvariant(paragraph.childNodes[0], "required paragraph.childNodes[0]").tagName === "BR"
  );
}
