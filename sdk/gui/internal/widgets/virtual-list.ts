// Retained VirtualList widget (#950).

import { effect, root as ownerRoot, signal, type ReadSignal } from "../../../std/signal.ts";
import { KeyedChildren, WidgetNode } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { EmptyNote } from "./empty-note.ts";
import { ScrollView } from "./scroll-view.ts";
import { widgetKernel } from "../widget-kernel-access.ts";

/** How a virtual list sizes its rows. */
export interface VirtualListOptions {
  /** A row's height in pixels (every row's, unless `measureRows`). */
  readonly estimateSize: number;
  /** Rows kept built beyond each edge of the view (8 by default). */
  readonly overscan?: number;
  /** Measure each row (rows that wrap); fixed-height rows keep the cheaper default. */
  readonly measureRows?: boolean;
}

/** A row scrolled into view that has no widget yet: its place and its key. */
export interface VirtualListRowRequest {
  /** The row's position in the list. */
  readonly index: number;
  /** The row's key. */
  readonly key: string;
}

interface VirtualItem {
  readonly value: string;
  readonly index: number;
}

type T = string;
type K = string;

/** A range of rows: start up to (not including) end. */
export interface IndexRange {
  /** The first row's index. */
  readonly start: number;
  /** The index after the last row. */
  readonly end: number;
}

/**
 * A long list that builds only the rows in view. Give it the rows' keys, in
 * order (`keys`); as a row scrolls into view it asks for its widget through
 * `onRowNeeded`, and `setRow(key, widget)` answers (at once from TypeScript,
 * a moment later from Wren — the row is empty until then). A row keeps its
 * widget while its key stays in the list and it stays near the view.
 *
 * @example
 * ```wren
 * import "gui/lists" for VirtualList
 * import "gui/toolkit" for Label
 * var list = VirtualList.new({"estimateSize": 24})
 * list.onRowNeeded {|e| list.setRow(e.key, Label.new("Row %(e.index)")) }
 * list.keys((0...1000).map {|i| "r%(i)" }.toList)
 * ```
 *
 * @wren-control icon=scroll-vertical size=200x200 min=40x40
 * @wren-category Lists
 */
export class VirtualList extends ScrollView {
  readonly #spacer = new Box().relative().wFull().flexNone();
  readonly #keyed = new KeyedChildren<VirtualItem, K>();
  readonly #nodes = new Map<K, Box>();
  readonly #estimateSize: number;
  readonly #overscan: number;
  readonly #key = (value: T): K => value;
  readonly #rowNeeded: ((request: VirtualListRowRequest) => void)[] = [];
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
      const height = this.#heights.get(this.#key(this.#data[i])) ?? this.#estimateSize;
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

  readonly #count = signal(0);
  /** "No items" while it has no rows. */
  readonly #emptyNote = new EmptyNote(
    () => this.#count.get() === 0,
    (note) => this.relative().child(note),
  );

  /** Makes an empty list. */
  constructor(opts: VirtualListOptions = { estimateSize: 24 }) {
    super();
    this.#measureRows = opts.measureRows ?? false;
    this.#estimateSize = Math.max(1, opts.estimateSize);
    this.#overscan = Math.max(0, Math.floor(opts.overscan ?? 8));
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
  }

  /**
   * The note shown while it has no rows ("" shows none).
   *
   * @wren-design label=Empty_Text
   * @wren-default "No items"
   */
  empty(text: string): this {
    this.#emptyNote.set(text);
    return this;
  }

  /** The note shown while it has no rows. */
  getEmpty(): string {
    return this.#emptyNote.get();
  }

  /** Follows a signal of the note shown while it has no rows (see `empty`). */
  bindEmpty(text: ReadSignal<string>): this {
    return this.own(effect(() => this.empty(text.get())));
  }

  /** Sets the rows: one key per row, in order. Rows whose key stays keep their widget. */
  keys(keys: readonly string[]): this {
    this.#data = keys;
    this.#count.set(keys.length);
    if (this.#measureRows) {
      const present = new Set(keys);
      for (const key of this.#heights.keys()) if (!present.has(key)) this.#heights.delete(key);
      this.#rebuildOffsets();
    }
    this.#clampScroll();
    this.#renderWindow();
    return this;
  }

  /** The rows' keys, in order. */
  getKeys(): string[] {
    return [...this.#data];
  }

  /** `keys()` that follows a signal. */
  bindKeys(source: ReadSignal<readonly string[]>): this {
    return this.own(effect(() => this.keys(source.get())));
  }

  /** Runs when a row comes into view with no widget: answer with `setRow`. */
  onRowNeeded(handler: (request: VirtualListRowRequest) => void): this {
    this.#rowNeeded.push(handler);
    return this;
  }

  /** Shows `widget` as the row `key` (replacing and disposing what it showed). A row out of view ignores it. */
  setRow(key: string, widget: WidgetNode): this {
    const row = this.#nodes.get(key);
    if (!row) {
      widget.dispose();
      return this;
    }
    const old = row.childNodes.slice();
    row.replaceChildren([widget]);
    for (const child of old) if (child !== widget) child.dispose();
    return this;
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

  /** Puts row `index` at the top, seeding measured heights (in row order) so wrapped rows keep their place. */
  restoreTop(index: number, heights: readonly number[]): void {
    if (!this.#data.length) return;
    if (this.#measureRows) {
      for (let i = 0; i < this.#data.length; i++) {
        const height = heights[i] ?? 0;
        const value = this.#data[i];
        if (value !== undefined && height > 0) this.#heights.set(this.#key(value), height);
      }
      this.#rebuildOffsets();
    }
    this.scrollToIndex(index);
    this.#pinnedIndex = Math.max(0, Math.min(this.#data.length - 1, Math.floor(index)));
  }

  /** Scrolls row `index` to the top; whether the view moved. */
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

  /** The rows built now (in view plus the overscan): `start` up to, not including, `end`. */
  visibleRange(): IndexRange {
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
        (item) => this.#key(item.value),
        (item) => {
          const key = this.#key(item.value);
          let row!: Box;
          let disposeScope!: () => void;
          ownerRoot((dispose) => {
            disposeScope = dispose;
            row = new Box()
              .absolute()
              .left(0)
              .right(0)
              .top(this.#offset(item.index))
              .role("listitem");
            widgetKernel(row).layout({
              height: this.#measureRows ? undefined : { unit: "px", value: this.#estimateSize },
            });
            this.#nodes.set(key, row);
            // Asked inside the row's own reactive root: whatever the answer
            // builds (a computed selection wash) lives exactly as long as it.
            const request = { index: item.index, key };
            for (const handler of this.#rowNeeded.slice()) handler(request);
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
          return {
            node: row,
            update: (next: VirtualItem) => {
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
