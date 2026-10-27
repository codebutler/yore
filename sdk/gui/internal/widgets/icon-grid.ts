// Semantic IconGrid widget (#950).

import { Style } from "../style.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import { ListTypeAhead } from "../list-typeahead.ts";
import type { PaintState, WidgetEventResponse } from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { EmptyNote } from "./empty-note.ts";
import { type FileTile, type FileTileBadges, makeFileTile } from "./file-tile.ts";
import type { IconSpec } from "./icon.ts";
import { Icon } from "./icon.ts";
import { IconGridLabel } from "./icon-grid-label.ts";
import { structuralLimit } from "./structural-input-limit-error.ts";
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
  readonly #content: Widget;
  #retainContent: boolean;
  constructor(
    readonly itemId: string,
    readonly isSelectable: boolean,
    dimmed: boolean,
    content: Widget,
    actions: IconGridActions,
    deferContent = false,
    retainContent = false,
  ) {
    super("box", "icon-grid-tile");
    this.#content = content;
    this.#retainContent = retainContent;
    this.semantics({ role: "gridcell", selected: false, disabled: dimmed })
      .noDrag()
      .onClick((event) => actions.press(this.itemId, event))
      .onContextPressEvent((event) => actions.context(this.itemId, event));
    if (!deferContent) this.child(content);
    if (dimmed) this.opacity(0.45).cursor("default");
  }

  attachContent(): void {
    if (this.#content.parent !== this) this.child(this.#content);
  }

  preserveContent(): void {
    this.#retainContent = true;
  }

  override dispose(): void {
    if (this.#retainContent && this.#content.parent === this) this.remove(this.#content);
    super.dispose();
  }

  setSelected(value: boolean): void {
    this.semantics({ selected: value });
  }
}

interface IconGridRecord {
  tile: IconGridTile | null;
  content: Widget | null;
  readonly opts: IconGridTileOptions;
  readonly lazy?: boolean;
}

interface IconGridFrame {
  frame: Box;
  record: IconGridRecord;
  index: number;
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
  readonly #ordered: IconGridRecord[] = [];
  #virtual = false;
  #spacer: Box | null = null;
  #frames: IconGridFrame[] = [];
  readonly #pendingTiles = new Set<string>();
  readonly #tileNeeded: Array<(id: string, tile: Widget) => void> = [];
  #itemNeeded: ((id: string, opts: IconGridTileOptions) => Widget) | null = null;
  readonly #heldTiles = new Map<string, number>();
  #viewportWidth = 320;
  #viewportHeight = 200;
  #tileRowHeight = 32;
  #spacerHeight = -1;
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
  readonly #typeAhead = new ListTypeAhead();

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
        this.#renderWindow();
        flagLog("yore.collections.itemDebug", "collections-items", "IconGrid.scroll", {
          top: event.top,
          scrollHeight: event.height,
          viewportHeight: this.#viewportHeight,
          realized: this.#frames.length,
        });
      })
      .onResize((event) => {
        if (event.id !== this.id) return;
        this.#viewportWidth = event.width;
        this.#viewportHeight = event.height;
        this.#renderWindow();
      })
      .onDrag((event) => this.#dragMarquee(event));
    this.own(() => void (this.#marquee = null));
    this.own(() => {
      this.#heldTiles.clear();
      this.#releaseFrames();
    });
    this.own(() => {
      for (const record of this.#ordered) record.content?.dispose();
    });
    this.#syncFocusRing();
  }

  /** The width of every tile and of the grid's columns (80 by default). */
  tileWidth(px: number): this {
    this.#tileWidth = px;
    if (!this.#groups.length) this.gridAutoFill(px);
    for (const record of this.#records.values()) record.tile?.w(px);
    for (const group of this.#groups) group.tiles.gridAutoFill(px);
    this.#iconLabels = this.#iconLabels.filter((label) => label.lifecycle !== "disposed");
    for (const label of this.#iconLabels) label.maxW(px - 8);
    this.#renderWindow();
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
    if (this.#activeGroup) structuralLimit("grouped IconGrid", this.#ordered.length + 1, 64);
    const selectable = opts.selectable !== false;
    const record: IconGridRecord = { tile: null, content, opts };
    this.#records.set(opts.id, record);
    this.#ordered.push(record);
    if (selectable && opts.selected) this.#selection.add(opts.id);
    this.#syncFocusRing();
    if (this.#virtual) {
      this.#sizeSpacer();
      const visibleEnd =
        (Math.ceil((this.#scrollTop + this.#viewportHeight) / this.#tileRowHeight) + 2) *
        this.#columns();
      if (this.#ordered.length <= visibleEnd) this.#renderWindow();
    } else if (this.#ordered.length > 100) this.#startVirtual();
    else (this.#activeGroup ?? this).append(this.#ensureTile(record));
    if (this.#records.size === 1) this.#count.set(1);
    return this;
  }

  /** Replaces the grid with keyed data. Only visible items ask `makeContent`
   * for a widget; that widget is disposed when it leaves the window. Keep
   * item state in the data, since a later visit makes a fresh widget. */
  data<T extends IconGridTileOptions>(
    items: readonly T[],
    makeContent: (id: string, opts: T) => Widget,
  ): this {
    const started = performance.now();
    this.clear();
    this.#itemNeeded = makeContent as (id: string, opts: IconGridTileOptions) => Widget;
    for (const opts of items) {
      if (this.#records.has(opts.id)) throw new Error(`duplicate icon grid id: ${opts.id}`);
      const record: IconGridRecord = { tile: null, content: null, opts, lazy: true };
      this.#records.set(opts.id, record);
      this.#ordered.push(record);
      if (opts.selectable !== false && opts.selected) this.#selection.add(opts.id);
    }
    this.#syncFocusRing();
    if (items.length) this.#count.set(items.length);
    this.#startVirtual();
    flagLog(
      "yore.collections.itemDebug",
      "collections-items",
      "IconGrid.data",
      items.length,
      "items",
      Math.round(performance.now() - started),
      "ms",
      this.#frames.length,
      "realized",
    );
    return this;
  }

  #ensureTile(record: IconGridRecord): IconGridTile {
    if (record.tile) return record.tile;
    const { opts } = record;
    const content = record.content ?? this.#itemNeeded?.(opts.id, opts);
    if (!content) throw new Error(`no content for icon grid item: ${opts.id}`);
    record.content = content;
    const selectable = opts.selectable !== false;
    const tile = new IconGridTile(
      opts.id,
      selectable,
      opts.dimmed ?? !selectable,
      content,
      {
        press: (id, event) => this.#pressTile(id, event),
        context: (id, event) => this.#contextTile(id, event),
      },
      false,
      this.#virtual,
    );
    tile.w(this.#tileWidth);
    tile.setSelected(this.#selection.has(opts.id));
    record.tile = tile;
    for (const callback of this.#tileNeeded) callback(opts.id, tile);
    return tile;
  }

  #columns(): number {
    return Math.max(1, Math.floor((this.#viewportWidth - 12) / (this.#tileWidth + 8)));
  }

  #sizeSpacer(): void {
    if (!this.#spacer) return;
    const rows = Math.ceil(this.#ordered.length / this.#columns());
    const height = rows * this.#tileRowHeight + 20;
    if (height === this.#spacerHeight) return;
    this.#spacerHeight = height;
    this.#spacer.h(height);
  }

  #releaseFrames(): void {
    const held: IconGridFrame[] = [];
    for (const { frame, record, index } of this.#frames) {
      if (frame.lifecycle === "disposed") continue;
      if (this.#heldTiles.has(record.opts.id)) {
        held.push({ frame, record, index });
        continue;
      }
      if (record.tile) frame.remove(record.tile);
      frame.dispose();
      this.#dropTile(record);
    }
    this.#frames = held;
  }

  #dropTile(record: IconGridRecord): void {
    this.#pendingTiles.delete(record.opts.id);
    record.tile?.dispose();
    record.tile = null;
    if (record.lazy) {
      record.content?.dispose();
      record.content = null;
    }
  }

  #startVirtual(): void {
    this.#virtual = true;
    const note = this.#emptyNote.children[0];
    for (const record of this.#ordered) {
      record.tile?.preserveContent();
      if (record.tile?.parent === this) this.remove(record.tile);
    }
    this.flexCol().relative().p(0);
    const spacer = new Box().relative().minW(0);
    this.#spacer = spacer;
    this.#spacerHeight = -1;
    this.#sizeSpacer();
    this.replaceChildren(note ? [spacer, note] : [spacer]);
    this.#renderWindow();
    for (const record of this.#ordered)
      if (record.tile && !record.tile.parent) this.#dropTile(record);
  }

  #renderWindow(): void {
    if (!this.#virtual || !this.#spacer) return;
    this.#sizeSpacer();
    const columns = this.#columns();
    const firstRow = Math.max(0, Math.floor(this.#scrollTop / this.#tileRowHeight) - 1);
    const lastRow = Math.min(
      Math.ceil(this.#ordered.length / columns),
      Math.ceil((this.#scrollTop + this.#viewportHeight) / this.#tileRowHeight) + 2,
    );
    const start = firstRow * columns;
    const end = Math.min(this.#ordered.length, lastRow * columns);
    const retained = new Map<number, IconGridFrame>();
    const held: IconGridFrame[] = [];
    for (const entry of this.#frames) {
      const { frame, record, index } = entry;
      if (frame.lifecycle === "disposed") continue;
      const current = this.#ordered[index] === record;
      if (current && index >= start && index < end) retained.set(index, entry);
      else if (current && this.#heldTiles.has(record.opts.id)) held.push(entry);
      else {
        if (record.tile) frame.remove(record.tile);
        frame.dispose();
        this.#dropTile(record);
      }
    }
    this.#frames = [];
    for (let index = start; index < end; index++) {
      const record = this.#ordered[index]!;
      const existing = retained.get(index);
      if (existing) {
        existing.frame.left(10 + (index % columns) * (this.#tileWidth + 8));
        existing.frame.top(10 + Math.floor(index / columns) * this.#tileRowHeight);
        existing.frame.w(this.#tileWidth);
        this.#frames.push(existing);
        continue;
      }
      const tile = this.#ensureTile(record);
      const frame = new Box()
        .absolute()
        .left(10 + (index % columns) * (this.#tileWidth + 8))
        .top(10 + Math.floor(index / columns) * this.#tileRowHeight)
        .w(this.#tileWidth);
      frame.onResize((event) => {
        if (event.id !== frame.id || event.height + 8 <= this.#tileRowHeight) return;
        this.#tileRowHeight = event.height + 8;
        this.#sizeSpacer();
        this.#renderWindow();
      });
      frame.child(tile);
      this.#pendingTiles.delete(record.opts.id);
      tile.setSelected(this.#selection.has(record.opts.id));
      this.#spacer.child(frame);
      this.#frames.push({ frame, record, index });
    }
    for (const entry of held) {
      entry.frame.left(10 + (entry.index % columns) * (this.#tileWidth + 8));
      entry.frame.top(10 + Math.floor(entry.index / columns) * this.#tileRowHeight);
      entry.frame.w(this.#tileWidth);
      this.#frames.push(entry);
    }
  }

  #revealVirtual(index: number): void {
    const row = Math.floor(index / this.#columns());
    const top = row * this.#tileRowHeight;
    const bottom = top + this.#tileRowHeight;
    if (top < this.#scrollTop || bottom > this.#scrollTop + this.#viewportHeight) {
      this.#scrollTop = top < this.#scrollTop ? top : Math.max(0, bottom - this.#viewportHeight);
      this.#renderWindow();
      if (this.lifecycle === "mounted") this.scrollTo(this.#scrollLeft, this.#scrollTop);
    }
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
    const record = this.#records.get(id);
    if (!record) return undefined;
    const tile = this.#ensureTile(record);
    if (this.#virtual && !tile.parent) {
      this.#pendingTiles.delete(id);
      this.#pendingTiles.add(id);
      while (this.#pendingTiles.size > 128) {
        const oldest = this.#pendingTiles.values().next().value;
        if (oldest === undefined) break;
        this.#pendingTiles.delete(oldest);
        const old = this.#records.get(oldest);
        if (old?.tile && !old.tile.parent) this.#dropTile(old);
      }
    }
    return tile;
  }

  /** The mounted tile wrapper, if this item is in the current window. */
  visibleTileWidget(id: string): Widget | undefined {
    return this.#frames.find(({ record }) => record.opts.id === id)?.record.tile ?? undefined;
  }

  /** Keep a drag source mounted while autoscroll moves its row offscreen. */
  holdTile(id: string): () => void {
    if (!this.visibleTileWidget(id)) return () => {};
    this.#heldTiles.set(id, (this.#heldTiles.get(id) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = this.#heldTiles.get(id);
      if (!count) return;
      if (count > 1) this.#heldTiles.set(id, count - 1);
      else {
        this.#heldTiles.delete(id);
        this.#renderWindow();
      }
    };
  }

  /** Runs whenever a tile wrapper is created, including after a virtual row returns. */
  onTileNeeded(callback: (id: string, tile: Widget) => void): this {
    this.#tileNeeded.push(callback);
    return this;
  }

  /** Brings an item into view before acting on its content (for example, inline rename). */
  revealTile(id: string): boolean {
    const record = this.#records.get(id);
    if (!record) return false;
    if (this.#virtual) this.#revealVirtual(this.#ordered.indexOf(record));
    else this.#ensureTile(record).scrollIntoView("nearest");
    return true;
  }

  /** Selects these tiles (and no others); ids that are not selectable tiles are left out. */
  value(ids: readonly string[]): this {
    const next = new Set<string>();
    for (const id of ids) if (this.#records.get(id)?.opts.selectable !== false) next.add(id);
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
    const edge = input.key === "Home" || input.key === "End";
    const page = input.key === "PageUp" || input.key === "PageDown";
    const typing = input.key.length === 1 && /\S/.test(input.key);
    if (!direction && !edge && !page && !typing) return false;
    if (this.#virtual) {
      const columns = this.#columns();
      const at = this.#ordered.findIndex((record) => this.#selection.has(record.opts.id));
      const step =
        direction === "left"
          ? -1
          : direction === "right"
            ? 1
            : direction === "up"
              ? -columns
              : columns;
      const pageRows = Math.max(1, Math.floor(this.#viewportHeight / this.#tileRowHeight));
      let next = edge
        ? input.key === "Home"
          ? 0
          : this.#ordered.length - 1
        : page
          ? Math.max(
              0,
              Math.min(
                this.#ordered.length - 1,
                at + (input.key === "PageDown" ? 1 : -1) * pageRows * columns,
              ),
            )
          : at < 0
            ? 0
            : at + step;
      if (typing) {
        next = this.#typeAhead.find(
          input.key,
          this.#ordered,
          at,
          (record) => {
            const opts = record.opts as IconGridTileOptions & { label?: string; title?: string };
            return opts.label ?? opts.title ?? opts.id;
          },
          (record) => record.opts.selectable !== false,
        );
        if (next < 0) return false;
      }
      const skip =
        input.key === "End" || input.key === "PageUp"
          ? -1
          : input.key === "Home" || input.key === "PageDown"
            ? 1
            : step;
      while (
        next >= 0 &&
        next < this.#ordered.length &&
        this.#ordered[next]!.opts.selectable === false
      )
        next += skip;
      if (direction === "left" || direction === "right") {
        // Horizontal movement stays in the same visual row, as the spatial
        // search in the small grid does.
        if (at >= 0 && Math.floor(next / columns) !== Math.floor(at / columns)) return true;
      }
      const record = this.#ordered[next];
      if (record) {
        this.#applySelection(new Set([record.opts.id]), true);
        this.#revealVirtual(next);
      }
      return true;
    }
    const records = [...this.#records.values()].filter(
      (record) => record.opts.selectable !== false,
    );
    if (!records.length) return false;
    const current = records.find((record) => this.#selection.has(record.opts.id));
    const at = current ? records.indexOf(current) : -1;
    const pageSize =
      Math.max(1, Math.floor(this.#viewportHeight / this.#tileRowHeight)) * this.#columns();
    let next = edge
      ? records[input.key === "Home" ? 0 : records.length - 1]
      : page
        ? records[
            Math.max(
              0,
              Math.min(records.length - 1, at + (input.key === "PageDown" ? 1 : -1) * pageSize),
            )
          ]
        : direction
          ? current
            ? this.#nearest(current, records, direction)
            : records[0]
          : undefined;
    if (typing) {
      const match = this.#typeAhead.find(input.key, records, at, (record) => {
        const opts = record.opts as IconGridTileOptions & { label?: string; title?: string };
        return opts.label ?? opts.title ?? opts.id;
      });
      if (match < 0) return false;
      next = records[match];
    }
    next ??= current;
    if (next) {
      this.#applySelection(new Set([next.opts.id]), true);
      this.#ensureTile(next).scrollIntoView("nearest");
    }
    return true;
  }

  /** Removes every tile. */
  clear(): this {
    this.#finishMarquee();
    this.#heldTiles.clear();
    this.#releaseFrames();
    for (const record of this.#records.values()) {
      record.tile?.dispose();
      record.content?.dispose();
    }
    this.#records.clear();
    this.#ordered.length = 0;
    this.#pendingTiles.clear();
    this.#itemNeeded = null;
    this.#spacer?.dispose();
    this.#spacer = null;
    this.#virtual = false;
    this.#tileRowHeight = 32;
    for (const group of this.#groups) group.container.dispose();
    this.#groups = [];
    this.#activeGroup = null;
    this.gridAutoFill(this.#tileWidth).gap(8);
    this.p(10);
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
    if (record.opts.selectable !== false) this.#applySelection(new Set([id]), true);
    if (event.clickCount > 1 || event.pointerType === "touch")
      for (const callback of this.#openCallbacks) callback(id);
    return { type: "consume" };
  }

  #contextTile(id: string, event: ContextPressSample): WidgetEventResponse {
    const record = this.#records.get(id);
    if (!record) return { type: "consume" };
    if (record.opts.selectable !== false) this.#applySelection(new Set([id]), true);
    for (const callback of this.#tileContextCallbacks)
      callback({ id, x: event.clientX, y: event.clientY });
    return { type: "consume" };
  }

  #applySelection(next: Set<string>, emit: boolean): void {
    const changed =
      next.size !== this.#selection.size || [...next].some((id) => !this.#selection.has(id));
    this.#selection = next;
    if (this.#virtual) {
      for (const { record } of this.#frames) record.tile?.setSelected(next.has(record.opts.id));
    } else for (const [id, record] of this.#records) record.tile?.setSelected(next.has(id));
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
    const currentBounds = this.#ensureTile(current).measure();
    const currentX = currentBounds.left + currentBounds.width / 2;
    const currentY = currentBounds.top + currentBounds.height / 2;
    let best: IconGridRecord | undefined;
    let bestScore = Infinity;
    for (const candidate of records) {
      if (candidate === current) continue;
      const bounds = this.#ensureTile(candidate).measure();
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
      for (const [id, record] of this.#virtual
        ? this.#frames.map(({ record }) => [record.opts.id, record] as const)
        : this.#records) {
        if (record.opts.selectable === false || !record.tile) continue;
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
