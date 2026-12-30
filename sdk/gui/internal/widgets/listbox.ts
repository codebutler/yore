// Retained anchored listbox widget (#950).

import { Style } from "../style.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import {
  SLIDE_MS,
  Z_BANDS,
  computePlacement,
  floatingArea,
  largestIn,
  slideFrom,
  type Placement,
  type ZBand,
} from "../floating-layer.ts";
import { signal, type Signal } from "../../../std/signal.ts";
import { Widget, accentColor, px } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { openedBy } from "../opened-by.ts";
import { itemAt } from "../../../std/array.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import { HandlerSlot } from "../listeners.ts";

/** A press outside an open listbox, where it would dismiss it. */
export interface ListboxDismissRequest {
  /** Where, across the screen. */
  readonly x: number;
  /** Where, down the screen. */
  readonly y: number;
  /**
   * Keeps the listbox open: the press does not dismiss it.
   *
   * @wren-local
   */
  preventDefault(): void;
}

/** A row of a listbox, by its index. */
export interface ListboxRowSample {
  /** The row's index, from 0. */
  readonly index: number;
}

/** Where a listbox hangs and how big it may be. */
export interface ListboxOptions {
  /** The widget it hangs from (measured each time the list is placed). */
  readonly anchor: Widget;
  /** Which side of the anchor it opens on ("bottom-start" by default). */
  readonly placement?: Placement;
  /** The gap between the anchor and the list, in pixels (4 by default). */
  readonly gap?: number;
  /** The list is at least as wide as the anchor. */
  readonly matchWidth?: boolean;
  /** The list's tallest, in pixels (it scrolls past that). */
  readonly maxHeight?: number;
  /** The layer it floats in ("menu" by default). */
  readonly band?: ZBand;
}

let make: (options: ListboxOptions) => Listbox;

/**
 * A floating list of rows hung from a widget — a completion or suggestion
 * popup. The program gives the rows (`rows`) and which one is highlighted
 * (`highlight`); the listbox reports a pressed row (`onActivate`), a hovered
 * one (`onHover`), and its dismissal by an outside press (`onDismissRequest`
 * first, which may keep it open, then `onDismiss`). Keys stay with the field
 * that opened it. Open it with `openOverlay()`.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Toolkit, Text
 * var field = Text.new("Type here")
 * var list = Toolkit.openListbox({"anchor": field})
 * list.rows([Text.new("apple"), Text.new("apricot")]).highlight(0)
 * list.onActivate {|e| System.print(e.index) }
 * ```
 */
export class Listbox extends Widget {
  static {
    make = (options) => new Listbox(options);
  }
  readonly #options: ListboxOptions;
  #rows: Widget[] = [];
  #highlights: Signal<boolean>[] = [];
  #highlightIndex = -1;
  #revealed = false;
  #closed = false;
  #unmountOverlay: (() => void) | null = null;
  #cancelHighlight: (() => void) | null = null;
  readonly #activate = new HandlerSlot<(sample: ListboxRowSample) => void>();
  readonly #hover = new HandlerSlot<(sample: ListboxRowSample) => void>();
  readonly #dismissRequest = new HandlerSlot<(request: ListboxDismissRequest) => void>();
  readonly #dismiss = new HandlerSlot<() => void>();

