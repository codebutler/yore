import type { RichTextHtmlPolicy, RichTextTreeNode } from "../../sdk/gui/rich-text-codec.ts";
import {
  compactRichTree,
  decodeRichTextDocument,
  encodeRichTextDocument,
  wholeRichText,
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
  else await surface.loadTree(compactRichTree(decoded.root));
  return checkpointPageDocument(surface, policy);
}

/** A queued save captures a confirmed, policy-admitted tree at request time. */
export async function checkpointPageDocument(
  surface: Pick<PageDocumentSurface, "checkpointTree">,
  policy: RichTextHtmlPolicy,
): Promise<string> {
  return encodeRichTextDocument(compactRichTree(await surface.checkpointTree()), policy);
}

/** What a shared document sends of itself. The HTML goes as the editor has it:
 * the others edit that text too, so one written anew here would replace what
 * they are writing. Only a document too large for that is sent like the file,
 * in as few nodes and levels as it can, and without its tree where even that is
 * too large. */
export async function checkpointPagePeerSnapshot(
  surface: { checkpointDocument(): Promise<{ html: string; tree: RichTextTreeNode }> },
  policy: RichTextHtmlPolicy,
): Promise<PageCheckpoint> {
  const { html, tree } = await surface.checkpointDocument();
  const whole = encodeIfItFits(wholeRichText(tree), policy);
  if (whole !== null) return { html, treeBody: whole };
  const treeBody = encodeIfItFits(compactRichTree(tree), policy);
  if (treeBody === null) return { html };
  return { html: decodeRichTextDocument(treeBody, policy).html, treeBody };
}

/** The written tree, null where it is too large to be written. */
function encodeIfItFits(root: RichTextTreeNode, policy: RichTextHtmlPolicy): string | null {
  try {
    return encodeRichTextDocument(root, policy);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EFBIG") return null;
    throw error;
  }
}
