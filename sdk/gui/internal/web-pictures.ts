// What a document would load from the web, and holding it back. Loading a
// picture tells the site it is on that the document was opened, from which
// network and when, so a view of somebody else's document asks first
// (`MarkdownView.pictureBar`, `WebView.pictureBar`), and a designer never
// loads any.

import type { ReadSignal } from "../../std/signal.ts";
import { documentInlines, type Block, type StyledDocument } from "../styled-document.ts";
import type { Run } from "../styled-text.ts";
import { isWebAddress, SITE } from "./web-address.ts";
import { Button } from "./widgets/button.ts";
import { Notice } from "./widgets/notice.ts";
import { Text } from "./widgets/text.ts";

/** Whether a document shows pictures from the web. */
export function hasWebPictures(document: StyledDocument): boolean {
  const inText = (text: Run) =>
    documentInlines(text).some((part) => part.kind === "image" && isWebAddress(part.source));
  const inBlock = (block: Block): boolean => {
    switch (block.kind) {
      case "image":
        return isWebAddress(block.source);
      case "paragraph":
      case "heading":
        return inText(block.text);
      case "list":
        return block.items.some((item) => item.blocks.some(inBlock));
      case "quote":
        return block.blocks.some(inBlock);
      case "table":
        return block.header.some(inText) || block.rows.some((row) => row.some(inText));
      default:
        return false;
    }
  };
  return document.blocks.some(inBlock);
}

/** Whether HTML text seems to load something from the web. It only decides
 *  whether there is something to offer: `heldPage` does not depend on it. */
export function mentionsWebContent(html: string): boolean {
  // Where a link leads is not loaded.
  let loaded = html.replace(/<a\b[^<>]*>/gi, "");
  if (SITE) loaded = loaded.replaceAll(`${SITE}/`, "/");
  return /(?:\b(?:srcset|src|poster|background|data|href)\s*=\s*|url\(\s*|@import\s*)["']?\s*(?:https?:)?[\\/]{2}/i.test(
    loaded,
  );
}

const DOCTYPE = /^\s*<!doctype[^>]*>/i;
/** What a page can ask for more with; the desktop's own stylesheets, as it writes
 *  them (`wrapMarkdownHtml`), are kept. */
const ASKS_FOR_MORE =
  /(<link rel="stylesheet" href="[\w-][\w./-]*">)|<(?:link|meta|base)(?=[\s/>])/gi;

/** The page with nothing loaded from the web: only what is in its own text and
 *  what comes with Yore.
 *  The policy is the first thing in it that is read, after the doctype, which
 *  keeps the page's rendering mode. It does not cover what a <link> asks the
 *  browser to prepare (a connection, a name looked up), nor going to another
 *  page, which a <meta> or a script can do; so there are none of these. */
export function heldPage(html: string): string {
  const doctype = DOCTYPE.exec(html)?.[0] ?? "";
  return (
    doctype +
    `<meta http-equiv="Content-Security-Policy" content="script-src 'none'; default-src data: blob: 'unsafe-inline' ${SITE}">` +
    '<meta http-equiv="x-dns-prefetch-control" content="off">' +
    html
      .slice(doctype.length)
      .replace(ASKS_FOR_MORE, (_tag, ours: string | undefined) => ours ?? "<wbr")
  );
}

/** The bar over a document that says so and shows them. */
export function webPictureBar(held: ReadSignal<boolean>, show: () => void): Notice {
  return new Notice()
    .flexRow()
    .items("center")
    .gap(8)
    .padX(10)
    .padY(6)
    .flexNone()
    .bindVisible(held)
    .children([
      new Text(
        "Pictures from the web are not shown. Showing them tells their sites that you opened this.",
      )
        .size(13)
        .lineHeight(1.3)
        .minW(0)
        .grow(),
      new Button("Show Pictures").flexNone().onClick(show),
    ]);
}
