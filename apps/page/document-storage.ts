import type { RichTextHtmlPolicy, RichTextTreeNode } from "../../sdk/gui/rich-text-codec.ts";
import { decodeRichTextDocument, encodeRichTextDocument } from "../../sdk/gui/rich-text-codec.ts";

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
  else await surface.loadTree(decoded.root);
  return encodeRichTextDocument(await surface.checkpointTree(), policy);
}

/** A queued save captures a confirmed, policy-admitted tree at request time. */
export async function checkpointPageDocument(
  surface: Pick<PageDocumentSurface, "checkpointTree">,
  policy: RichTextHtmlPolicy,
): Promise<string> {
  return encodeRichTextDocument(await surface.checkpointTree(), policy);
}
