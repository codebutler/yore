// PrintHost — prints content that is never shown on screen (roadmap I15's
// `Widget.print()`, for documents a program composes only to print them:
// Wrench's code listing and its run-time `Printer`).
//
// `Widget.print()` masks the desktop down to one live subtree. Content built
// only for paper needs a place in the live tree that does not paint: this box
// is 0×0, clipped and inert, so on screen nothing shows, nothing is focusable
// and nothing is read aloud. When its content prints, the host is an ANCESTOR
// of the printed subtree, and the print sheet un-clamps every ancestor (static,
// auto-sized, overflow visible) — so the content flows at the page's width and
// paginates like any other printed subtree. No app writes print CSS.
//
// The last printed content is kept until the next print (or disposal): the
// browser prints synchronously, but the `yore.print.hold` debugging flag leaves
// the print standing for inspection, and it must still have something to show.

import type { PrintOptions } from "../../../platform/renderer/types.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { Box } from "./box.ts";

/**
 * An invisible place to build what is only for paper (a report, a listing): `printContent` puts content in it and prints it without ever showing it.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for PrintHost, Label
 * var host = PrintHost.new()
 * ```
 *
 * @wren-control icon=printer size=24x24 min=8x8
 * @wren-category Common
 */
export class PrintHost extends Box {
  #content: WidgetNode | null = null;

  /** Makes an empty, zero-size host. */
  constructor() {
    super();
    this.absolute().left(0).top(0).w(0).h(0).clip().inert();
  }

  /** Print `content` without ever showing it. It replaces — and disposes —
   *  whatever the previous print left here. The host must be mounted. */
  printContent(content: WidgetNode, options: PrintOptions = {}): this {
    this.#release();
    this.#content = content;
    this.child(content);
    content.print(options);
    return this;
  }

  /** Drop the last printed content now (it is otherwise kept until the next
   *  print, for the print-hold flag). */
  clearContent(): this {
    this.#release();
    return this;
  }

  /** Disposes the host and what it last printed. */
  override dispose(): void {
    this.#release();
    super.dispose();
  }

  #release(): void {
    const previous = this.#content;
    this.#content = null;
    // Disposal detaches it from this host too.
    previous?.dispose();
  }
}
