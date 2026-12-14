import { requiredValue } from "../invariant.ts";
import { root, untrack } from "../../../std/signal.ts";
import { TileWindow } from "../tile-window.ts";
import { Box } from "./box.ts";
import { Widget } from "./widget.ts";
import { HandlerSlot } from "../listeners.ts";

interface TileRecord {
  readonly id: string;
  content: Widget | null;
}

function pixels(value: number, positive = false): number {
  if (!Number.isFinite(value) || (positive ? value <= 0 : value < 0))
    throw new Error("Tile geometry requires finite, nonnegative pixels (sizes must be positive)");
  return value;
}

/**
 * A scrolling layout of fixed-size tiles, realized only near the viewport.
 * Content owns its appearance, focus and selection. Keep item state in the
 * model: content is disposed outside the window and built again on return
 * unless `onTileRecycle` is set to rebind leaving tiles in place.
 *
 * @example
 * ```wren
 * import "gui/lists" for TileGrid
 * import "gui/toolkit" for Text
 * var grid = TileGrid.new().tileSize(80, 32)
 * grid.onTileNeeded {|e| e.tile.child(Text.new(e.id)) }
 * grid.keys(["One", "Two", "Three"])
 * ```
 *
 * @wren-control icon=grid-2x2 size=240x160 min=32x32 toolbox=hidden
 * @wren-category Lists
 */
