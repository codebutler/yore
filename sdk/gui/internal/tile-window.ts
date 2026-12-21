// Shared realization/geometry for TileGrid and IconGrid. The owner supplies
// content and its lifetime policy; this controller owns only placement frames.
import { uniformWindow } from "./row-window.ts";
import { untrack } from "../../std/signal.ts";
import { noteTurn, timeTurn } from "../../platform/turn-watch.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { Box } from "./widgets/box.ts";
import { requiredItem } from "../../std/array.ts";
import type { Widget } from "./widgets/widget.ts";

/** A scroll step is prefetched this many steps ahead in its direction: a cold
 *  icon takes 2–3 frames to arrive, so a fling faster than the fixed overscan
 *  would otherwise show tiles before their icons. */
const LEAD_STEPS = 4;

/** How many rows of tiles outside the viewport one render builds. The rest
 *  of the overscan and lead follow in later renders, a turn apart: a scroll
 *  that jumps a viewport then builds what it shows in its own turn and
 *  prefetches around it afterwards, and a steady scroll (a row or two a
 *  frame) still prefetches as fast as it moves. */
const PREFETCH_ROWS = 2;

/** How many rows of tiles that left the window one render disposes. A jump
 *  leaves a viewport of them behind; the rest stay, out of view, for the
 *  renders that follow. */
const RETIRE_ROWS = 4;

/** How long after a render the next one builds and retires what it left: a
 *  scroll's next step comes sooner and does it on its way. */
const FOLLOW_UP_MS = 40;

export interface TileFrame<T> {
  frame: Box;
  record: T;
  index: number;
  content: Widget;
}

export class TileWindow<T> {
  width = 80;
  // IconGrid measures rows; TileGrid supplies a fixed height.
  height: number | null = null;
  gap = 8;
  inset = 10;
  // Preserve IconGrid's existing trailing gap in its scroll extent.
  bottomInset = 18;
  // null retains IconGrid's one row before / two rows after. Otherwise pixels.
  overscan: number | null = null;
  viewportWidth = 320;
  viewportHeight = 200;
  scrollLeft = 0;
  scrollTop = 0;
  rowHeight = 32;
  spacer: Box | null = null;
  frames: TileFrame<T>[] = [];
  readonly #held = new Map<T, number>();
  #spacerHeight = -1;
  // Extra overscan in the direction of the last scroll steps, in pixels: how
  // far LEAD_STEPS steps reach past the fixed overscan, at most one viewport. It eases off over a
  // few slower steps instead of dropping, so a brief slowdown does not
  // dispose and rebuild the tiles just prefetched.
  #lead = 0;
  #leadDown = true;
  #lastTop: number | null = null;
  /** The render that builds the prefetch rows the last one left out. */
  #more: ReturnType<typeof setTimeout> | null = null;
  constructor(
    readonly host: Widget,
    readonly items: () => readonly T[],
    readonly make: (record: T) => Widget,
    readonly drop: (record: T) => void,
    readonly recycle?: () => ((content: Widget, next: T, previous: T) => void) | undefined,
  ) {}

  columns(): number {
    return Math.max(
      1,
      Math.floor((this.viewportWidth - 2 * this.inset + this.gap) / (this.width + this.gap)),
    );
  }

