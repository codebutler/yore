import { itemAt } from "../../std/array.ts";
// The Skia realization of `pdf-page` (pdf-page-contract.ts), the part that is
// not painting: each page's pixels come from the host engine's `rasterize`
// (drawn off the page's thread) and are painted like an image; its text runs
// (`textRuns`) place Find's highlights and the current one's position (the
// `pdf-page-highlight` report), and are the page's text for the renderer's
// shared selection (text-selection.ts), which a drag selects and copies.
// The painter draws the boxes `overlay` returns over the page.
//
// It reads the host-bound `pdfEngine()`, while PdfPages opens documents with
// its environment's (`sessions.pdf()`, host-services.ts): the two must be the
// same engine, since a document id one opened means nothing to another. The
// desktop's `sessions.pdf()` is `pdfEngine()` (shell/desktop-host-services.ts).

import { pdfEngine, type PdfTextRun } from "../pdf.ts";
import type { CanvasPixels } from "./canvas-values-contract.ts";
import type { PdfHighlightPlacement, PdfPageState } from "./pdf-page-contract.ts";
import {
  boxBounds,
  offsetAt,
  rangeBoxes,
  rangeText,
  runsText,
  type TextBox,
} from "./pdf-text-geometry.ts";
import { wordRange, type SelectableText, type TextRange } from "./text-selection.ts";
import type { WidgetId } from "./types.ts";

/** One box the painter draws over a page, and what it marks. */
export interface PdfOverlayBox {
  readonly box: TextBox;
  readonly kind: "highlight" | "current" | "selection";
}

interface PageEntry {
  state: PdfPageState | null;
  /** What the raster in hand, or the one coming, was drawn for. */
  rasterKey: string | null;
  /** The last raster of this document's page (kept while a new scale draws). */
  raster: { readonly page: string; readonly pixels: CanvasPixels } | null;
  rasterToken: number;
  runsKey: string | null;
  runs: readonly PdfTextRun[] | null;
  /** The highlights/current/reveal last reported (by identity). */
  reported: { highlights: unknown; current: number; reveal: number } | null;
}

export interface SkiaPdfPagesHooks {
  /** A raster or the text's runs arrived: sync images and repaint. */
  changed(): void;
  /** The current highlight came out at `placement` on page `id`. */
  highlight(id: WidgetId, placement: PdfHighlightPlacement): void;
  /** The part of page `id`'s text the shared selection holds. */
  selection(id: WidgetId): TextRange | null;
}

export class SkiaPdfPages {
  readonly #pages = new Map<WidgetId, PageEntry>();
  #disposed = false;

  constructor(private readonly hooks: SkiaPdfPagesHooks) {}

