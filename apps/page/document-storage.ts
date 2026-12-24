import type { RichTextHtmlPolicy, RichTextTreeNode } from "../../sdk/gui/rich-text-codec.ts";
import { decodeRichTextDocument, encodeRichTextDocument } from "../../sdk/gui/rich-text-codec.ts";

interface PageDocumentSurface {
  loadHtml(html: string): Promise<string>;
  loadTree(root: RichTextTreeNode): Promise<string>;
  checkpointTree(): Promise<RichTextTreeNode>;
}

/** The same tree, with each run of text in one node. The editor holds what is
 * typed as a node for every letter and an empty one after it: written so, a
 * file is a hundred times its text, and some 50,000 typed letters are more
 * nodes than the format takes, so that nothing could be saved any more. */
function withWholeText(node: RichTextTreeNode): RichTextTreeNode {
  const childNodes: RichTextTreeNode[] = [];
  let run: RichTextTreeNode[] = [];
  const endRun = () => {
    const data = run.map((text) => text.data ?? "").join("");
    if (run[0] && data) childNodes.push({ ...run[0], data });
    run = [];
  };
  for (const child of node.childNodes) {
    if (child.nodeType === 3) {
      run.push(child);
      continue;
    }
    endRun();
    childNodes.push(withWholeText(child));
  }
  endRun();
  return {
    ...node,
    childNodes,
    ...(node.templateContent ? { templateContent: withWholeText(node.templateContent) } : {}),
  };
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
  return checkpointPageDocument(surface, policy);
}

/** A queued save captures a confirmed, policy-admitted tree at request time. */
export async function checkpointPageDocument(
  surface: Pick<PageDocumentSurface, "checkpointTree">,
  policy: RichTextHtmlPolicy,
): Promise<string> {
  return encodeRichTextDocument(withWholeText(await surface.checkpointTree()), policy);
}