  /** A listbox hung from `options.anchor`, with no rows yet. */
  private constructor(options: ListboxOptions) {
    super("popover", "listbox");
    this.#options = options;
    this.own(() => this.#cancelHighlight?.());
    this.fixed()
      .z(Z_BANDS[options.band ?? "menu"])
      .opacity(0)
      .noPointer()
      .semantics({ role: "listbox" })
      .interactions({ outsidePress: true, keysWithOpener: true });
    if (options.maxHeight !== undefined) this.maxH(options.maxHeight);
    this.onOutsidePressEvent((event) => {
      let kept = false;
      const wasKept = () => kept;
      this.#dismissRequest.get()?.({
        x: event.clientX,
        y: event.clientY,
        preventDefault: () => {
          kept = true;
        },
      });
      if (wasKept()) return;
      this.#dismiss.get()?.();
      this.close();
    });
  }

  /** Opens the listbox on the desktop's floating layer (it must not be in a tree). */
  openOverlay(environment: UiEnvironment): this {
    if (this.lifecycle !== "detached" || this.parent) {
      throw new Error("only a detached root listbox can open as an overlay");
    }
    openedBy(this, this.#options.anchor, Z_BANDS[this.#options.band ?? "menu"]);
    const mounted = environment.mount(this);
    this.#unmountOverlay = () => {
      mounted.dispose();
    };
    return this;
  }

  /** The rows to show, top to bottom (the listbox owns them until the next call). */
  rows(rows: readonly Widget[]): this {
    for (const row of this.#rows) row.dispose();
    this.#rows = [];
    this.#highlights = [];

    rows.forEach((row, index) => {
      const highlighted = signal(index === this.#highlightIndex);
      widgetKernel(row)
        .semantics({ role: "option" })
        .bindSelected(highlighted)
        .selectedStyle(new Style().background(accentColor(0.32)).outline(accentColor(0.7), 1, -1))
        .onPointer((event) => {
          if (event.phase === "enter") this.#hover.get()?.({ index });
          if (event.phase !== "down" || event.button !== 0) return;
          this.#activate.get()?.({ index });
          return { type: "consume" };
        });
      this.child(row);
      this.#rows.push(row);
      this.#highlights.push(highlighted);
    });

    if (this.lifecycle === "mounted") this.#position();
    this.#applyHighlight();
    return this;
  }

  /** Highlights a row (-1: none) and scrolls it into view. */
  highlight(index: number): this {
    this.#highlightIndex = index >= 0 && index < this.#rows.length ? index : -1;
    this.#applyHighlight();
    return this;
  }

  /** The highlighted row's index (-1: none). */
  getHighlight(): number {
    return this.#highlightIndex;
  }

  /** A row was pressed. */
  onActivate(handler: (sample: ListboxRowSample) => void): this {
    this.#activate.set(handler);
    return this;
  }

  /** The pointer moved onto a row. */
  onHover(handler: (sample: ListboxRowSample) => void): this {
    this.#hover.set(handler);
    return this;
  }

  /** A press outside would dismiss the listbox; `preventDefault()` keeps it open. */
  onDismissRequest(handler: (request: ListboxDismissRequest) => void): this {
    this.#dismissRequest.set(handler);
    return this;
  }

  /** An outside press dismissed the listbox (it closes next). */
  onDismiss(handler: () => void): this {
    this.#dismiss.set(handler);
    return this;
  }

  /** Closes the listbox. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    const unmount = this.#unmountOverlay;
    this.#unmountOverlay = null;
    if (unmount) unmount();
    else this.dispose();
  }

  #applyHighlight(): void {
    this.#cancelHighlight?.();
    this.#cancelHighlight = null;
    this.#highlights.forEach((value, index) => {
      value.set(index === this.#highlightIndex);
    });
    const row = itemAt(this.#rows, this.#highlightIndex);
    if (!row) return;
    if (!this.environment) return;
    this.#cancelHighlight = this.environment.services.scheduler.microtask(() => {
      this.#cancelHighlight = null;
      if (row.lifecycle === "mounted") row.scrollIntoView();
    });
  }

  #position(): void {
    // An anchor that is not on screen (a field built but never shown) has
    // no place to hang the listbox from; it stays where it is.
    if (this.#options.anchor.lifecycle !== "mounted") return;
    const raw = this.#options.anchor.measure();
    const gap = this.#options.gap ?? 4;
    const anchor = {
      left: raw.left,
      right: raw.right,
      top: raw.top - gap,
      bottom: raw.bottom + gap,
    };
    if (this.#options.matchWidth) this.minW(raw.right - raw.left);
    // Inside the area it may lie in, in its own coordinates (`floatingArea`).
    const viewport = floatingArea(this, this.requireEnvironment(), raw);
    const { maxHeight } = this.#options;
    if (maxHeight !== undefined) this.maxH(Math.min(maxHeight, largestIn(viewport).height));
    this.flush();
    const size = this.measure();
    const inArea = computePlacement(
      {
        left: anchor.left - viewport.left,
        right: anchor.right - viewport.left,
        top: anchor.top - viewport.top,
        bottom: anchor.bottom - viewport.top,
      },
      size.width,
      size.height,
      this.#options.placement ?? "bottom-start",
      viewport,
    );
    const placed = { left: inArea.left + viewport.left, top: inArea.top + viewport.top };
    flagLog(
      "yore.gui.listboxDebug",
      "listbox",
      "position",
      JSON.stringify({ anchor, size, viewport, placed }),
    );
    this.left(placed.left).top(placed.top).pointerEvents("auto");

    if (!this.#revealed) {
      this.#revealed = true;
      // It slides out of its anchor as a popover does (`enter` keeps still
      // under reduced motion); it closes at once, as a completion must.
      const from = slideFrom(anchor, {
        left: placed.left,
        top: placed.top,
        right: placed.left + size.width,
        bottom: placed.top + size.height,
      });
      this.opacity(1).enter(
        { opacity: 0, translateX: px(from.x), translateY: px(from.y) },
        SLIDE_MS,
      );
    } else {
      this.opacity(1);
    }
  }
}

/**
 * Opens a listbox on the desktop's floating layer, above its anchor by
 * default, at most 60% of the screen tall.
 *
 * @example
 * ```ts
 * import { Text, openListbox } from "../../sdk/gui/toolkit.ts";
 * import { environmentOf } from "../../sdk/gui/environment.ts";
 * const field = new Text("Type here");
 * const list = openListbox({ anchor: field }, environmentOf(field));
 * list.rows([new Text("apple")]).onActivate(({ index }) => console.log(index));
 * ```
 */
export function openListbox(options: ListboxOptions, environment: UiEnvironment): Listbox {
  return make({
    ...options,
    placement: options.placement ?? "top-start",
    maxHeight: options.maxHeight ?? Math.round(environment.services.geometry.read().height * 0.6),
    band: options.band ?? "menu",
  }).openOverlay(environment);
}
