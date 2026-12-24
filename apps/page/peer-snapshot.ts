import { decodeRichTextDocument } from "../../sdk/gui/rich-text-codec.ts";
import type { RichTextHtmlPolicy, RichTextTreeNode } from "../../sdk/gui/rich-text-codec.ts";
import type { RichTextReceipt } from "../../sdk/gui/rich-text-codec.ts";
import type { PagePeerSnapshot, PageReceipt } from "./share-binding.ts";

/** Advisory tree is usable only when it projects to the canonical HTML at
 * this revision. Old peers leave this sibling stale after editing Y.Text. */
export function admittedPagePeerTree(
  snapshot: PagePeerSnapshot,
  html: string,
  policy: RichTextHtmlPolicy,
): RichTextTreeNode | null {
  if (snapshot.html !== html || typeof snapshot.treeBody !== "string") return null;
  try {
    const decoded = decodeRichTextDocument(snapshot.treeBody, policy);
    return decoded.source === "tree-v1" && decoded.html === html ? decoded.root : null;
  } catch {
    return null;
  }
}

/** What the editor is given: the tree where it can be used, else the HTML. */
export function pageReceipt(content: PageReceipt, policy: RichTextHtmlPolicy): RichTextReceipt {
  const { html, treeBody } = content;
  const tree =
    treeBody === undefined ? null : admittedPagePeerTree({ html, treeBody }, html, policy);
  return tree ? { tree, adoptEquivalentStructure: true } : { html };
}
