// Retained anchored listbox widget (#950).

import { Style } from "../style.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import {
  Z_BANDS,
  computePlacement,
  type Bounds,
  type Placement,
  type ZBand,
} from "../floating-layer.ts";
import { signal, type Signal } from "../../../std/signal.ts";
import { Widget, accentColor } from "./widget.ts";

export interface ListboxDismissPoint {
  readonly x: number;
  readonly y: number;
}

export type ListboxAnchor = Widget | Bounds | (() => Bounds);

export interface ListboxOptions<T> {
  /** A retained anchor, a captured rectangle, or a fresh rectangle provider. */
  readonly anchor: ListboxAnchor;
  readonly renderRow: (item: T, index: number) => Widget;
  readonly onActivate: (item: T, index: number) => void;
  readonly onHover?: (item: T, index: number) => void;
  readonly canDismissOutside?: (point: ListboxDismissPoint) => boolean;
  readonly onDismiss?: () => void;
  readonly placement?: Placement;
  readonly gap?: number;
  readonly matchWidth?: boolean;
  readonly maxHeight?: number;
  readonly band?: ZBand;
}

export interface ListboxHandle<T> {
  setItems(items: readonly T[]): void;
  setHighlight(index: number): void;
  close(): void;
}

function anchorBounds(anchor: ListboxAnchor): Bounds {
  if (typeof anchor === "function") return anchor();
  if (anchor instanceof Widget) return anchor.measure();
  return anchor;
}

export class Listbox<T> extends Widget {
  readonly #options: ListboxOptions<T>;
  #rows: Widget[] = [];
  #highlights: Signal<boolean>[] = [];
  #highlightIndex = -1;
  #revealed = false;
  #closed = false;
  #unmountOverlay: (() => void) | null = null;
  #cancelHighlight: (() => void) | null = null;

  constructor(options: ListboxOptions<T>) {
    super("popover", "listbox");
    this.#options = options;
    this.own(() => this.#cancelHighlight?.());
    const opensAbove = options.placement === "top-start";
    this.fixed()
      .z(Z_BANDS[options.band ?? "menu"])
      .opacity(0)
      .noPointer()
      .transformOrigin("left", opensAbove ? "bottom" : "top")
      .semantics({ role: "listbox" })
      .interactions({ outsidePress: true });
    if (options.maxHeight !== undefined) this.maxH(options.maxHeight);
    this.onOutsidePress((event) => {
      const point = { x: event.clientX, y: event.clientY };
      if (options.canDismissOutside && !options.canDismissOutside(point)) return;
      options.onDismiss?.();
      this.close();
    });
  }

  /** Mount this standalone listbox through the renderer-owned body boundary. */
  openOverlay(environment: UiEnvironment): this {
    if (this.lifecycle !== "detached" || this.parent) {
      throw new Error("only a detached root listbox can open as an overlay");
    }
    const mounted = environment.mount(this);
    this.#unmountOverlay = () => mounted.dispose();
    return this;
  }

  setItems(items: readonly T[]): this {
    for (const row of this.#rows) row.dispose();
    this.#rows = [];
    this.#highlights = [];

    items.forEach((item, index) => {
      const highlighted = signal(index === this.#highlightIndex);
      const row = this.#options
        .renderRow(item, index)
        .semantics({ role: "option" })
        .bindSelected(highlighted)
        .selectedStyle(new Style().background(accentColor(0.32)).outline(accentColor(0.7), 1, -1))
        .onPointer((event) => {
          if (event.phase === "enter") this.#options.onHover?.(item, index);
          if (event.phase !== "down") return;
          this.#options.onActivate(item, index);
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

  highlight(index: number): this {
    this.#highlightIndex = index >= 0 && index < this.#rows.length ? index : -1;
    this.#applyHighlight();
    return this;
  }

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
    this.#highlights.forEach((value, index) => value.set(index === this.#highlightIndex));
    const row = this.#rows[this.#highlightIndex];
    if (!row) return;
    if (!this.environment) return;
    this.#cancelHighlight = this.environment.services.scheduler.microtask(() => {
      this.#cancelHighlight = null;
      if (row.lifecycle === "mounted") row.scrollIntoView();
    });
  }

  #position(): void {
    const raw = anchorBounds(this.#options.anchor);
    const gap = this.#options.gap ?? 4;
    const anchor = {
      left: raw.left,
      right: raw.right,
      top: raw.top - gap,
      bottom: raw.bottom + gap,
    };
    if (this.#options.matchWidth) this.minW(raw.right - raw.left);
    this.flush();
    const size = this.measure();
    const placed = computePlacement(
      anchor,
      size.width,
      size.height,
      this.#options.placement ?? "bottom-start",
      this.requireEnvironment().services.geometry.read(),
    );
    this.left(placed.left).top(placed.top).pointerEvents("auto");

    if (!this.#revealed) {
      this.#revealed = true;
      if (this.requireEnvironment().services.preferences.read().reducedMotion) {
        this.scale(1).opacity(1);
        return;
      }
      this.motion(["opacity", "transform"], 100, "ease").scale(0.94).flush();
      // A semantic measurement is also the renderer/layout barrier between
      // the opening pose and the resting pose.
      this.measure();
      this.scale(1).opacity(1);
    } else {
      this.opacity(1);
    }
  }
}

/** Open a standalone retained typeahead listbox in the renderer-owned layer. */
export function openListbox<T>(
  options: ListboxOptions<T>,
  environment: UiEnvironment,
): ListboxHandle<T> {
  const listbox = new Listbox({
    ...options,
    placement: options.placement ?? "top-start",
    maxHeight: options.maxHeight ?? Math.round(environment.services.geometry.read().height * 0.6),
    band: options.band ?? "menu",
  }).openOverlay(environment);
  return {
    setItems: (items) => listbox.setItems(items),
    setHighlight: (index) => listbox.highlight(index),
    close: () => listbox.close(),
  };
}
