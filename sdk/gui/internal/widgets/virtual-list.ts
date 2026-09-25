// Retained VirtualList widget (#950).

import { effect, root as ownerRoot, signal, type ReadSignal } from "../../../std/signal.ts";
import { KeyedChildren, WidgetNode } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { ScrollView } from "./scroll-view.ts";

export interface VirtualListOptions<T, K = T> {
  readonly estimateSize: number;
  readonly overscan?: number;
  /** Measure wrapped rows; fixed-height collections keep the cheaper default. */
  readonly measureRows?: boolean;
  readonly key?: (value: T, index: number) => K;
}

interface VirtualItem<T> {
  readonly value: T;
  readonly index: number;
}

/** Virtual collection with optional measured row heights. The renderer reports size and scroll as
 * typed samples; only the visible keyed window exists in the retained tree. */
export class VirtualList<T, K = T> extends ScrollView {
  readonly #spacer = new Box().relative().wFull().flexNone();
  readonly #keyed = new KeyedChildren<VirtualItem<T>, K>();
  readonly #nodes = new Map<K, Box>();
  readonly #estimateSize: number;
  readonly #overscan: number;
  readonly #key: (value: T, index: number) => K;
  readonly #render: (value: ReadSignal<T>, index: ReadSignal<number>) => WidgetNode;
  #data: readonly T[] = [];
  #scrollTop = 0;
  #viewportHeight: number;
  #viewportWidth = 0;
  #contentHeight = 0;
  readonly #heightHandlers: Array<(height: number) => void> = [];
  #range = { start: 0, end: 0 };
  readonly #measureRows: boolean;
  readonly #heights = new Map<K, number>();
  #offsets: number[] = [0];
  #resizeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Row to keep at the top of the viewport while a width change remeasures. */
  #pinnedIndex: number | null = null;

