import { admitRichHtmlTree, decodeRichTextDocument } from "../../sdk/gui/rich-text-codec.ts";
import type { RichTextHtmlPolicy, RichTextTreeNode } from "../../sdk/gui/rich-text-codec.ts";
import type { RichTextReceipt } from "../../sdk/gui/rich-text-codec.ts";
import type { PageContent, PageReceipt } from "./share-binding.ts";

/** Advisory tree is usable only when it projects to the canonical HTML at
 * this revision. Old peers leave this sibling stale after editing Y.Text. */
export function admittedPagePeerTree(
  snapshot: Required<PageReceipt>,
  html: string,
  policy: RichTextHtmlPolicy,
): RichTextTreeNode | null {
  if (snapshot.html !== html) return null;
  try {
    const decoded = decodeRichTextDocument(snapshot.treeBody, policy);
    return decoded.source === "tree-v1" && decoded.html === html ? decoded.root : null;
  } catch {
    return null;
  }
}

/** What the editor is given: the tree where it can be used, else the HTML. */
export function pageReceipt(content: PageContent, policy: RichTextHtmlPolicy): RichTextReceipt {
  if ("tree" in content) return { tree: content.tree, adoptEquivalentStructure: true };
  const { html, treeBody } = content;
  const tree =
    typeof treeBody === "string" ? admittedPagePeerTree({ html, treeBody }, html, policy) : null;
  return tree ? { tree, adoptEquivalentStructure: true } : { html };
}

/** `content` as the editor holds it once it is shown. */
export function admittedPage(content: PageContent, policy: RichTextHtmlPolicy): RichTextTreeNode {
  const receipt = pageReceipt(content, policy);
  return "tree" in receipt
    ? admitRichHtmlTree(receipt.tree, policy).root
    : decodeRichTextDocument(receipt.html, policy).root;
}
