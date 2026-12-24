import type { RichTextHtmlPolicy, RichTextTreeNode } from "../../sdk/gui/rich-text-codec.ts";
import {
  compactRichTree,
  decodeRichTextDocument,
  encodeRichTextDocument,
} from "../../sdk/gui/rich-text-codec.ts";
import type { PageCheckpoint } from "./share-binding.ts";

interface PageDocumentSurface {
  loadHtml(html: string): Promise<string>;
  loadTree(root: RichTextTreeNode): Promise<string>;
  checkpointTree(): Promise<RichTextTreeNode>;
}

/** Establish the persisted comparison from the tree the editor actually
 * admitted. Historical HTML stays byte-for-byte untouched until an edit. */
export async function loadPageDocument(
  body: string,
  surface: PageDocumentSurface,
  policy: RichTextHtmlPolicy,
): Promise<string> {
  const decoded = decodeRichTextDocument(body, policy);
  if (decoded.source === "legacy-html") await surface.loadHtml(body);
  else await surface.loadTree(compactRichTree(decoded.root).root);
  return checkpointPageDocument(surface, policy);
}

/** A queued save captures a confirmed, policy-admitted tree at request time. */
export async function checkpointPageDocument(
  surface: Pick<PageDocumentSurface, "checkpointTree">,
  policy: RichTextHtmlPolicy,
): Promise<string> {
  return encodeRichTextDocument(compactRichTree(await surface.checkpointTree()).root, policy);
}

/** What a shared document sends of itself: like the file, in as few nodes and
 * levels as it can, and the HTML of just that tree. The HTML goes alone where
 * the tree is still too large to be written. */
export async function checkpointPagePeerSnapshot(
  surface: { checkpointDocument(): Promise<{ html: string; tree: RichTextTreeNode }> },
  policy: RichTextHtmlPolicy,
): Promise<PageCheckpoint> {
  const { html, tree } = await surface.checkpointDocument();
  const { root, sameHtml } = compactRichTree(tree);
  let treeBody: string;
  try {
    treeBody = encodeRichTextDocument(root, policy);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EFBIG") return { html };
    throw error;
  }
  return { html: sameHtml ? html : decodeRichTextDocument(treeBody, policy).html, treeBody };
}
