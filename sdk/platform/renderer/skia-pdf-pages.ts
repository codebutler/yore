// The Skia realization of `pdf-page` (pdf-page-contract.ts), the part that is
// not painting: each page's pixels come from the host engine's `rasterize`
// (drawn off the page's thread) and are painted like an image; its text runs
// (`textRuns`) place Find's highlights, the current one's position (the
// `pdf-page-highlight` report) and a drag selection, which copies as text.
// The painter draws the boxes `overlay` returns over the page.

import { pdfEngine, type PdfTextRun } from "../pdf.ts";
import type { CanvasPixels } from "./canvas-values-contract.ts";
import type { PdfHighlightPlacement, PdfPageState } from "./pdf-page-contract.ts";
import { boxBounds, offsetAt, rangeBoxes, rangeText, type TextBox } from "./pdf-text-geometry.ts";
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
}

export class SkiaPdfPages {
  readonly #pages = new Map<WidgetId, PageEntry>();
  #selection: { id: WidgetId; anchor: number; focus: number; pointerId: number | null } | null =
    null;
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
      if (this.#selection?.id === id) this.#selection = null;
      return null;
    }
    const page = `${state.document}:${state.page}`;
    if (entry.raster && entry.raster.page !== page) entry.raster = null;
    const scale = Math.round(state.scale * deviceScale * 1000) / 1000;
    const rasterKey = `${page}@${scale}`;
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
      if (this.#selection?.id === id) this.#selection = null;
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
            (error: unknown) => console.warn("[pdf] Skia text runs", state.page, error),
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
    const range = state.highlights[state.current];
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
    if (!entry?.runs || !state) return [];
    const boxes: PdfOverlayBox[] = [];
    state.highlights.forEach((range, index) => {
      const kind = index === state.current ? "current" : "highlight";
      for (const box of rangeBoxes(entry.runs!, range, state.scale)) boxes.push({ box, kind });
    });
    const selection = this.#selection;
    if (selection?.id === id && selection.anchor !== selection.focus) {
      const range = {
        start: Math.min(selection.anchor, selection.focus),
        end: Math.max(selection.anchor, selection.focus),
      };
      for (const box of rangeBoxes(entry.runs, range, state.scale))
        boxes.push({ box, kind: "selection" });
    }
    return boxes;
  }

  /** Whether page `id` lays its text out (a selection can start there). */
  selectable(id: WidgetId): boolean {
    const entry = this.#pages.get(id);
    return !!entry?.runs && !!entry.state?.text;
  }

  /** Starts a selection on page `id` at (x, y) from its top left. */
  beginSelection(id: WidgetId, pointerId: number, x: number, y: number): void {
    const offset = this.#offset(id, x, y);
    if (offset === null) return;
    this.#selection = { id, anchor: offset, focus: offset, pointerId };
    this.hooks.changed();
  }

  /** Moves the selection `pointerId` drags (true when it is one). */
  extendSelection(pointerId: number, x: number, y: number): boolean {
    const selection = this.#selection;
    if (!selection || selection.pointerId !== pointerId) return false;
    const offset = this.#offset(selection.id, x, y);
    if (offset !== null && offset !== selection.focus) {
      selection.focus = offset;
      this.hooks.changed();
    }
    return true;
  }

  /** The drag ends; the selection stays. */
  endSelection(pointerId: number): void {
    if (this.#selection?.pointerId === pointerId) this.#selection.pointerId = null;
  }

  /** The page a selection drag is on, if `pointerId` is dragging one. */
  selecting(pointerId: number): WidgetId | null {
    const selection = this.#selection;
    return selection?.pointerId === pointerId ? selection.id : null;
  }

  clearSelection(): void {
    if (!this.#selection) return;
    this.#selection = null;
    this.hooks.changed();
  }

  /** The selected text ("" when nothing is selected). */
  selectedText(): string {
    const selection = this.#selection;
    const runs = selection ? this.#pages.get(selection.id)?.runs : null;
    if (!selection || !runs) return "";
    return rangeText(runs, {
      start: Math.min(selection.anchor, selection.focus),
      end: Math.max(selection.anchor, selection.focus),
    });
  }

  #offset(id: WidgetId, x: number, y: number): number | null {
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
    if (this.#selection?.id === id) this.#selection = null;
  }

  /** The pages it has (a copy: `forget` may follow). */
  ids(): WidgetId[] {
    return [...this.#pages.keys()];
  }

  dispose(): void {
    this.#disposed = true;
    this.#pages.clear();
    this.#selection = null;
  }
}
