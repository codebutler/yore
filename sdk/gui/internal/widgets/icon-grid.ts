// Semantic IconGrid widget (#950).

import { Style } from "../style.ts";
import type { PaintState, WidgetEventResponse } from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { EmptyNote } from "./empty-note.ts";
import { type FileTile, type FileTileBadges, makeFileTile } from "./file-tile.ts";
import type { IconSpec } from "./icon.ts";
import { Icon } from "./icon.ts";
import { IconGridLabel } from "./icon-grid-label.ts";
import { Text } from "./text.ts";
import { effect, signal, type ReadSignal } from "../../../std/signal.ts";
import {
  type ContextPressSample,
  type DragSample,
  type PressSample,
  Widget,
  accentColor,
  transparentColor,
} from "./widget.ts";

/** How one tile of an IconGrid behaves. */
export interface IconGridTileOptions {
  /** The tile's id (what selection and events report). */
  readonly id: string;
  /** Selected when it is added. */
  readonly selected?: boolean;
  /** Whether it can be selected (true by default). */
  readonly selectable?: boolean;
  /** Drawn faded; by default, a tile that cannot be selected is. */
  readonly dimmed?: boolean;
}

/** A tile of an icon over its name (`IconGrid.iconTile`). */
export interface IconGridIconTileOptions extends IconGridTileOptions {
  /** The icon's name (a `px-` glyph without the prefix). */
  readonly icon: string;
  /** The name under it. */
  readonly label: string;
}

/** A file's tile (`IconGrid.fileTile`): its glyph over its name, with its
 *  badges. */
export interface IconGridFileTileOptions extends IconGridTileOptions, FileTileBadges {
  /** The file's name. */
  readonly title: string;
}

/** A right-click on a tile, and where. */
export interface IconGridTileContext {
  /** The tile's id. */
  readonly id: string;
  /** The pointer's x on the page. */
  readonly x: number;
  /** The pointer's y on the page. */
  readonly y: number;
}

/** A place on the page. */
export interface IconGridPoint {
  /** Its x. */
  readonly x: number;
  /** Its y. */
  readonly y: number;
}

/** A key for `handleKey`: its name and the modifiers held. */
export interface IconGridKeyInput {
  /** The key ("ArrowLeft"…). */
  readonly key: string;
  /** Command (macOS) or Windows key. */
  readonly metaKey?: boolean;
  /** Control. */
  readonly ctrlKey?: boolean;
  /** Alt (Option). */
  readonly altKey?: boolean;
  /** Shift. */
  readonly shiftKey?: boolean;
}

interface IconGridActions {
  press(id: string, event: PressSample): WidgetEventResponse;
  context(id: string, event: ContextPressSample): WidgetEventResponse;
}

class IconGridGroup extends Widget {
  constructor(label: string, tiles: Box) {
    super("box");
    this.flexCol()
      .gap(6)
      .semantics({ role: "group", label })
      .children([new Text(label).style("section").divider(), tiles]);
  }
}

class IconGridTile extends Widget {
  constructor(
    readonly itemId: string,
    readonly isSelectable: boolean,
    dimmed: boolean,
    content: Widget,
    actions: IconGridActions,
  ) {
    super("box", "icon-grid-tile");
    this.semantics({ role: "gridcell", selected: false, disabled: dimmed })
      .noDrag()
      .onClick((event) => actions.press(this.itemId, event))
      .onContextPressEvent((event) => actions.context(this.itemId, event))
      .child(content);
    if (dimmed) this.opacity(0.45).cursor("default");
  }

  setSelected(value: boolean): void {
    this.semantics({ selected: value });
  }
}

interface IconGridRecord {
  readonly tile: IconGridTile;
  readonly opts: IconGridTileOptions;
}

interface IconGridMarquee {
  readonly overlay: Box;
  readonly startX: number;
  readonly startY: number;
  readonly initialSelection: ReadonlySet<string>;
  readonly restingCursor: PaintState["cursor"];
  dragged: boolean;
}

const MARQUEE_CELL_PX = 10;

