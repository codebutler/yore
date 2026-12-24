import type { RichTextHtmlPolicy, RichTextTreeNode } from "../../sdk/gui/rich-text-codec.ts";
import {
  compactRichTree,
  decodeRichTextDocument,
  encodeRichTextDocument,
  RICH_TEXT_TREE_HEADER,
  wholeRichText,
} from "../../sdk/gui/rich-text-codec.ts";
import { escapeHtml } from "../../sdk/lib/markdown.ts";
import type { PageCheckpoint } from "./share-binding.ts";

interface PageDocumentSurface {
  loadHtml(html: string): Promise<string>;
  loadTree(root: RichTextTreeNode): Promise<string>;
  checkpointTree(): Promise<RichTextTreeNode>;
}

/** What a Page document from before the tree begins with. */
const PAGE_MARKUP = /^\s*<(p|div|h[1-6]|ul|ol|blockquote)\b/i;

/** What Page starts a document of its own with for a file that is not a Page
 *  document, null for one that is: Page never writes its format into another
 *  program's file. A real disk has no word for a Page document but what is in
 *  it, so there a name that says something else decides. */
export function importedBody(
  record: { type?: unknown; mime?: unknown; body: string },
  policy: RichTextHtmlPolicy,
): string | null {
  const { type, mime, body } = record;
  if (type === "page" || body.startsWith(RICH_TEXT_TREE_HEADER)) return null;
  const isNamed = type !== "file" || (!!mime && mime !== "application/octet-stream");
  if (!isNamed && (!body || PAGE_MARKUP.test(body))) return null;
  const html =
    mime === "text/html"
      ? body
      : body
          .split(/\r\n|\r|\n/)
          .map((line) => `<p>${escapeHtml(line) || "<br>"}</p>`)
          .join("");
  // As the tree, so that nothing takes the copy for such a file again.
  return encodeRichTextDocument(compactRichTree(decodeRichTextDocument(html, policy).root), policy);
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
  const source = html;
  const whole = encodeIfItFits(wholeRichText(tree), policy);
  if (whole !== null) return { source, html, treeBody: whole };
  const treeBody = encodeIfItFits(compactRichTree(tree), policy);
  if (treeBody === null) return { source, html };
  return { source, html: decodeRichTextDocument(treeBody, policy).html, treeBody };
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
