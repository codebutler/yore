import { decodeRichTextDocument } from "../../sdk/gui/rich-text-codec.ts";
import type { RichTextHtmlPolicy, RichTextTreeNode } from "../../sdk/gui/rich-text-codec.ts";
import type { PagePeerSnapshot } from "./share-binding.ts";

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

/** Preserve the legacy HTML path whenever the advisory tree cannot be used. */
export async function receivePagePeerSnapshot(
  snapshot: PagePeerSnapshot,
  policy: RichTextHtmlPolicy,
  surface: {
    receiveHtml(html: string): Promise<string>;
    receiveTree(root: RichTextTreeNode): Promise<string>;
  },
): Promise<string> {
  const root = admittedPagePeerTree(snapshot, snapshot.html, policy);
  return root ? surface.receiveTree(root) : surface.receiveHtml(snapshot.html);
}