function snapToGrid(value: number, origin: number): number {
  return Math.round((value - origin) / MARQUEE_CELL_PX) * MARQUEE_CELL_PX + origin;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

const ICON_GRID_DIRECTIONS: Readonly<Record<string, "left" | "right" | "up" | "down" | undefined>> =
  {
    ArrowLeft: "left",
    ArrowRight: "right",
    ArrowUp: "up",
    ArrowDown: "down",
  };

/**
 * A grid of icon tiles: selection (click, marquee, arrow keys), open and
 * right-click. A tile shows a file (`fileTile`), an icon over its name
 * (`iconTile`), or any widget of the caller's (`tile`).
 *
 * File drag and drop and inline rename are the tile content's, not the
 * grid's.
 *
 * @example
 * ```wren
 * import "gui/lists" for IconGrid
 * var grid = IconGrid.new()
 * grid.fileTile({"id": "notes", "title": "Notes.txt"})
 * grid.iconTile({"id": "blank", "icon": "file", "label": "Blank"})
 * grid.onOpen {|id| System.print("open %(id)") }
 * ```
 *
 * @wren-control icon=grid-3x3 size=240x160 min=60x60 event=Open
 * @wren-category Lists
 */
export class IconGrid extends Widget {
  readonly #records = new Map<string, IconGridRecord>();
  readonly #selectionCallbacks: Array<(ids: readonly string[]) => void> = [];
  readonly #openCallbacks: Array<(id: string) => void> = [];
  readonly #tileContextCallbacks: Array<(context: IconGridTileContext) => void> = [];
  readonly #emptyContextCallbacks: Array<(point: IconGridPoint) => void> = [];
  #selection = new Set<string>();
  #tileWidth = 80;
  /** The names `iconTile` made, so they follow `tileWidth`. */
  #iconLabels: IconGridLabel[] = [];
  #groups: Array<{ container: Widget; tiles: Box }> = [];
  #activeGroup: Box | null = null;
  #marquee: IconGridMarquee | null = null;
  #scrollLeft = 0;
  #scrollTop = 0;
  #ownRing: boolean | null = null;

  readonly #count = signal(0);
  /** "No items" while it has no tiles. */
  readonly #emptyNote = new EmptyNote(
    () => this.#count.get() === 0,
    (note) => this.relative().child(note),
  );

  /** An empty grid. */
  constructor() {
    super("grid", "icon-grid");
    this.gridAutoFill(80)
      .gap(8)
      .p(10)
      .grow()
      .minH(0)
      .scroll()
      .noSelect()
      .semantics({ role: "grid", focusable: true })
      // One Tab stop for the whole grid; arrows move the selection inside it.
      .focusStop()
      .onClick((event) => {
        if (event.id !== this.id) return;
        this.#applySelection(new Set(), true);
        return { type: "consume" };
      })
      .onContextPressEvent((event) => {
        if (event.id !== this.id) return;
        for (const callback of this.#emptyContextCallbacks) {
          callback({ x: event.clientX, y: event.clientY });
        }
        return { type: "consume" };
      })
      .onScrollEvent((event) => {
        if (event.id !== this.id) return;
        this.#scrollLeft = event.left;
        this.#scrollTop = event.top;
      })
      .onDrag((event) => this.#dragMarquee(event));
    this.own(() => void (this.#marquee = null));
    this.#syncFocusRing();
  }

  /** The width of every tile and of the grid's columns (80 by default). */
  tileWidth(px: number): this {
    this.#tileWidth = px;
    if (!this.#groups.length) this.gridAutoFill(px);
    for (const record of this.#records.values()) record.tile.w(px);
    for (const group of this.#groups) group.tiles.gridAutoFill(px);
    this.#iconLabels = this.#iconLabels.filter((label) => label.lifecycle !== "disposed");
    for (const label of this.#iconLabels) label.maxW(px - 8);
    return this;
  }

  /** Starts a labelled group. Tiles added after this call belong to it. */
  group(label: string): this {
    if (this.#records.size && !this.#groups.length)
      throw new Error("start icon grid groups before adding tiles");
    if (!this.#groups.length) this.flexCol().gap(14);
    const tiles = new Box().gridAutoFill(this.#tileWidth).gap(8);
    const container = new IconGridGroup(label, tiles);
    this.#groups.push({ container, tiles });
    this.#activeGroup = tiles;
    this.append(container);
    return this;
  }

  /** Adds a tile showing `content`. */
  tile(content: Widget, opts: IconGridTileOptions): this {
    if (this.#records.has(opts.id)) throw new Error(`duplicate icon grid id: ${opts.id}`);
    const selectable = opts.selectable !== false;
    const tile = new IconGridTile(opts.id, selectable, opts.dimmed ?? !selectable, content, {
      press: (id, event) => this.#pressTile(id, event),
      context: (id, event) => this.#contextTile(id, event),
    });
    tile.w(this.#tileWidth);
    this.#records.set(opts.id, { tile, opts });
    if (selectable && opts.selected) this.#selection.add(opts.id);
    tile.setSelected(this.#selection.has(opts.id));
    this.#syncFocusRing();
    (this.#activeGroup ?? this).append(tile);
    this.#count.set(this.#records.size);
    return this;
  }

  /** Adds a tile of an icon over its name. */
  iconTile(opts: IconGridIconTileOptions): this {
    const label = new IconGridLabel(opts.label)
      .maxW(this.#tileWidth - 8)
      .lineHeight(1.1)
      .textAlign("center")
      .wordBreak("break-word");
    const content = new Text()
      .style("inline")
      .flexCol()
      .items("center")
      .gap(4)
      .size(15)
      .child(new Icon(opts.icon).w(32).h(32))
      .child(label);
    this.#iconLabels.push(label);
    return this.tile(content, opts);
  }

  /** Adds a file's tile — its `glyph` (a plain file's when null) over its
   *  name, with the alias, shared and syncing badges — and returns it (to
   *  update its badges, give it a better glyph, or rename it). */
  fileTile(opts: IconGridFileTileOptions, glyph: IconSpec | null = null): FileTile {
    const tile = makeFileTile(opts.title, glyph, opts);
    this.tile(tile, opts);
    return tile;
  }

  /** The tile (the box around its content) with this id, if there is one. */
  tileWidget(id: string): Widget | undefined {
    return this.#records.get(id)?.tile;
  }

  /** Selects these tiles (and no others); ids that are not selectable tiles are left out. */
  value(ids: readonly string[]): this {
    const next = new Set<string>();
    for (const id of ids) if (this.#records.get(id)?.tile.isSelectable) next.add(id);
    this.#applySelection(next, false);
    return this;
  }

  /** The selected tiles' ids, in the order they were added. */
  selectedIds(): readonly string[] {
    return [...this.#records.keys()].filter((id) => this.#selection.has(id));
  }

  /**
   * The user changed the selection (click, marquee or keys): the selected ids.
   *
   * @wren-design
   */
  onSelectionChange(callback: (ids: readonly string[]) => void): this {
    this.#selectionCallbacks.push(callback);
    return this;
  }

  /**
   * A tile was opened: double-clicked, or tapped on a touch screen.
   *
   * @wren-design
   */
  onOpen(callback: (id: string) => void): this {
    this.#openCallbacks.push(callback);
    return this;
  }

  /**
   * A tile was right-clicked (it is selected first).
   *
   * @wren-design
   */
  onTileContextMenu(callback: (context: IconGridTileContext) => void): this {
    this.#tileContextCallbacks.push(callback);
    return this;
  }

  /**
   * The grid's empty area was right-clicked.
   *
   * @wren-design
   */
  onEmptyContextMenu(callback: (point: IconGridPoint) => void): this {
    this.#emptyContextCallbacks.push(callback);
    return this;
  }

  /** Moves the selection with an arrow key to the nearest tile that way;
   *  true when the key was one the grid uses. */
  handleKey(input: IconGridKeyInput): boolean {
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

  /** Removes every tile. */
  clear(): this {
    this.#finishMarquee();
    for (const record of this.#records.values()) record.tile.dispose();
    this.#records.clear();
    for (const group of this.#groups) group.container.dispose();
    this.#groups = [];
    this.#activeGroup = null;
    this.gridAutoFill(this.#tileWidth).gap(8);
    this.#iconLabels = [];
    this.#selection.clear();
    this.#syncFocusRing();
    this.#count.set(0);
    return this;
  }

  /**
   * The note shown while it has no tiles ("" shows none).
   *
   * @wren-design label=Empty_Text
   * @wren-default "No items"
   */
  empty(text: string): this {
    this.#emptyNote.set(text);
    return this;
  }

  /** The note shown while it has no tiles. */
  getEmpty(): string {
    return this.#emptyNote.get();
  }

  /** Follows a signal of the note shown while it has no tiles (see `empty`). */
  bindEmpty(text: ReadSignal<string>): this {
    return this.own(effect(() => this.empty(text.get())));
  }

  #pressTile(id: string, event: PressSample): WidgetEventResponse {
    const record = this.#records.get(id);
    if (!record) return { type: "consume" };
    if (record.tile.isSelectable) this.#applySelection(new Set([id]), true);
    if (event.clickCount > 1 || event.pointerType === "touch")
      for (const callback of this.#openCallbacks) callback(id);
    return { type: "consume" };
  }

  #contextTile(id: string, event: ContextPressSample): WidgetEventResponse {
    const record = this.#records.get(id);
    if (!record) return { type: "consume" };
    if (record.tile.isSelectable) this.#applySelection(new Set([id]), true);
    for (const callback of this.#tileContextCallbacks)
      callback({ id, x: event.clientX, y: event.clientY });
    return { type: "consume" };
  }

  #applySelection(next: Set<string>, emit: boolean): void {
    const changed =
      next.size !== this.#selection.size || [...next].some((id) => !this.#selection.has(id));
    this.#selection = next;
    for (const [id, record] of this.#records) record.tile.setSelected(next.has(id));
    this.#syncFocusRing();
    if (!changed || !emit) return;
    this.#emitSelection();
  }

  #emitSelection(): void {
    const ids = this.selectedIds();
    for (const callback of this.#selectionCallbacks) callback(ids);
  }

  /** ONE focus indication, never the browser's own outline (which drew a
   *  second frame inside whatever frames the grid). A selected tile already
   *  wears the desktop's dashed ring, so the grid's own is transparent then
   *  — Tree's multi-select rule; with nothing selected the grid carries that
   *  ring itself, inset so the scrolling edge does not clip it. */
  #syncFocusRing(): void {
    const own = this.#selection.size === 0;
    if (own === this.#ownRing) return;
    this.#ownRing = own;
    const ring = own ? accentColor(0.55) : transparentColor();
    this.focusStyle(new Style().outline(ring, 1, -1, "dashed"));
  }

  #nearest(
    current: IconGridRecord,
    records: readonly IconGridRecord[],
    direction: "left" | "right" | "up" | "down",
  ): IconGridRecord | undefined {
    const currentBounds = current.tile.measure();
    const currentX = currentBounds.left + currentBounds.width / 2;
    const currentY = currentBounds.top + currentBounds.height / 2;
    let best: IconGridRecord | undefined;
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

  #dragMarquee(event: DragSample): WidgetEventResponse {
    if (event.phase === "start") {
      this.#finishMarquee();
      const overlay = new Box()
        .absolute()
        .z(1)
        .noPointer()
        .border(accentColor(0.7), 1, "dashed")
        .background(accentColor(0.12));
      this.#marquee = {
        overlay,
        startX: event.startX,
        startY: event.startY,
        initialSelection: new Set(this.#selection),
        restingCursor: this.state.paint.cursor,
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
    if (event.phase === "move" && Math.hypot(event.deltaX, event.deltaY) >= 3) {
      if (!marquee.dragged) this.cursor("crosshair");
      marquee.dragged = true;
      const root = this.measure();
      const left = clamp(
        snapToGrid(
          clamp(Math.min(marquee.startX, event.clientX), root.left, root.right),
          root.left,
        ),
        root.left,
        root.right,
      );
      const right = clamp(
        snapToGrid(
          clamp(Math.max(marquee.startX, event.clientX), root.left, root.right),
          root.left,
        ),
        root.left,
        root.right,
      );
      const top = clamp(
        snapToGrid(clamp(Math.min(marquee.startY, event.clientY), root.top, root.bottom), root.top),
        root.top,
        root.bottom,
      );
      const bottom = clamp(
        snapToGrid(clamp(Math.max(marquee.startY, event.clientY), root.top, root.bottom), root.top),
        root.top,
        root.bottom,
      );
      // The hit test uses viewport coordinates, while the overlay is laid out
      // in the grid's scrolling content.
      marquee.overlay
        .left(left - root.left + this.#scrollLeft)
        .top(top - root.top + this.#scrollTop)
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
      this.#emitSelection();
    }
    return { type: "consume" };
  }

  #finishMarquee(): void {
    const marquee = this.#marquee;
    if (!marquee) return;
    this.#marquee = null;
    if (marquee.dragged) this.paint({ cursor: marquee.restingCursor });
    marquee.overlay.dispose();
  }
}
