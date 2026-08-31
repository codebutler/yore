// Retained IconGrid widget (#950).

import type { RetainedEventResponse } from "../../platform/renderer/types.ts";
import { signal } from "../reactive.ts";
import { RBox } from "./box.ts";
import {
  type ContextPressSample,
  type DragSample,
  type PressSample,
  RWidget,
  rAccent,
  rForeground,
} from "./widget.ts";

export interface RIconGridTileOptions {
  readonly id: string;
  readonly selected?: boolean;
  readonly selectable?: boolean;
  readonly onOpen?: () => void;
  readonly onContext?: (point: { readonly x: number; readonly y: number }) => void;
}

export type IconGridTileOptions = RIconGridTileOptions;

export interface RIconGridKeyInput {
  readonly key: string;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
}

export type IconGridKeyInput = RIconGridKeyInput;

interface RIconGridActions {
  press(id: string, event: PressSample): RetainedEventResponse;
  context(id: string, event: ContextPressSample): RetainedEventResponse;
}

class RIconGridTile extends RWidget {
  readonly selectionSignal = signal(false);

  constructor(
    readonly itemId: string,
    readonly isSelectable: boolean,
    content: RWidget,
    actions: RIconGridActions,
  ) {
    super("box", "icon-grid-tile");
    this.semantics({ role: "gridcell", selected: false })
      .selected(this.selectionSignal, (style) =>
        style.bg(rAccent(0.2)).border(rAccent(0.65)).color(rForeground(0.98)),
      )
      .noDrag()
      .onClick((event) => actions.press(this.itemId, event))
      .onContextPress((event) => actions.context(this.itemId, event))
      .child(content);
    if (!isSelectable) this.opacity(0.45).cursor("default");
  }

  setSelected(value: boolean): void {
    this.selectionSignal.set(value);
  }
}

interface RIconGridRecord {
  readonly tile: RIconGridTile;
  readonly opts: RIconGridTileOptions;
}

interface RIconGridMarquee {
  readonly overlay: RBox;
  readonly startX: number;
  readonly startY: number;
  readonly initialSelection: ReadonlySet<string>;
  dragged: boolean;
}

const ICON_GRID_DIRECTIONS: Readonly<Record<string, "left" | "right" | "up" | "down" | undefined>> =
  {
    ArrowLeft: "left",
    ArrowRight: "right",
    ArrowUp: "up",
    ArrowDown: "down",
  };

/** Retained icon collection: stable tile nodes, toolkit-owned selection,
 * typed spatial navigation, and marquee geometry. File drag/drop and inline
 * rename remain separate capabilities rather than native hooks on the grid. */
export class RIconGrid extends RWidget {
  readonly #records = new Map<string, RIconGridRecord>();
  readonly #selectionCallbacks: Array<(ids: ReadonlySet<string>) => void> = [];
  readonly #emptyContextCallbacks: Array<
    (point: { readonly x: number; readonly y: number }) => void
  > = [];
  #selection = new Set<string>();
  #marquee: RIconGridMarquee | null = null;

