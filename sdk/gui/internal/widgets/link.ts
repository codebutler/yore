// Retained Link widget (#950).

import { Widget, accentColor } from "./widget.ts";
import type { KeyInput } from "../../../platform/keyboard.ts";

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
  override _keyDefault(sample: KeyInput): "replay" | "native" | "none" {
    return sample.key === "Enter" ? "native" : super._keyDefault(sample);
  }
  /** Makes a link to `href` showing `text`. */
  constructor(href = "https://yore.computer/", text = "Link", options: LinkOptions = {}) {
    super("link", "link");
    this.content({ text, linkHref: href }).semantics({ role: "link", focusable: true });
    // Both renderers report presses; the kernel owns activation and URL routing.
    this.interactions({ press: true });
    this.underline().cursor("pointer");
    if (options.accented) this.paintForeground(accentColor());
  }
}
