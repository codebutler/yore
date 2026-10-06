// Retained semantic article region (#950).

import { Widget } from "./widget.ts";

/**
 * A self-contained piece of reading — a post, a help page — as one column of text blocks.
 *
 * @wren-control icon=book-open size=240x160 min=40x30 event=Click
 * @wren-category Text
 * @wren-container
 */
export class Article extends Widget {
  /** Makes an empty article. */
  constructor() {
    super("article");
  }
}