export class TileGrid extends Widget {
  #items: TileRecord[] = [];
  readonly #needed = new HandlerSlot<(id: string, tile: Widget) => void>();
  readonly #recycle = new HandlerSlot<(id: string, tile: Widget) => void>();
  readonly #recycleDisposers = new WeakMap<Widget, () => void>();
  readonly #window: TileWindow<TileRecord> = new TileWindow<TileRecord>(
    this,
    () => this.#items,
    (record) => {
      const content = root((dispose) => {
        const tile = new Box()
          .w(this.#window.width)
          .h(requiredValue(this.#window.height, "tile-grid.ts: expected this.#window.height"));
        try {
          this.#needed.get()?.(record.id, tile);
          return tile.own(() => {
            this.#recycleDisposers.get(tile)?.();
            this.#recycleDisposers.delete(tile);
            dispose();
          });
        } catch (error) {
          this.#recycleDisposers.get(tile)?.();
          this.#recycleDisposers.delete(tile);
          dispose();
          throw error;
        }
      });
      record.content = content;
      return content;
    },
    (record) => {
      record.content?.dispose();
      record.content = null;
    },
    () => {
      const handler = this.#recycle.get();
      if (!handler) return undefined;
      return (content, next, previous) => {
        this.#recycleDisposers.get(content)?.();
        this.#recycleDisposers.delete(content);
        root((dispose) => {
          try {
            handler(next.id, content);
            this.#recycleDisposers.set(content, dispose);
          } catch (error) {
            dispose();
            throw error;
          }
        });
        if (previous.content === content) previous.content = null;
        next.content = content;
      };
    },
  );

  /** An empty grid with 32 px square tiles. */
  constructor() {
    super("box");
    this.#window.width = 32;
    this.#window.height = 32;
    this.#window.gap = 4;
    this.#window.inset = this.#window.bottomInset = 8;
    this.#window.overscan = 200;
    this.grow().minW(0).minH(0).scroll().relative();
    this.onOwnScroll((event) => {
      this.#window.scrollTop = event.top;
      this.#window.scrollLeft = event.left;
      this.#refresh();
    });
    this.onResize((event) => {
      if (event.id !== this.id) return;
      this.#window.viewportWidth = event.width;
      this.#window.viewportHeight = event.height;
      this.#refresh();
    });
    this.own(() => {
      this.#window.stop();
    });
  }

  /** Sets the uniform tile width and height, in pixels (32 × 32 by default). */
  tileSize(width: number, height: number): this {
    const w = pixels(width, true),
      h = pixels(height, true);
    this.#window.width = w;
    this.#window.height = h;
    this.#refresh();
    return this;
  }

  /** The space between tiles, in pixels (4 by default). */
  tileGap(value: number): this {
    this.#window.gap = pixels(value);
    this.#refresh();
    return this;
  }

  /** The space between tiles, in pixels (`tileGap`). */
  getTileGap(): number {
    return this.#window.gap;
  }

  /** Space around the whole grid, in pixels (8 by default). */
  tileInset(value: number): this {
    this.#window.inset = this.#window.bottomInset = pixels(value);
    this.#refresh();
    return this;
  }

  /** The space around the whole grid, in pixels (`tileInset`). */
  getTileInset(): number {
    return this.#window.inset;
  }

  /** Pixels of content to keep beyond each viewport edge (200 by default). */
  overscan(value: number): this {
    this.#window.overscan = pixels(value);
    this.#refresh();
    return this;
  }

  /** The pixels of content kept beyond each viewport edge (`overscan`). */
  getOverscan(): number {
    return this.#window.overscan ?? 0;
  }

  /** Column count from the last observed viewport size. */
  columnCount(): number {
    return this.#window.columns();
  }

  /** Fills each realized tile. Content is disposed when it leaves the window
   * unless `onTileRecycle` rebinds it; keep selection and other item state in
   * the model. Set this before `keys`. */
  onTileNeeded(handler: (id: string, tile: Widget) => void): this {
    this.#needed.set(handler);
    return this.keys(this.#items.map((record) => record.id));
  }

  /**
   * Rebinds a tile that left the window to a new id instead of disposing and
   * rebuilding it. When set, `onTileNeeded` runs only when no leaving tile is
   * available to reuse; `onTileRecycle` runs under a fresh reactive child root
   * owned by the tile, disposing the previous recycle's root on the next
   * recycle and when the tile is disposed so any `bind*`, computed, or effect
   * created in `onTileRecycle` replaces rather than stacks. Reactive effects
   * created in `onTileNeeded` remain tied to the original id for the tile's
   * lifetime, so a recycling program must rebind everything id-dependent in
   * `onTileRecycle` and avoid closing `onTileNeeded` effects over the initial
   * id. Set this alongside `onTileNeeded` before `keys`.
   *
   * @wren-ts-only The tile's new content must be bound before the frame presents, and a Wren
   * block runs on a later turn.
   */
  onTileRecycle(handler: (id: string, tile: Widget) => void): this {
    this.#recycle.set(handler);
    return this;
  }

  /** Replaces the model with unique keys. Only nearby tiles ask for content. */
  keys(ids: readonly string[]): this {
    if (new Set(ids).size !== ids.length) throw new Error("duplicate tile grid id");
    untrack(() => {
      this.#window.stop();
      this.#items = ids.map((id) => ({ id, content: null }));
      this.#window.start();
      // The spacer fills the scroll client box, excluding any scrollbar gutter.
      const spacer = requiredValue(
        this.#window.spacer,
        "tile-grid.ts: expected this.#window.spacer",
      );
      spacer.onResize((event) => {
        if (event.id !== spacer.id || event.width === this.#window.viewportWidth) return;
        this.#window.viewportWidth = event.width;
        this.#refresh();
      });
      this.#refresh();
    });
    return this;
  }

  /** The tiles' ids, in order (`keys`). */
  getKeys(): string[] {
    return this.#items.map((item) => item.id);
  }

  /** Brings a model index into view, realizing it before returning. */
  revealIndex(index: number): boolean {
    if (!Number.isInteger(index) || index < 0 || index >= this.#items.length) return false;
    this.#window.reveal(index, this.#window.inset);
    return true;
  }

  /** Brings the item with this id into view. */
  reveal(id: string): boolean {
    return this.revealIndex(this.#items.findIndex((record) => record.id === id));
  }

  #refresh(): void {
    this.#window.sizeSpacer();
    this.#window.scrollTop = Math.min(
      this.#window.scrollTop,
      Math.max(0, this.#window.contentHeight - this.#window.viewportHeight),
    );
    this.#window.render();
  }
}
