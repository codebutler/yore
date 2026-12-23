// What a document would load from the web, and holding it back. Loading a
// picture tells the site it is on that the document was opened, from which
// network and when, so a view of somebody else's document asks first
// (`MarkdownView.pictureBar`, `WebView.pictureBar`), and a designer never
// loads any.

import { computed, signal, untrack } from "../../std/signal.ts";
import { documentInlines, type Block, type StyledDocument } from "../styled-document.ts";
import type { Run } from "../styled-text.ts";
import { FILES, isWebAddress, SITE } from "../../platform/web-address.ts";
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

/** The page with nothing loaded from the web: only what is in its own text and
 *  what comes with Yore.
 *  The policy is the first thing in it that is read, after the doctype, which
 *  keeps the page's rendering mode. It does not cover what a <link> asks the
 *  browser to prepare (a connection, a name looked up), nor going to another
 *  page, which a <meta> or a script can do; so there are none of these, and no
 *  page inside it, which could have them in its own text. */
export function heldPage(html: string): string {
  const doctype = DOCTYPE.exec(html)?.[0] ?? "";
  return (
    doctype +
    `<meta http-equiv="Content-Security-Policy" content="script-src 'none'; frame-src 'none'; object-src 'none'; default-src data: blob: 'unsafe-inline' ${FILES.join(" ")}">` +
    '<meta http-equiv="x-dns-prefetch-control" content="off">' +
    html
      .slice(doctype.length)
      .replace(ASKS_FOR_MORE, (_tag, ours: string | undefined) => ours ?? "<wbr")
  );
}

/** Whose document it is: `key` tells them apart, `name` is shown. */
interface From {
  readonly key: string;
  readonly name: string;
}

/** What one view holds back, and for whose documents the user said yes. */
export class WebPictures {
  readonly #asks = signal(false);
  readonly #has = signal(false);
  readonly #from = signal<From>({ key: "", name: "" });
  readonly #allowed = signal<ReadonlySet<string>>(new Set());
  #next: From = { key: "", name: "" };

  /** Whose the next document is (the one shown stays whose it was). */
  next(key: string, name: string): void {
    const shown = name.replace(/\s+/g, " ").replace(/\p{C}/gu, "").trim();
    const letters = Array.from(shown);
    this.#next = { key, name: letters.length > 40 ? `${letters.slice(0, 39).join("")}…` : shown };
  }

  /** The next document is shown; `has`: whether it has something on the web. */
  shows(has: () => boolean): void {
    this.#from.set(this.#next);
    this.#has.set(untrack(() => this.#asks.get()) && has());
  }

  /** Whether the document shown waits for the user. */
  holds(): boolean {
    return untrack(() => this.#waits());
  }

  #waits(): boolean {
    return this.#asks.get() && !this.#allowed.get().has(this.#from.get().key);
  }

  /** From now on it waits; the bar over the document says so and shows it
   *  (`changed`: what is shown changed). */
  bar(has: boolean, changed: () => void): Notice {
    this.#asks.set(true);
    this.#has.set(has);
    return new Notice()
      .flexRow()
      .items("center")
      .gap(8)
      .padX(10)
      .padY(6)
      .flexNone()
      .bindVisible(computed(() => this.#has.get() && this.#waits()))
      .children([
        new Text(
          "Pictures from the web are not shown. Showing them tells their sites that you opened this.",
        )
          .size(13)
          .lineHeight(1.3)
          .minW(0)
          .grow(),
        new Button("Show Pictures")
          .flexNone()
          .bindText(
            computed(() => {
              const { name } = this.#from.get();
              return name ? `Show Pictures from ${name}` : "Show Pictures";
            }),
          )
          .onClick(() => {
            const { key } = untrack(() => this.#from.get());
            this.#allowed.set(new Set([...untrack(() => this.#allowed.get()), key]));
            changed();
          }),
      ]);
  }
}
