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
    receiveTree(
      root: RichTextTreeNode,
      options?: { readonly adoptEquivalentStructure?: boolean },
    ): Promise<string>;
  },
): Promise<string> {
  const root = admittedPagePeerTree(snapshot, snapshot.html, policy);
  return root ? surface.receiveTree(root) : surface.receiveHtml(snapshot.html);
}

/** A matching map-only update can advance the tree without advancing HTML.
 * Invalid or stale advisory snapshots do not touch the editor. */
export async function receivePagePeerStructuralSnapshot(
  snapshot: PagePeerSnapshot,
  policy: RichTextHtmlPolicy,
  surface: {
    receiveTree(
      root: RichTextTreeNode,
      options: { readonly adoptEquivalentStructure: true },
    ): Promise<string>;
  },
): Promise<boolean> {
  const root = admittedPagePeerTree(snapshot, snapshot.html, policy);
  if (!root) return false;
  await surface.receiveTree(root, { adoptEquivalentStructure: true });
  return true;
}