  /** The pixels to paint for page `id` now (null: nothing yet), starting what
   *  `state` needs: a raster at `deviceScale` and, for a text layer, runs. */
  pixels(id: WidgetId, state: PdfPageState, deviceScale: number): CanvasPixels | null {
    const entry = this.#entry(id);
    const previous = entry.state;
    entry.state = state;
    if (state.document === null) {
      entry.rasterKey = entry.runsKey = null;
      entry.raster = null;
      entry.runs = null;
      entry.rasterToken++;
      return null;
    }
    const page = `${String(state.document)}:${String(state.page)}`;
    if (entry.raster && entry.raster.page !== page) entry.raster = null;
    const scale = Math.round(state.scale * deviceScale * 1000) / 1000;
    const rasterKey = `${page}@${String(scale)}`;
    if (entry.rasterKey !== rasterKey) {
      entry.rasterKey = rasterKey;
      const token = ++entry.rasterToken;
      pdfEngine()
        .rasterize(state.document, state.page, scale)
        .then(
          (pixels) => {
            if (this.#disposed || entry.rasterToken !== token) return;
            entry.raster = { page, pixels };
            this.hooks.changed();
          },
          (error: unknown) => {
            if (!this.#disposed && entry.rasterToken === token)
              console.warn("[pdf] Skia raster", state.page, error);
          },
        );
    }
    const runsKey = state.text ? page : null;
    if (entry.runsKey !== runsKey) {
      entry.runsKey = runsKey;
      entry.runs = null;
      if (runsKey !== null)
        void pdfEngine()
          .textRuns(state.document, state.page)
          .then(
            (runs) => {
              if (this.#disposed || entry.runsKey !== runsKey) return;
              entry.runs = runs;
              this.#report(id, entry);
              this.hooks.changed();
            },
            (error: unknown) => {
              console.warn("[pdf] Skia text runs", state.page, error);
            },
          );
    }
    if (
      previous?.highlights !== state.highlights ||
      previous.current !== state.current ||
      previous.reveal !== state.reveal
    )
      this.#report(id, entry);
    return entry.raster?.pixels ?? null;
  }

  /** Reports where the current highlight is, once per change of the page's
   *  highlights, current or reveal — after the runs are in. */
  #report(id: WidgetId, entry: PageEntry): void {
    const state = entry.state;
    if (!state || !entry.runs) return;
    const reported = entry.reported;
    if (
      reported &&
      reported.highlights === state.highlights &&
      reported.current === state.current &&
      reported.reveal === state.reveal
    )
      return;
    entry.reported = {
      highlights: state.highlights,
      current: state.current,
      reveal: state.reveal,
    };
    const range = itemAt(state.highlights, state.current);
    if (!range) return;
    const boxes = rangeBoxes(entry.runs, range, state.scale);
    if (!boxes.length) return;
    const bounds = boxes.map(boxBounds);
    const top = Math.min(...bounds.map((b) => b.top));
    const bottom = Math.max(...bounds.map((b) => b.bottom));
    // Reported after the patch that asked for it has been applied.
    queueMicrotask(() => {
      if (!this.#disposed && this.#pages.get(id) === entry)
        this.hooks.highlight(id, { top, height: bottom - top });
    });
  }

  /** The boxes to draw over page `id`, in CSS pixels from its top left. */
  overlay(id: WidgetId): readonly PdfOverlayBox[] {
    const entry = this.#pages.get(id);
    const state = entry?.state;
    const runs = entry?.runs;
    if (!runs || !state) return [];
    const boxes: PdfOverlayBox[] = [];
    state.highlights.forEach((range, index) => {
      const kind = index === state.current ? "current" : "highlight";
      for (const box of rangeBoxes(runs, range, state.scale)) boxes.push({ box, kind });
    });
    const selection = this.hooks.selection(id);
    if (selection)
      for (const box of rangeBoxes(runs, selection, state.scale))
        boxes.push({ box, kind: "selection" });
    return boxes;
  }

  /** Page `id`'s text for a selection, while its runs are in and it lays its
   *  text out; null otherwise. */
  source(id: WidgetId): SelectableText | null {
    const entry = this.#pages.get(id);
    const runs = entry?.runs;
    if (!runs || !entry.state?.text) return null;
    const text = runsText(runs);
    return {
      length: text.length,
      text: (range) => rangeText(runs, range),
      wordAt: (offset) => wordRange(text, offset),
    };
  }

  /** The offset of page `id`'s text nearest (x, y) from its top left. */
  offsetAt(id: WidgetId, x: number, y: number): number | null {
    const entry = this.#pages.get(id);
    if (!entry?.runs || !entry.state) return null;
    return offsetAt(entry.runs, x, y, entry.state.scale);
  }

  #entry(id: WidgetId): PageEntry {
    let entry = this.#pages.get(id);
    if (!entry) {
      entry = {
        state: null,
        rasterKey: null,
        raster: null,
        rasterToken: 0,
        runsKey: null,
        runs: null,
        reported: null,
      };
      this.#pages.set(id, entry);
    }
    return entry;
  }

  /** Page `id` left the tree. */
  forget(id: WidgetId): void {
    const entry = this.#pages.get(id);
    if (!entry) return;
    entry.rasterToken++;
    entry.runsKey = null;
    this.#pages.delete(id);
  }

  /** The pages it has (a copy: `forget` may follow). */
  ids(): WidgetId[] {
    return [...this.#pages.keys()];
  }

  dispose(): void {
    this.#disposed = true;
    this.#pages.clear();
  }
}
