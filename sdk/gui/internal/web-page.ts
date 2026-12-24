// HTML text with nothing in it loaded from the web, and whether there would be
// something. For a document that waits for the user (web-pictures.ts) and for
// what a program shows before it may use the network (web-access.ts).

import { FILES, SITE } from "../../platform/web-address.ts";

/** Whether HTML text seems to load something from the web. It only decides
 *  whether there is something to offer: `heldPage` does not depend on it. */
export function mentionsWebContent(html: string): boolean {
  // Where a link leads is not loaded.
  let loaded = html.replace(/<a\b[^<>]*>/gi, "");
  if (SITE) loaded = loaded.replaceAll(`${SITE}/`, "/");
  if (/media-proxy\?|<(?:i?frame|object|embed)\b/i.test(loaded)) return true;
  return /(?:\b(?:srcset|src|poster|background|data|href)\s*=\s*|url\(\s*|@import\s*)["']?\s*(?:https?:)?[\\/]{2}/i.test(
    loaded,
  );
}

/** A doctype a page begins with: only these spaces are none of its text. */
const DOCTYPE = /^[\t\n\f\r ]*<!doctype[^>]*>/i;
/** What a page can ask for more with, a page inside it included; the desktop's own stylesheets, as it writes
 *  them (`wrapMarkdownHtml`), are kept. */
const ASKS_FOR_MORE =
  /(<link rel="stylesheet" href="[\w-][\w./-]*">)|<(?:link|meta|base|iframe|frame|frameset|fencedframe|object|embed)(?=[\s/>])/gi;

/** What a held page may load. An engine that keeps a policy of its own on a page
 *  has to be given this one too: the page's is then not looked at
 *  (sdk/lib/webkit/web-content.ts). */
export const HELD_POLICY = `script-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; default-src data: blob: 'unsafe-inline' ${FILES.join(" ")}`;

/** What a held page begins with, after its doctype. */
const POLICY = `<meta http-equiv="Content-Security-Policy" content="${HELD_POLICY}">`;

/** Whether a page begins as `heldPage` makes one. Anybody can write one that
 *  does: it says that nothing in it is to be loaded, not that nothing would be. */
export function beginsHeld(html: string): boolean {
  return html.startsWith(POLICY, DOCTYPE.exec(html)?.[0].length ?? 0);
}

/** The page with nothing loaded from the web: only what is in its own text and
 *  what comes with Yore.
 *  The policy is the first thing in it that is read, after the doctype, which
 *  keeps the page's rendering mode. It does not cover what a <link> asks the
 *  browser to prepare (a connection, a name looked up), nor going to another
 *  page, which a <meta> or a script can do; so there are none of these, and no
 *  page inside it, which could have them in its own text. Nor is there a shadow
 *  tree: the desktop does not hear of a link in one. */
export function heldPage(html: string): string {
  const doctype = DOCTYPE.exec(html)?.[0] ?? "";
  return (
    doctype +
    POLICY +
    '<meta http-equiv="x-dns-prefetch-control" content="off">' +
    html
      .slice(doctype.length)
      .replace(ASKS_FOR_MORE, (_tag, ours: string | undefined) => ours ?? "<wbr")
      .replace(/shadowroot/gi, "data-was-")
  );
}

/** The page with its links as plain text (in a formula, anything can be one:
 *  without the formula it is not). No policy keeps a page from being
 *  left by a link that nobody hears of. */
export function withoutLinks(html: string): string {
  return html
    .replace(/<(\/?)(?:a|math)(?=[\s/>])/gi, "<$1span")
    .replace(/<area(?=[\s/>])/gi, "<wbr");
}
