// Retained VirtualList widget (#950).

import { effect, root as ownerRoot, signal, type ReadSignal } from "../reactive.ts";
import { RetainedKeyedChildren, RetainedNode } from "../retained.ts";
import { RBox } from "./box.ts";
import { RScrollView } from "./scroll-view.ts";

export interface RVirtualListOptions<T, K = T> {
  readonly estimateSize: number;
  readonly overscan?: number;
  readonly key?: (value: T, index: number) => K;
}

interface RVirtualItem<T> {
  readonly value: T;
  readonly index: number;
}

/** Fixed-row virtual collection. The renderer reports size and scroll as
 * typed samples; only the visible keyed window exists in the retained tree. */
export class RVirtualList<T, K = T> extends RScrollView {
  readonly #spacer = new RBox().relative().wFull().flexNone();
  readonly #keyed = new RetainedKeyedChildren<RVirtualItem<T>, K>();
  readonly #nodes = new Map<K, RBox>();
  readonly #estimateSize: number;
  readonly #overscan: number;
  readonly #key: (value: T, index: number) => K;
  readonly #render: (value: ReadSignal<T>, index: ReadSignal<number>) => RetainedNode;
  #data: readonly T[] = [];
  #scrollTop = 0;
  #viewportHeight: number;
  #range = { start: 0, end: 0 };

  constructor(
    source: ReadSignal<readonly T[]>,
    opts: RVirtualListOptions<T, K>,
    render: (value: ReadSignal<T>, index: ReadSignal<number>) => RetainedNode,
  ) {
    super();
    this.#estimateSize = Math.max(1, opts.estimateSize);
    this.#overscan = Math.max(0, Math.floor(opts.overscan ?? 8));
    this.#key = opts.key ?? ((value) => value as unknown as K);
    this.#render = render;
    this.#viewportHeight = this.#estimateSize * 12;
    this.semantics({ role: "list", focusable: true })
      .thinScrollbar()
      .child(this.#spacer)
      .onScrollEvent((event) => {
        this.#scrollTop = Math.max(0, event.top);
        this.#renderWindow();
      })
      .onResize((event) => {
        this.#viewportHeight = Math.max(0, event.height);
        this.#renderWindow();
      });
    this.own(() => this.#keyed.dispose());
    this.own(
      effect(() => {
        this.#data = source.get();
        this.#scrollTop = Math.min(
          this.#scrollTop,
          Math.max(0, this.#data.length * this.#estimateSize - this.#viewportHeight),
        );
        this.#renderWindow();
      }),
    );
  }

  scrollToIndex(index: number): void {
    if (!this.#data.length) return;
    const target = Math.max(0, Math.min(this.#data.length - 1, Math.floor(index)));
    this.#scrollTop = Math.min(
      target * this.#estimateSize,
      Math.max(0, this.#data.length * this.#estimateSize - this.#viewportHeight),
    );
    this.#renderWindow();
    this.scrollTo(0, this.#scrollTop);
  }

  visibleRange(): { readonly start: number; readonly end: number } {
    return { ...this.#range };
  }

  #renderWindow(): void {
    const total = this.#data.length * this.#estimateSize;
    this.#spacer.h(total);
    const first = Math.floor(this.#scrollTop / this.#estimateSize);
    const visible = Math.max(1, Math.ceil(this.#viewportHeight / this.#estimateSize));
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
          let row!: RBox;
          let disposeScope!: () => void;
          ownerRoot((dispose) => {
            disposeScope = dispose;
            row = new RBox()
              .absolute()
              .left(0)
              .right(0)
              .top(item.index * this.#estimateSize)
              .h(this.#estimateSize)
              .semantics({ role: "listitem" })
              .child(this.#render(current, currentIndex));
          });
          this.#nodes.set(key, row);
          return {
            node: row,
            update: (next: RVirtualItem<T>) => {
              current.set(next.value);
              currentIndex.set(next.index);
              row.top(next.index * this.#estimateSize);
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
  opts: RVirtualListOptions<T, K>,
  render: (value: ReadSignal<T>, index: ReadSignal<number>) => RetainedNode,
): RVirtualList<T, K> {
  return new RVirtualList(source, opts, render);
}
