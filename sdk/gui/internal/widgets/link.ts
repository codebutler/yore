// Retained Link widget (#950).

import { Widget, accentColor } from "./widget.ts";

/** How a link looks. */
export interface LinkOptions {
  /** Draw it in the accent colour. */
  readonly accented?: boolean;
}

/**
 * A link that opens an address (a web page, a yore: address) when clicked.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Link
 * var home = Link.new("https://yore.computer/", "Yore")
 * ```
 *
 * @wren-control icon=link size=100x20 min=16x12 event=Click
 * @wren-category Text
 */
export class Link extends Widget {
  /** Makes a link to `href` showing `text`. */
  constructor(href = "https://yore.computer/", text = "Link", options: LinkOptions = {}) {
    super("link", "link");
    this.content({ text, externalHref: href }).semantics({ role: "link" });
    // Route activation through retained link bubbling and the desktop URL service.
    this.onLinkEvent(() => ({ type: "ignored" }));
    if (options.accented) this.paintForeground(accentColor());
  }
}