  constructor() {
    super("grid", "icon-grid");
    this.gridAutoColumns(80)
      .gap(8)
      .p(10)
      .grow()
      .minH(0)
      .scroll()
      .thinScrollbar()
      .noSelect()
      .semantics({ role: "grid", focusable: true })
      .onClick((event) => {
        if (event.id !== this.id) return;
        this.#applySelection(new Set(), true);
        return { type: "consume" };
      })
      .onContextPress((event) => {
        if (event.id !== this.id) return;
        for (const callback of this.#emptyContextCallbacks) {
          callback({ x: event.clientX, y: event.clientY });
        }
        return { type: "consume" };
      })
      .onDrag((event) => this.#dragMarquee(event));
    this.own(() => void (this.#marquee = null));
  }

  tile(content: RWidget, opts: RIconGridTileOptions): this {
    if (this.#records.has(opts.id)) throw new Error(`duplicate icon grid id: ${opts.id}`);
    const selectable = opts.selectable !== false;
    const tile = new RIconGridTile(opts.id, selectable, content, {
      press: (id, event) => this.#pressTile(id, event),
      context: (id, event) => this.#contextTile(id, event),
    });
    this.#records.set(opts.id, { tile, opts });
    if (selectable && opts.selected) this.#selection.add(opts.id);
    tile.setSelected(this.#selection.has(opts.id));
    this.append(tile);
    return this;
  }

  value(ids: Iterable<string>): this {
    const next = new Set<string>();
    for (const id of ids) if (this.#records.get(id)?.tile.isSelectable) next.add(id);
    this.#applySelection(next, false);
    return this;
  }

  selectedIds(): ReadonlySet<string> {
    return new Set(this.#selection);
  }

  onSelectionChange(callback: (ids: ReadonlySet<string>) => void): this {
    this.#selectionCallbacks.push(callback);
    return this;
  }

  onEmptyContextMenu(callback: (point: { readonly x: number; readonly y: number }) => void): this {
    this.#emptyContextCallbacks.push(callback);
    return this;
  }

  handleKey(input: RIconGridKeyInput): boolean {
    if (input.metaKey || input.ctrlKey || input.altKey || input.shiftKey) return false;
    const direction = ICON_GRID_DIRECTIONS[input.key];
    if (!direction) return false;
    const records = [...this.#records.values()].filter((record) => record.tile.isSelectable);
    if (!records.length) return false;
    const current = records.find((record) => this.#selection.has(record.opts.id));
    let next = current ? this.#nearest(current, records, direction) : records[0];
    next ??= current;
    if (next) {
      this.#applySelection(new Set([next.opts.id]), true);
      next.tile.scrollIntoView("nearest");
    }
    return true;
  }

  clear(): this {
    this.#finishMarquee();
    for (const record of this.#records.values()) record.tile.dispose();
    this.#records.clear();
    this.#selection.clear();
    return this;
  }

  #pressTile(id: string, event: PressSample): RetainedEventResponse {
    const record = this.#records.get(id);
    if (!record) return { type: "consume" };
    if (record.tile.isSelectable) this.#applySelection(new Set([id]), true);
    if (event.clickCount > 1 || event.pointerType === "touch") record.opts.onOpen?.();
    return { type: "consume" };
  }

  #contextTile(id: string, event: ContextPressSample): RetainedEventResponse {
    const record = this.#records.get(id);
    if (!record) return { type: "consume" };
    if (record.tile.isSelectable) this.#applySelection(new Set([id]), true);
    record.opts.onContext?.({ x: event.clientX, y: event.clientY });
    return { type: "consume" };
  }

  #applySelection(next: Set<string>, emit: boolean): void {
    const changed =
      next.size !== this.#selection.size || [...next].some((id) => !this.#selection.has(id));
    this.#selection = next;
    for (const [id, record] of this.#records) record.tile.setSelected(next.has(id));
    if (!changed || !emit) return;
    for (const callback of this.#selectionCallbacks) callback(new Set(next));
  }

  #nearest(
    current: RIconGridRecord,
    records: readonly RIconGridRecord[],
    direction: "left" | "right" | "up" | "down",
  ): RIconGridRecord | undefined {
    const currentBounds = current.tile.measure();
    const currentX = currentBounds.left + currentBounds.width / 2;
    const currentY = currentBounds.top + currentBounds.height / 2;
    let best: RIconGridRecord | undefined;
    let bestScore = Infinity;
    for (const candidate of records) {
      if (candidate === current) continue;
      const bounds = candidate.tile.measure();
      const dx = bounds.left + bounds.width / 2 - currentX;
      const dy = bounds.top + bounds.height / 2 - currentY;
      let score = Infinity;
      if (direction === "right" && dx > 0) score = dx + 3 * Math.abs(dy);
      else if (direction === "left" && dx < 0) score = -dx + 3 * Math.abs(dy);
      else if (direction === "down" && dy > 0) score = dy + 3 * Math.abs(dx);
      else if (direction === "up" && dy < 0) score = -dy + 3 * Math.abs(dx);
      if (score < bestScore) {
        best = candidate;
        bestScore = score;
      }
    }
    return best;
  }

  #dragMarquee(event: DragSample): RetainedEventResponse {
    if (event.phase === "start") {
      this.#finishMarquee();
      const overlay = new RBox()
        .absolute()
        .z(1)
        .noPointer()
        .border(rAccent(0.7), 1, "dashed")
        .bg(rAccent(0.12));
      this.#marquee = {
        overlay,
        startX: event.startX,
        startY: event.startY,
        initialSelection: new Set(this.#selection),
        dragged: false,
      };
      this.append(overlay);
      return { type: "prevent-default" };
    }
    const marquee = this.#marquee;
    if (!marquee) return { type: "ignored" };
    if (event.phase === "cancel") {
      this.#applySelection(new Set(marquee.initialSelection), false);
      this.#finishMarquee();
      return { type: "consume" };
    }
    if (Math.hypot(event.deltaX, event.deltaY) >= 3) {
      marquee.dragged = true;
      const root = this.measure();
      const left = Math.max(root.left, Math.min(marquee.startX, event.clientX));
      const right = Math.min(root.right, Math.max(marquee.startX, event.clientX));
      const top = Math.max(root.top, Math.min(marquee.startY, event.clientY));
      const bottom = Math.min(root.bottom, Math.max(marquee.startY, event.clientY));
      marquee.overlay
        .left(left - root.left)
        .top(top - root.top)
        .w(Math.max(0, right - left))
        .h(Math.max(0, bottom - top));
      const next = new Set<string>();
      for (const [id, record] of this.#records) {
        if (!record.tile.isSelectable) continue;
        const bounds = record.tile.measure();
        if (
          bounds.left < right &&
          bounds.right > left &&
          bounds.top < bottom &&
          bounds.bottom > top
        ) {
          next.add(id);
        }
      }
      this.#applySelection(next, false);
    }
    if (event.phase === "move") return { type: "prevent-default" };
    const before = marquee.initialSelection;
    const changed =
      before.size !== this.#selection.size || [...this.#selection].some((id) => !before.has(id));
    this.#finishMarquee();
    if (marquee.dragged && changed) {
      for (const callback of this.#selectionCallbacks) callback(new Set(this.#selection));
    }
    return { type: "consume" };
  }

  #finishMarquee(): void {
    const marquee = this.#marquee;
    if (!marquee) return;
    this.#marquee = null;
    marquee.overlay.dispose();
  }
}