  sizeSpacer(): void {
    if (!this.spacer) return;
    if (this.height !== null) this.rowHeight = this.height + this.gap;
    const rows = Math.ceil(this.items().length / this.columns());
    const height = rows
      ? this.inset + this.bottomInset + rows * this.rowHeight - this.gap
      : 2 * this.inset;
    if (height === this.#spacerHeight) return;
    this.#spacerHeight = height;
    this.spacer.h(height);
  }

  get contentHeight(): number {
    return Math.max(0, this.#spacerHeight);
  }

  start(extras: readonly Widget[] = []): void {
    this.host.flexCol().relative().p(0);
    this.spacer = new Box().relative().minW(0).flexNone();
    this.#spacerHeight = -1;
    this.host.replaceChildren([this.spacer, ...extras]);
    this.render();
  }

  stop(): void {
    this.#held.clear();
    for (const entry of this.frames) this.#remove(entry);
    this.frames = [];
    this.spacer?.dispose();
    this.spacer = null;
    this.rowHeight = this.height === null ? 32 : this.height + this.gap;
    this.#lead = 0;
    this.#lastTop = null;
    if (this.#more !== null) clearTimeout(this.#more);
    this.#more = null;
  }

  #remove(entry: TileFrame<T>): void {
    if (entry.content.parent === entry.frame) entry.frame.remove(entry.content);
    entry.frame.dispose();
    this.drop(entry.record);
  }

  render(): void {
    // A caller's reactive effect must not subscribe to the content factory.
    untrack(() => {
      timeTurn("tiles", () => {
        this.#render();
      });
    });
  }

  #render(): void {
    if (!this.spacer) return;
    this.sizeSpacer();
    const items = this.items();
    const columns = this.columns();
    const step = this.#followScroll();
    const rebind = this.recycle?.();
    const overscan =
      this.overscan === null
        ? { before: 1, after: 2 }
        : {
            before: Math.ceil((this.overscan + (this.#leadDown ? 0 : this.#lead)) / this.rowHeight),
            after: Math.ceil((this.overscan + (this.#leadDown ? this.#lead : 0)) / this.rowHeight),
          };
    // Fixed tiles begin after the inset. Keep IconGrid's measured-row window
    // origin unchanged, but include partially visible fixed rows at zero
    // overscan. Room for a row more than the viewport holds covers a
    // partial row at the top at any offset, so the window's end moves only
    // when its start does: a scroll turns rows over once a row, not twice
    // (a row leaving the top and one entering the bottom in different steps).
    const offset = this.height === null ? 0 : this.inset;
    const range = uniformWindow(
      Math.ceil(items.length / columns),
      this.scrollTop,
      this.viewportHeight + this.rowHeight,
      this.rowHeight,
      offset,
      overscan,
    );
    const start = range.start * columns;
    const end = Math.min(items.length, range.end * columns);
    const retained = new Map<number, TileFrame<T>>();
    const held: TileFrame<T>[] = [];
    // Tiles that left the window and wait for a later render to dispose
    // them. One whose record is no longer the model's goes at once.
    const leaving: TileFrame<T>[] = [];
    const recyclable: TileFrame<T>[] = [];
    const toRemove: TileFrame<T>[] = [];
    // A window with no overscan keeps exactly what it shows.
    let retire = this.overscan ? RETIRE_ROWS * columns : Infinity;
    for (const entry of this.frames) {
      if (entry.frame.lifecycle === "disposed") continue;
      const current = items[entry.index] === entry.record;
      if (current && entry.index >= start && entry.index < end) retained.set(entry.index, entry);
      else if (current && this.#held.has(entry.record)) held.push(entry);
      else if (rebind && current && entry.content.lifecycle !== "disposed") recyclable.push(entry);
      else if (current && retire <= 0) leaving.push(entry);
      else {
        retire--;
        noteTurn("tiles.disposed");
        toRemove.push(entry);
      }
    }
    if (recyclable.length > 1) recyclable.sort((a, b) => a.index - b.index);
    let poolHead = 0;
    // Never more waiting than the window itself holds: a long fling leaves
    // a viewport behind on every step.
    while (leaving.length > end - start) {
      const entry = leaving.shift();
      if (!entry) break;
      noteTurn("tiles.disposed");
      toRemove.push(entry);
    }
    noteTurn("tiles.kept", retained.size);
    const nextFrames: TileFrame<T>[] = [];
    const missing: number[] = [];
    for (let index = start; index < end; index++) {
      const entry = retained.get(index);
      if (entry) {
        this.#place(entry, columns);
        nextFrames.push(entry);
      } else {
        missing.push(index);
      }
    }
    let deferred = 0;
    const addedEntries: TileFrame<T>[] = [];
    let builtOrRecycled = false;
    try {
      if (missing.length) {
        // How far a tile's row is outside the viewport: 0 in view, positive
        // below, negative above.
        const outside = (index: number) => {
          const top = this.inset + Math.floor(index / columns) * this.rowHeight;
          const below = top - (this.scrollTop + this.viewportHeight);
          if (below >= 0) return below + 1;
          const above = this.scrollTop - (top + (this.height ?? this.rowHeight));
          return above >= 0 ? -(above + 1) : 0;
        };
        let prefetch = Infinity;
        if (this.overscan !== null) {
          // Request visible resources before the prefetch rows, including when
          // scrolling upward into a previously unrealized range; then the rows
          // the scroll is heading for, nearest first.
          if (missing.length > 1) {
            const order = (index: number) => {
              const distance = outside(index);
              if (distance === 0) return 0;
              const ahead = distance > 0 === this.#leadDown;
              return Math.abs(distance) + (ahead ? 0 : 1e9);
            };
            const rank = new Map(missing.map((index) => [index, order(index)]));
            missing.sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0) || a - b);
          }
          prefetch = PREFETCH_ROWS * columns;
        }
        for (const index of missing) {
          if (prefetch !== Infinity && outside(index) !== 0) {
            if (prefetch <= 0) {
              deferred++;
              continue;
            }
            prefetch--;
          }
          const record = requiredItem(items, index);
          let entry: TileFrame<T> | undefined;
          if (rebind && poolHead < recyclable.length) {
            // Reuse the farthest-away leaving tile so a brief reversal keeps
            // nearby rows intact; keep its frame attached to avoid child-list
            // mutations, Yoga restructuring, and widget disposal churn.
            const recycled = this.#leadDown
              ? requiredItem(recyclable, poolHead++)
              : recyclable.pop();
            if (!recycled) throw new Error("TileWindow recycle pool unexpectedly empty");
            (recycled.frame._root ?? recycled.frame._detachedRoot)?.cancelInput(recycled.frame);
            const isDisposed = (widget: Widget): boolean => widget.lifecycle === "disposed";
            if (isDisposed(recycled.frame) || isDisposed(recycled.content)) {
              noteTurn("tiles.disposed");
              toRemove.push(recycled);
            } else {
              const previous = recycled.record;
              try {
                timeTurn("tiles.recycle", () => {
                  rebind(recycled.content, record, previous);
                });
                if (isDisposed(recycled.frame) || isDisposed(recycled.content)) {
                  noteTurn("tiles.disposed");
                  toRemove.push(recycled);
                } else {
                  recycled.record = record;
                  recycled.index = index;
                  noteTurn("tiles.recycled");
                  this.#place(recycled, columns);
                  entry = recycled;
                }
              } catch (error) {
                console.error("[tile-window] recycle handler threw; falling back to make:", error);
                noteTurn("tiles.disposed");
                toRemove.push(recycled);
              }
            }
          }
          if (!entry) {
            const content = timeTurn("tiles.make", () => this.make(record));
            const frame = new Box().absolute().w(this.width).child(content);
            if (this.height === null) {
              frame.onResize((event) => {
                if (
                  this.height !== null ||
                  event.id !== frame.id ||
                  event.height + this.gap <= this.rowHeight
                )
                  return;
                this.rowHeight = event.height + this.gap;
                this.render();
              });
            }
            entry = { frame, content, record, index };
            // Place before attaching to the spacer so admission sees final
            // geometry without invalidating its snapshot or queuing layout patches.
            this.#place(entry, columns);
            addedEntries.push(entry);
          }
          nextFrames.push(entry);
          builtOrRecycled = true;
        }
      }
    } catch (error) {
      // Keep every retained, held, leaving, and unconsumed pool frame tracked
      // in `this.frames`, dispose any uncommitted newly-built entries, and
      // detach/dispose any entries already queued for removal (e.g. a failed
      // recycle) so nothing leaks if `make` throws.
      if (toRemove.length) {
        const removedSet = new Set(toRemove);
        const removedFrames = new Set<unknown>(toRemove.map((entry) => entry.frame));
        this.frames = this.frames.filter((entry) => !removedSet.has(entry));
        this.spacer.replaceChildren(
          this.spacer.childNodes.filter((child) => !removedFrames.has(child)),
        );
        for (const entry of toRemove) this.#remove(entry);
      }
      for (const entry of addedEntries) this.#remove(entry);
      throw error;
    }
    if (rebind && poolHead < recyclable.length) {
      // Keep unused pool tiles parked while actively scrolling or while
      // deferred prefetch rows remain so subsequent steps recycle them
      // without dispose/create churn; retire excess on quiet renders.
      let poolRetire = !this.overscan
        ? Infinity
        : step !== 0 || deferred > 0
          ? 0
          : RETIRE_ROWS * columns;
      const startIndex = this.#leadDown ? poolHead : recyclable.length - 1;
      const delta = this.#leadDown ? 1 : -1;
      for (let i = startIndex; this.#leadDown ? i < recyclable.length : i >= poolHead; i += delta) {
        const entry = requiredItem(recyclable, i);
        if (poolRetire <= 0) leaving.push(entry);
        else {
          poolRetire--;
          noteTurn("tiles.disposed");
          toRemove.push(entry);
        }
      }
      while (leaving.length > end - start) {
        const entry = leaving.shift();
        if (!entry) break;
        noteTurn("tiles.disposed");
        toRemove.push(entry);
      }
    }
    if (builtOrRecycled && nextFrames.length > 1) nextFrames.sort((a, b) => a.index - b.index);
    for (const entry of held) {
      this.#place(entry, columns);
      nextFrames.push(entry);
    }
    for (const entry of leaving) {
      // Where its index is under the columns of now, out of view.
      this.#place(entry, columns);
      nextFrames.push(entry);
    }
    this.frames = nextFrames;
    // Apply removals and additions in one child-list batch while keeping
    // retained frames in their existing order (preserves `keptInOrder` for
    // incremental damage and Yoga child reuse), then dispose detached frames.
    if (toRemove.length || addedEntries.length) {
      const removedFrames = new Set<unknown>(toRemove.map((entry) => entry.frame));
      const nextChildren = this.spacer.childNodes.filter((child) => !removedFrames.has(child));
      for (const entry of addedEntries) nextChildren.push(entry.frame);
      this.spacer.replaceChildren(nextChildren);
      for (const entry of toRemove) this.#remove(entry);
    }
    if (this.#more !== null) clearTimeout(this.#more);
    this.#more = null;
    if (deferred || leaving.length) {
      noteTurn("tiles.deferred", deferred);
      noteTurn("tiles.leaving", leaving.length);
      // Measure FOLLOW_UP_MS after this turn finishes (not from inside the
      // scroll handler) so a slow turn cannot expire the follow-up timer and
      // flush stale prefetch/retire work before the next turn's wheel arrives.
      this.#more = setTimeout(() => {
        this.#more = setTimeout(() => {
          this.#more = null;
          this.render();
        }, FOLLOW_UP_MS);
      }, 0);
    }
  }

  #followScroll(): number {
    const step = this.#lastTop === null ? 0 : this.scrollTop - this.#lastTop;
    this.#lastTop = this.scrollTop;
    // A window without overscan prefetches nothing, a lead included.
    if (!this.overscan) this.#lead = 0;
    if (!step || !this.overscan) return step;
    const down = step > 0;
    // The fixed overscan already covers a slow scroll; lead only past it.
    const reach = Math.abs(step) * LEAD_STEPS - this.overscan;
    const lead = Math.min(this.viewportHeight, Math.max(0, reach));
    this.#lead = down === this.#leadDown ? Math.max(lead, this.#lead * 0.75) : lead;
    this.#leadDown = down;
    return step;
  }

  #place(entry: TileFrame<T>, columns: number): void {
    // Retained tiles keep the same content coordinates while scrolling. The
    // setters enqueue patches even for equal values, so compare authored
    // geometry before touching it (also repairs a caller's changed size).
    const frame = widgetKernel(entry.frame).state.layout;
    const content = widgetKernel(entry.content).state.layout;
    const left = this.inset + (entry.index % columns) * (this.width + this.gap);
    const top = this.inset + Math.floor(entry.index / columns) * this.rowHeight;
    if (frame.left?.unit !== "px" || frame.left.value !== left) entry.frame.left(left);
    if (frame.top?.unit !== "px" || frame.top.value !== top) entry.frame.top(top);
    if (frame.width?.unit !== "px" || frame.width.value !== this.width) entry.frame.w(this.width);
    if (this.height !== null) {
      if (frame.height?.unit !== "px" || frame.height.value !== this.height)
        entry.frame.h(this.height);
      if (content.height?.unit !== "px" || content.height.value !== this.height)
        entry.content.h(this.height);
    }
    if (content.width?.unit !== "px" || content.width.value !== this.width)
      entry.content.w(this.width);
  }

  visible(record: T): Widget | undefined {
    return this.frames.find((entry) => entry.record === record)?.content;
  }

  hold(record: T): () => void {
    if (!this.visible(record)) return () => {};
    this.#held.set(record, (this.#held.get(record) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = this.#held.get(record);
      if (!count) return;
      if (count > 1) this.#held.set(record, count - 1);
      else {
        this.#held.delete(record);
        this.render();
      }
    };
  }

  reveal(index: number, inset = 0): void {
    const top = inset + Math.floor(index / this.columns()) * this.rowHeight;
    const bottom = top + (this.height ?? this.rowHeight);
    if (top < this.scrollTop || bottom > this.scrollTop + this.viewportHeight) {
      this.scrollTop = top < this.scrollTop ? top : Math.max(0, bottom - this.viewportHeight);
      this.render();
      if (this.host.lifecycle === "mounted") this.host.scrollTo(this.scrollLeft, this.scrollTop);
    }
  }
}
