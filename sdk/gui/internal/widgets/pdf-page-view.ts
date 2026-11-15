// One page of an open PDF, drawn at a scale: the renderer capability under
// PdfPages (renderer/pdf-page-contract.ts). Its box is the
// caller's (page size × scale); the realization rasterizes the page into it,
// lays its text out for selection and marks the ranges it is given. It is the
// toolkit's own part, not a program widget.

import type { PdfDocumentId } from "../../../platform/pdf.ts";
import {
  PDF_PAGE_DEFAULT,
  type PdfHighlightPlacement,
  type PdfPageState,
  type PdfTextRange,
} from "../../../platform/renderer/pdf-page-contract.ts";
import { Widget } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { requiredItem } from "../../../std/array.ts";

export class PdfPageView extends Widget {
  #state: PdfPageState = PDF_PAGE_DEFAULT;

  constructor() {
    super("pdf-page");
    this.relative().flexNone();
    this.#focusable(true);
  }

  /** A page whose text can be selected takes focus when pressed (not by
   *  Tab), so a copy chord reaches the renderer that holds its selection. */
  #focusable(on: boolean): void {
    widgetKernel(this).semantics({ focusable: on, tabIndex: on ? -1 : undefined });
  }

  #commit(changes: Partial<PdfPageState>): this {
    this.#state = { ...this.#state, ...changes };
    return this.content({ pdfPage: this.#state });
  }

  /** Draws a page of a document at a scale (a null document: nothing). */
  show(document: PdfDocumentId | null, page: number, scale: number): this {
    const s = this.#state;
    if (s.document === document && s.page === page && s.scale === scale) return this;
    return this.#commit({ document, page, scale });
  }

  /** Whether the page's text is laid out over it (selection, highlights). */
  textLayer(on: boolean): this {
    if (this.#state.text === on) return this;
    this.#focusable(on);
    return this.#commit({ text: on });
  }

  /** Marks ranges of the page's text; `current` is the one shown as current. */
  highlights(ranges: readonly PdfTextRange[], current: number): this {
    const s = this.#state;
    if (s.current === current && sameRanges(s.highlights, ranges)) return this;
    return this.#commit({ highlights: ranges, current });
  }

  /** Asks where the current highlight is (reported by `onHighlight`). */
  reveal(): this {
    return this.#commit({ reveal: this.#state.reveal + 1 });
  }

  /** Where the current highlight came out, from the page's top. */
  onHighlight(handler: (placement: PdfHighlightPlacement) => void): this {
    return this.onPdfPageHighlightEvent((event) => {
      handler(event.placement);
    });
  }
}

function sameRanges(a: readonly PdfTextRange[], b: readonly PdfTextRange[]): boolean {
  return (
    a.length === b.length &&
    a.every((r, i) => r.start === requiredItem(b, i).start && r.end === requiredItem(b, i).end)
  );
}