  #rebuildOffsets(): void {
    this.#offsets = [0];
    for (let i = 0; i < this.#data.length; i++) {
      const height = this.#heights.get(this.#key(this.#data[i], i)) ?? this.#estimateSize;
      this.#offsets.push(this.#offsets[i] + height);
    }
  }

  #offset(index: number): number {
    return this.#measureRows ? (this.#offsets[index] ?? 0) : index * this.#estimateSize;
  }

  #indexAt(offset: number): number {
    if (!this.#measureRows) return Math.floor(offset / this.#estimateSize);
    let low = 0;
    let high = this.#data.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (this.#offset(mid + 1) <= offset) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  /** Keep the viewport inside the content after rows or the viewport shrink.
   * A width-change anchor is only an estimate until rows remeasure, so that
   * clamp must keep the pin. A clamp after real measurements, or after the
   * collection shrinks, means the anchor is past the new end. */
  #clampScroll(keepAnchor = false): void {
    const next = Math.min(
      this.#scrollTop,
      Math.max(0, this.#offset(this.#data.length) - this.#viewportHeight),
    );
    if (next === this.#scrollTop) return;
    this.#scrollTop = next;
    if (!keepAnchor) this.#pinnedIndex = null;
    if (this.lifecycle === "mounted") this.scrollTo(0, this.#scrollTop);
  }

  constructor(
    source: ReadSignal<readonly T[]>,
    opts: VirtualListOptions<T, K>,
    render: (value: ReadSignal<T>, index: ReadSignal<number>) => WidgetNode,
  ) {
    super();
    this.#measureRows = opts.measureRows ?? false;
    this.#estimateSize = Math.max(1, opts.estimateSize);
    this.#overscan = Math.max(0, Math.floor(opts.overscan ?? 8));
    this.#key = opts.key ?? ((value) => value as unknown as K);
    this.#render = render;
    this.#viewportHeight = this.#estimateSize * 12;
    this.semantics({ role: "list", focusable: true })
      .thinScrollbar()
      .child(this.#spacer)
      .onScrollEvent((event) => {
        if (event.id !== this.id) return;
        if (event.top !== this.#scrollTop) this.#pinnedIndex = null;
        this.#scrollTop = Math.max(0, event.top);
        this.#renderWindow();
      })
      .onResize((event) => {
        if (event.id !== this.id) return;
        if (this.#measureRows && event.width !== this.#viewportWidth) {
          const anchor = this.#viewportWidth > 0 ? this.#indexAt(this.#scrollTop) : 0;
          this.#viewportWidth = event.width;
          this.#heights.clear();
          this.#rebuildOffsets();
          if (anchor > 0) {
            this.#pinnedIndex = anchor;
            this.#scrollTop = this.#offset(anchor);
            this.scrollTo(0, this.#scrollTop);
          }
        }
        this.#viewportHeight = Math.max(0, event.height);
        this.#clampScroll(this.#pinnedIndex !== null);
        this.#renderWindow();
      });
    this.own(() => {
      clearTimeout(this.#resizeTimer);
      this.#keyed.dispose();
    });
    this.own(
      effect(() => {
        this.#data = source.get();
        if (this.#measureRows) {
          const keys = new Set(this.#data.map(this.#key));
          for (const key of this.#heights.keys()) if (!keys.has(key)) this.#heights.delete(key);
          this.#rebuildOffsets();
        }
        this.#clampScroll();
        this.#renderWindow();
      }),
    );
  }

  override scrollTo(left: number, top: number): this {
    const next = Math.max(0, top);
    // Widget.scrollTo only sends a command. Without this, a restored offset
    // keeps realizing the first rows until a later scroll sample arrives.
    if (next !== this.#scrollTop) {
      this.#scrollTop = next;
      this.#renderWindow();
    }
    return super.scrollTo(left, this.#scrollTop);
  }

  /** Put `index` at the top, seeding measured heights so wrapped rows keep their offset. */
  restoreTop(index: number, heights: readonly number[]): void {
    if (!this.#data.length) return;
    if (this.#measureRows) {
      for (let i = 0; i < this.#data.length; i++) {
        const height = heights[i] ?? 0;
        const value = this.#data[i];
        if (value !== undefined && height > 0) this.#heights.set(this.#key(value, i), height);
      }
      this.#rebuildOffsets();
    }
    this.scrollToIndex(index);
    this.#pinnedIndex = Math.max(0, Math.min(this.#data.length - 1, Math.floor(index)));
  }

  scrollToIndex(index: number): boolean {
    if (!this.#data.length) return false;
    // A later measurement must not yank the viewport back to a row pinned
    // by an earlier width change. Console follow scrolls here.
    this.#pinnedIndex = null;
    const target = Math.max(0, Math.min(this.#data.length - 1, Math.floor(index)));
    this.#scrollTop = Math.min(
      this.#offset(target),
      Math.max(0, this.#offset(this.#data.length) - this.#viewportHeight),
    );
    this.#renderWindow();
    const result = this.invokeRenderer({
      type: "scroll-to",
      id: this.id,
      left: 0,
      top: this.#scrollTop,
    });
    return result.type === "scrolled" && result.moved;
  }

  /** Reports the measured/estimated extent after a collection layout change. */
  onContentHeightChange(handler: (height: number) => void): this {
    this.#heightHandlers.push(handler);
    return this;
  }

  visibleRange(): { readonly start: number; readonly end: number } {
    return { ...this.#range };
  }

  #renderWindow(): void {
    const total = this.#offset(this.#data.length);
    this.#spacer.h(total);
    if (this.#contentHeight !== total) {
      this.#contentHeight = total;
      for (const handler of this.#heightHandlers) handler(total);
    }
    const first = this.#indexAt(this.#scrollTop);
    const visible = this.#measureRows
      ? Math.max(1, this.#indexAt(this.#scrollTop + this.#viewportHeight) - first + 1)
      : Math.max(1, Math.ceil(this.#viewportHeight / this.#estimateSize));
    const start = Math.max(0, first - this.#overscan);
    const end = Math.min(this.#data.length, first + visible + this.#overscan);
    this.#range = { start, end };
    const window = this.#data.slice(start, end).map((value, offset) => ({
      value,
      index: start + offset,
    }));
    this.#spacer.replaceChildren(
      this.#keyed.reconcile(
        window,
        (item) => this.#key(item.value, item.index),
        (item) => {
          const key = this.#key(item.value, item.index);
          const current = signal(item.value);
          const currentIndex = signal(item.index);
          let row!: Box;
          let disposeScope!: () => void;
          ownerRoot((dispose) => {
            disposeScope = dispose;
            row = new Box()
              .absolute()
              .left(0)
              .right(0)
              .top(this.#offset(item.index))
              .layout({
                height: this.#measureRows ? undefined : { unit: "px", value: this.#estimateSize },
              })
              .semantics({ role: "listitem" })
              .child(this.#render(current, currentIndex));
          });
          if (this.#measureRows)
            row.onResize(({ id, height }) => {
              if (id !== row.id) return;
              if (height <= 0 || this.#heights.get(key) === height) return;
              this.#heights.set(key, height);
              if (this.#resizeTimer !== undefined) return;
              this.#resizeTimer = setTimeout(() => {
                this.#resizeTimer = undefined;
                this.#rebuildOffsets();
                if (this.#pinnedIndex !== null) {
                  const top = this.#offset(this.#pinnedIndex);
                  if (top !== this.#scrollTop) {
                    this.#scrollTop = top;
                    this.scrollTo(0, top);
                  }
                }
                this.#clampScroll();
                this.#renderWindow();
              }, 0);
            });
          this.#nodes.set(key, row);
          return {
            node: row,
            update: (next: VirtualItem<T>) => {
              current.set(next.value);
              currentIndex.set(next.index);
              row.top(this.#offset(next.index));
            },
            dispose: () => {
              if (this.#nodes.get(key) === row) this.#nodes.delete(key);
              disposeScope();
            },
          };
        },
      ),
    );
  }
}

export function virtualList<T, K = T>(
  source: ReadSignal<readonly T[]>,
  opts: VirtualListOptions<T, K>,
  render: (value: ReadSignal<T>, index: ReadSignal<number>) => WidgetNode,
): VirtualList<T, K> {
  return new VirtualList(source, opts, render);
}
