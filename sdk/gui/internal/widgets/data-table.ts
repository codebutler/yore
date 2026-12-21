// Semantic DataTable widget.

import { requiredValue } from "../invariant.ts";
import { Style } from "../style.ts";
import type { WidgetEventResponse, WidgetId } from "../../../platform/renderer/types.ts";
import {
  listNavigationIndex,
  listNavigationKey,
  listPageSize,
  listViewportHeight,
} from "../list-navigation.ts";
import { effect, signal, type ReadSignal } from "../../../std/signal.ts";
import { WidgetNode } from "../../widget-kernel.ts";
import {
  WINDOW_ROWS,
  revealTop,
  uniformWindow,
  windowDebug,
  type RowWindow,
} from "../row-window.ts";
import { TableGridModel, type TableGridModelHeader } from "../table-grid-model.ts";
import { widgetStateIn } from "../host-services.ts";
import { Box } from "./box.ts";
import { EmptyNote } from "./empty-note.ts";
import { Icon } from "./icon.ts";
import { Table, withTableUpdates } from "./table.ts";
import { makeTableBody } from "./table-body.ts";
import { makeTableCell, type TableCell } from "./table-cell.ts";
import { makeTableHead, type TableHead } from "./table-head.ts";
import { makeTableHeaderCell, type TableHeaderCell } from "./table-header-cell.ts";
import { makeTableRow, type TableRow } from "./table-row.ts";
import { Text } from "./text.ts";
import {
  type DragSample,
  type ContextPressSample,
  Widget,
  percent,
  accentColor,
  colorPaint,
  foregroundColor,
  transparentColor,
  windowColor,
} from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { itemAt } from "../../../std/array.ts";
import { HandlerSlot, Listeners, uncaptured } from "../listeners.ts";

/** One column of a data table: its id, header, width and how it sorts and aligns. */
export interface DataTableColumn {
  /** The column's id (what persisted order, widths and sorting remember). */
  readonly id: string;
  /** The header's text. */
  readonly header: string;
  /** Clicking the header sorts by the column. */
  readonly sortable?: boolean;
  /** Its header has a drag handle to widen it (true by default). */
  readonly resizable?: boolean;
  /** The column's width in pixels. */
  readonly width?: number;
  /** The least width a drag leaves it. */
  readonly minWidth?: number;
  /** The greatest width a drag gives it. */
  readonly maxWidth?: number;
  /** How its cells' content aligns ("left" by default). */
  readonly align?: "left" | "right" | "center";
  /**
   * The program fills the column's cells on request: the table asks for the
   * cell of each row it shows through `onCellNeeded` and gives it back
   * through `onCellReleased` (a row's own `cells` entry for the column is
   * not shown, though it still sorts by its `sortKeys`).
   */
  readonly requested?: boolean;
}

/** A cell a table asks its program to fill (`onCellNeeded`), or gives back
 *  (`onCellReleased`): a cell of a column whose cells are `requested`. */
export interface DataTableCellRequest {
  /** The id of the row the cell is in. */
  readonly key: string;
  /** The id of the cell's column. */
  readonly column: string;
  /** The cell: an empty box the program puts the cell's content in (`child`). */
  readonly cell: Box;
}

/** One cell's content: text, a number, or a widget (a glyph and a name). */
export type DataTableCell = string | number | Widget;

/** Where the rows a table has made are, in the order shown (`visibleRange`). */
export interface DataTableRowRange {
  /** The first one's place. */
  readonly start: number;
  /** One past the last one's place. */
  readonly end: number;
}

/**
 * One row of a data table: its id and its cells, in column order. A widget
 * in a cell belongs to the table from then on (it is disposed when its row
 * leaves the data). `sortKeys` (in column order) sort by something other
 * than the cell's text — a size in bytes behind "12 KB".
 */
export interface DataTableRow {
  /** The row's id: what row events report. */
  readonly id: string;
  /** The row's cells, in the order of the columns. */
  readonly cells: readonly DataTableCell[];
  /** What each column sorts this row by, when not its cell's text. */
  readonly sortKeys?: readonly (string | number)[];
  /** The row shows as selected (the keys then move the selection). */
  readonly selected?: boolean;
  /** The row is dimmed. */
  readonly muted?: boolean;
}

/** A row was clicked (or reached by the keys): which, and with what modifiers. */
export interface DataTableRowClick {
  /** The row's id. */
  readonly id: string;
  /** Shift was held (extend a range). */
  readonly shift: boolean;
  /** Ctrl or Cmd was held (toggle the row). */
  readonly ctrlOrMeta: boolean;
}

/** A row was right-clicked: which, and where. */
export interface DataTableRowContext {
  /** The row's id. */
  readonly id: string;
  /** The pointer's x on the page. */
  readonly x: number;
  /** The pointer's y on the page. */
  readonly y: number;
  /** The modifier keys held. */
  readonly modifiers: ContextPressSample["modifiers"];
}

/** The table's empty area was right-clicked: where. */
export interface DataTableBackgroundContextMenuInfo {
  /** The pointer's x on the page. */
  readonly x: number;
  /** The pointer's y on the page. */
  readonly y: number;
  /** The modifier keys held. */
  readonly modifiers: ContextPressSample["modifiers"];
}

/**
 * One column of a designed table (`design`): what a designer stores for it.
 * `cell` and `sort` are the designer's per-item formulas (Wren expressions
 * over `item` and `index`) for a table filled from items; `design` itself
 * never reads them, so a program leaves them out.
 */
export interface DataTableDesignColumn {
  /** The column's id: unique in the table, what static rows key cells by. */
  readonly id: string;
  /** The header's text. */
  readonly header: string;
  /**
   * A designer's formula for what the column shows for each item of a table
   * filled from items (`item.name.value`; absent: nothing). `design` itself
   * does not read it.
   *
   * @wren-formula cells
   */
  readonly cell?: string;
  /**
   * A designer's formula for what the column sorts each item by, when not
   * its cell (absent or empty: the cell). `design` itself does not read it.
   *
   * @wren-formula sortKeys or=cell
   */
  readonly sort?: string;
  /** The column's width in pixels (at least 24). */
  readonly width: number;
  /** How its cells' content aligns. */
  readonly align: "left" | "center" | "right";
  /** Clicking the header sorts by the column. */
  readonly sortable: boolean;
  /** A static row's cells in this column are numbers, so they sort as numbers. */
  readonly valueType?: "text" | "number";
  /**
   * The column's cells are a designed template (the controls a designer
   * places in the column's cell), built for each row the table shows
   * (`requested`); its `cell` formula is not used.
   *
   * @wren-cell-template
   */
  readonly template?: boolean;
}

/** One row a designed static table shows: its id and its cells by column id. */
export interface DataTableDesignRow {
  /** The row's id: unique in the table. */
  readonly id: string;
  /** Its cells, keyed by column id, so reordering columns does not move them. */
  readonly cells: Readonly<Record<string, string | number>>;
}

/**
 * A table as a designer lays it out: its columns, where its rows come from
 * (rows of its own, or items a program fills it from) and the key its
 * columns' order, widths and sorting are kept under.
 */
export interface DataTableDesign {
  /**
   * "static": the rows below; "items": rows a program fills in.
   *
   * @wren-rows-from items
   */
  readonly source: "static" | "items";
  /** Remembers the columns' order, widths and sorting under this key. */
  readonly persistKey?: string;
  /** The columns, in order. */
  readonly columns: readonly DataTableDesignColumn[];
  /** A static table's rows. */
  readonly rows: readonly DataTableDesignRow[];
}

interface DataTableColumnDrop {
  readonly id: string;
  readonly after: boolean;
}

type KeyNavigationSample = Parameters<typeof listNavigationKey>[0];

const NO_KEY_MODIFIERS = { shift: false, alt: false, ctrl: false, meta: false } as const;
type T = DataTableRow;
// A one-line row (14px text, 4px padding, a 1px rule) and the header row,
// until a realized row reports its own height.
const ROW_ESTIMATE = 24;
const HEAD_ESTIMATE = 22;

/**
 * A table of rows under sortable, resizable, reorderable column headers —
 * Filer's list view, Mail's message list. Rows are values (`data`): an id
 * and cells. The app keeps the selection (a row's `selected`), or the table
 * keeps one pick by row id (`selectedKey`, `onSelectionChange`); `items`
 * fills it from a list, one row value per item. Clicks and
 * the arrow keys report a row through `onRowClick`, Enter and a
 * double-click through `onRowDblClick`. `persist(key)` remembers the
 * columns' order, widths and sorting. Past 400 rows only the rows near the
 * view exist (`rowWidget` and `onRowBuilt` cover those), so a printed long
 * table shows only them.
 *
 * @example
 * ```wren
 * import "gui/lists" for DataTable
 * var t = DataTable.new().columns([
 *   {"id": "name", "header": "Name", "sortable": true, "width": 160},
 *   {"id": "size", "header": "Size", "align": "right", "width": 80}
 * ]).data([
 *   {"id": "a", "cells": ["notes.txt", "2 KB"], "sortKeys": ["notes.txt", 2048]},
 *   {"id": "b", "cells": ["photo.png", "1 MB"], "sortKeys": ["photo.png", 1048576]}
 * ])
 * t.onRowClick {|e| System.print(e.id) }
 * System.print(t.visibleRowIds()) //> [a, b]
 * ```
 *
 * @wren-control icon=data-table size=320x160 min=60x40 event=RowClick
 * @wren-category Lists
 */
export class DataTable extends Widget {
  readonly #model: TableGridModel<T>;
  #columns: readonly DataTableColumn[] = [];
  readonly #rowClick = new Listeners<(click: DataTableRowClick) => void>();
  readonly #rowDoubleClick = new Listeners<(id: string) => void>();
  readonly #rowBuilt = new Listeners<(id: string) => void>();
  #rowById = new Map<string, TableRow>();
  #cellsByRow = new Map<string, Map<string, TableCell>>();
  readonly #rowContext = new Listeners<(context: DataTableRowContext) => void>();
  /** Cell widgets the app handed over, kept across renders until their row leaves. */
  #cellWidgets = new Set<Widget>();
  readonly #onEmptyContextMenu = new HandlerSlot<
    (info: DataTableBackgroundContextMenuInfo) => void
  >();
  #renderedTable: Table | null = null;
  #columnCells = new Map<string, Widget[]>();
  #headerCells = new Map<string, TableHeaderCell>();
  #dragColumnId: string | null = null;
  #resizeColumnId: string | null = null;
  #resizeStartWidth = 0;
  #multi = false;
  #rowSelection = false;
  #focused = false;
  /** A focused widget inside a cell. Selection refreshes retain it; if its
   *  row or content leaves, focus falls back to the table. */
  #focusedCell: WidgetId | null = null;
  #head: TableHead | null = null;
  /** The realized body rows, in order: rows `#range.start` up to `#range.end`. */
  #rowWidgets: TableRow[] = [];
  /** Body cells per column, for a resize drag. */
  #bodyCells = new Map<string, TableCell[]>();
  // Windowing: past WINDOW_ROWS rows the body holds a spacer row, the rows
  // near the view, and a spacer row. Every realized row is one line high.
  #windowed = false;
  #range: RowWindow = { start: 0, end: 0 };
  #scrollTop = 0;
  #scrollLeft = 0;
  #viewportHeight = 0;
  #rowHeight = ROW_ESTIMATE;
  #headHeight = HEAD_ESTIMATE;
  #spacers: readonly [TableRow, TableRow] | null = null;
  #remeasure: ReturnType<typeof setTimeout> | undefined;
  #ringed: TableRow | null = null;
  /** The keyboard's row, by identity so a sort does not move it. */
  #cursor: { readonly id: string } | null = null;
  /** The selection as it stood after the table last reported a row. When the
   *  app changes it by other means, the keys continue from the new one. */
  #reportedSelection: readonly string[] = [];
  /** The table keeps the pick itself (`selectedKey`, `onSelectionChange`):
   *  the row with `#pickedKey` shows selected, and a click or a key picks. */
  #keyed = false;
  #pickedKey: string | null = null;
  readonly #selectionChange = new Listeners<(key: string | null) => void>();
  /** The columns whose cells the program fills (`requested`). */
  #requested = new Set<string>();
  /** The boxes of the requested cells of the realized rows: row id → column id → box. */
  #cellBoxes = new Map<string, Map<string, Box>>();
  readonly #cellNeeded = new Listeners<(request: DataTableCellRequest) => void>();
  readonly #cellReleased = new Listeners<(request: DataTableCellRequest) => void>();

  /** Whether the last render had a column and a row. */
  readonly #hasRows = signal(false);
  /** "No rows" while it has no column or no row. */
  readonly #emptyNote = new EmptyNote(
    () => !this.#hasRows.get(),
    (note) => this.relative().child(note),
  );

  /** Makes an empty table (no columns, no rows). */
  constructor() {
    super("box", "scroll-region");
    this.grow()
      .minW(0)
      .minH(0)
      .scrollX()
      .scrollY()
      .uiFont()
      .semantics({ role: "grid", focusable: true })
      // One Tab stop for the whole table (roving selection): rows never take
      // focus, and while the table holds it the navigation keys move the row.
      .focusStop()
      .localKeys(["ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown", "Enter"])
      // The desktop's dashed accent ring (Tree's), inset so the scrolling edge
      // does not clip it, instead of the browser's own outline.
      .paintState("focus", new Style().focusRing())
      .onKeyEvent((event) => {
        if (event.kind !== "down") return;
        if (event.composing || this.#focusedCell !== null) return;
        return this.#navigate(event) ? { type: "consume" } : undefined;
      })
      .onFocusEvent((event) => {
        if (event.id === this.id) {
          this.#focused = event.focused;
          this.#paintCursor();
        } else if (event.focused) this.#focusedCell = event.id;
        else if (this.#focusedCell === event.id) this.#focusedCell = null;
      })
      .onScrollEvent((event) => {
        if (event.id !== this.id) return;
        this.#scrollLeft = event.left;
        // Tracked at every size: a table that grows past the threshold while
        // scrolled must window around where it is, not from the top.
        if (event.top === this.#scrollTop) return;
        this.#scrollTop = Math.max(0, event.top);
        if (this.#windowed) this.#renderWindow();
      })
      .onResize((event) => {
        if (event.id !== this.id || event.height === this.#viewportHeight) return;
        this.#viewportHeight = Math.max(0, event.height);
        if (this.#windowed) this.#renderWindow();
      })
      .onContextPressEvent((event) => {
        if (!this.#onEmptyContextMenu.get()) return;
        this.#onEmptyContextMenu.get()?.({
          x: event.clientX,
          y: event.clientY,
          modifiers: event.modifiers,
        });
        return { type: "consume" };
      });
    this.#model = new TableGridModel<T>(
      () => {
        this.#render();
      },
      () => widgetStateIn(this.hostServices, "DataTable"),
    );
    // Its columns' order, widths and sorting are kept where it is shown.
    this.whenHostServices((services) => {
      this.#model.restore(widgetStateIn(services, "DataTable"));
    });
    this.own(() => {
      clearTimeout(this.#remeasure);
      // Cell widgets are the table's whether or not their row is realized.
      for (const widget of this.#cellWidgets) widget.dispose();
      this.#cellWidgets.clear();
    });
  }

  /**
   * The note shown while it has no rows ("" shows none).
   *
   * @wren-design label=Empty_Text
   * @wren-default "No rows"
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

  /** Sets the columns. */
  columns(columns: readonly DataTableColumn[]): this {
    this.#columns = columns;
    this.#requested = new Set(columns.filter((c) => c.requested).map((c) => c.id));
    this.#model.setColumns(
      columns.map((column, index) => ({
        ...column,
        accessor: (row: T) => {
          const key = row.sortKeys?.[index];
          if (key !== undefined) return key;
          const cell = row.cells[index];
          return typeof cell === "string" || typeof cell === "number" ? cell : "";
        },
      })),
    );
    return this;
  }

  /** The columns (`columns`). */
  getColumns(): readonly DataTableColumn[] {
    return this.#columns;
  }

  /**
   * Sets the rows. Widgets in cells of rows that are gone are disposed.
   *
   * @wren-rows dim=muted
   */
  data(rows: readonly DataTableRow[]): this {
    // A pick whose row left the data lets go (reported, as a list's pick is),
    // so a later row that reuses the id is not picked by it.
    const dropped = this.#pickedKey !== null && !rows.some((row) => row.id === this.#pickedKey);
    if (dropped) this.#pickedKey = null;
    const kept = new Set<Widget>();
    for (const row of rows)
      for (const cell of row.cells) if (cell instanceof WidgetNode) kept.add(cell);
    this.#rows = rows;
    this.#model.setData(rows);
    for (const widget of this.#cellWidgets) if (!kept.has(widget)) widget.dispose();
    this.#cellWidgets = kept;
    if (dropped) for (const handler of this.#selectionChange.values()) handler(null);
    return this;
  }

  /** The rows (`data`). */
  getData(): readonly DataTableRow[] {
    return this.#rows;
  }

  #rows: readonly DataTableRow[] = [];

  /** `data()` that follows a signal. */
  bindData(source: ReadSignal<readonly DataTableRow[]>): this {
    return this.own(effect(() => this.data(source.get())));
  }

  /**
   * Lays the table out as a designer stores it: its columns, the key they
   * are kept under and, for a static table, its rows (a column whose
   * `valueType` is "number" gives numbers). An items table keeps its rows:
   * a program fills them in.
   *
   * @wren-spec columns
   * @wren-editor table-columns
   * @wren-default {"source": "static", "columns": [{"id": "column1", "header": "Name", "cell": "", "width": 160, "align": "left", "sortable": true}], "rows": []}
   */
  design(spec: DataTableDesign): this {
    this.columns(
      spec.columns.map(({ id, header, width, align, sortable, template }) => ({
        id,
        header,
        width,
        align,
        sortable,
        ...(template ? { requested: true } : {}),
      })),
    );
    if (spec.persistKey) this.persist(spec.persistKey);
    if (spec.source === "static")
      this.data(
        spec.rows.map((row) => ({
          id: row.id,
          cells: spec.columns.map((column) => {
            const value = row.cells[column.id] ?? "";
            return column.valueType === "number" && value !== "" ? Number(value) : value;
          }),
        })),
      );
    return this;
  }

  /**
   * Picks the row with this id (null: none), as a click would, and keeps
   * the pick: the row shows selected whatever its own `selected` says, the
   * pick follows its id through new data (new data without it drops it,
   * reported as null), and a click or the arrow keys pick (reported through
   * `onSelectionChange`). A pick made here is not reported.
   */
  selectedKey(key: string | null): this {
    this.#keyed = true;
    if (key === this.#pickedKey) return this;
    this.#pickedKey = key;
    this.#render();
    return this;
  }

  /** The id of the picked row (see `selectedKey`), or null. */
  getSelectedKey(): string | null {
    return this.#pickedKey;
  }

  /**
   * The user picked a row (a click, or the arrow keys): its id. The table
   * keeps the pick from then on (see `selectedKey`).
   */
  onSelectionChange(handler: (key: string | null) => void): this {
    this.#keyed = true;
    this.#selectionChange.add(handler);
    return this;
  }

  /** Remembers the columns' order, widths and sorting under `key`. */
  persist(key: string): this {
    this.#model.setPersist(key);
    return this;
  }

  /**
   * Runs when a row is clicked, or reached by the arrow keys.
   *
   * @wren-design
   */
  onRowClick(handler: (click: DataTableRowClick) => void): this {
    this.#rowClick.add(handler);
    return this;
  }

  /**
   * Runs when a row is double-clicked, or Enter is pressed on it.
   *
   * @wren-design
   */
  onRowDblClick(handler: (id: string) => void): this {
    this.#rowDoubleClick.add(handler);
    return this;
  }

  /** The app shows a selection through its rows' `selected`: the arrow keys
   *  move it (reporting each row through `onRowClick`). Without this they
   *  move a cursor ring and Enter opens the row. */
  rowSelection(on = true): this {
    this.#rowSelection = on;
    return this;
  }

  /** Whether the app shows the selection through its rows (`rowSelection`). */
  isRowSelection(): boolean {
    return this.#rowSelection;
  }

  /** The app's selection takes Shift: Shift+Up/Down/Home/End/PageUp/PageDown
   *  report the row with `shift` set, as a Shift-click does, so the app can
   *  extend its range from its own anchor. Single-select tables leave Shift
   *  chords to the window. */
  multiSelect(): this {
    this.#multi = true;
    return this;
  }

  /**
   * Runs when a row is right-clicked.
   *
   * @wren-design
   */
  onRowContextMenu(handler: (context: DataTableRowContext) => void): this {
    const first = this.#rowContext.size === 0;
    this.#rowContext.add(handler);
    if (first)
      uncaptured(() => {
        this.#render();
      });
    return this;
  }

  /** Runs when the table's empty area is right-clicked. */
  onEmptyContextMenu(value: (info: DataTableBackgroundContextMenuInfo) => void): this {
    this.#onEmptyContextMenu.set(value);
    uncaptured(() => {
      this.#render();
    });
    return this;
  }

  /**
   * A row's widget is ready after a data, column or sorting update. Rows
   * with the same id retain their widget; access it through `rowWidget(id)`.
   */
  onRowBuilt(handler: (id: string) => void): this {
    this.#rowBuilt.add(handler);
    return this;
  }

  /** The widget of the row with this id, while it is shown. */
  rowWidget(id: string): Widget | undefined {
    return this.#rowById.get(id);
  }

  /** The rows' ids in the order shown (sorted). */
  visibleRowIds(): string[] {
    return this.#model.visibleRows().map((row) => row.id);
  }

  /** The row widgets that exist now, in the order shown (sorted): every row,
   *  or past 400 rows the ones near the view (`visibleRange`). */
  getRowWidgets(): readonly Widget[] {
    return this.#rowWidgets;
  }

  /** Where the rows that exist now are, in the order shown: rows `start`
   *  up to (not including) `end`. */
  visibleRange(): DataTableRowRange {
    return { start: this.#range.start, end: this.#range.end };
  }

  /**
   * A cell of a `requested` column is coming into view (its row was made, or
   * scrolled near the view): put its content in `e.cell`. A cell stays while
   * its row is shown, whatever new data or sorting comes.
   *
   * @wren-cells
   */
  onCellNeeded(handler: (request: DataTableCellRequest) => void): this {
    this.#cellNeeded.add(handler);
    return this;
  }

  /**
   * A requested cell left the view (its row left the data or the view, or
   * its column went or stopped being requested): `e.cell` is the program's
   * again, to dispose with whatever it built in it.
   */
  onCellReleased(handler: (request: DataTableCellRequest) => void): this {
    this.#cellReleased.add(handler);
    return this;
  }

  /** Gives back every requested cell whose row or column is not in `kept`,
   *  taking it out of its table cell first. */
  #releaseCells(kept: ReadonlyMap<string, ReadonlyMap<string, Box>>): void {
    for (const [key, boxes] of this.#cellBoxes)
      for (const [column, cell] of boxes) {
        if (kept.get(key)?.get(column) === cell) continue;
        cell.parent?.remove(cell);
        if (this.#cellReleased.size === 0) {
          cell.dispose();
          continue;
        }
        for (const handler of this.#cellReleased.values()) handler({ key, column, cell });
      }
  }

  #headerCell(header: TableGridModelHeader): TableHeaderCell {
    const spec = this.#columns.find((column) => column.id === header.id);
    const cell = makeTableHeaderCell()
      .dataHeader(header.sortable)
      .w(header.width)
      .weight(600)
      .align(spec?.align ?? "left")
      .padY(2)
      .padX(10)
      .foreground(foregroundColor(0.95))
      .borderBottom(accentColor(0.4))
      .noSelect()
      .ellipsis()
      .lineAlign("middle")
      .boxBorder()
      .onDrag((event) => this.#dragHeader(header.id, event));
    cell.child(new Text(header.label).style("inline").lineAlign("middle"));
    if (header.sortable) {
      cell.cursor("pointer").onClick(() => {
        this.#model.toggleSorting(header.id);
      });
      if (header.sorted) {
        cell.child(
          new Icon(header.sorted === "asc" ? "chevron-up-2" : "chevron-down-2")
            .w(12)
            .h(12)
            .mL(4)
            .lineAlign("middle")
            .opacity(0.85),
        );
      }
    }
    if (header.resizable) {
      cell.child(
        widgetKernel(
          new Box()
            .absolute()
            .top(0)
            .right(0)
            .w(6)
            .h(percent(100))
            .cursor("col-resize")
            .noSelect()
            .ownsTouch(),
        )
          .semantics({ role: "separator", label: `Resize ${header.label || header.id}` })
          .background(transparentColor())
          .hover(new Style().background(accentColor(0.5)))
          .onClick(() => ({ type: "consume" }))
          .onDrag((event) => this.#resizeHeader(header.id, event)),
      );
    }
    this.#headerCells.set(header.id, cell);
    this.#columnCells.set(header.id, [cell]);
    return cell;
  }

  #render(): void {
    const focusedCell = this.#focusedCell;
    this.#columnCells.clear();
    this.#headerCells.clear();
    if (this.#ringed) widgetKernel(this.#ringed).paint({ focusMark: false });
    this.#ringed = null;
    const headers = this.#model.headers();
    const count = this.#model.rowCount();
    this.#hasRows.set(headers.length > 0 && count > 0);
    if (!headers.length) {
      for (const widget of this.#cellWidgets) widget.parent?.remove(widget);
      this.#releaseCells(new Map());
      this.#cellBoxes = new Map();
      this.#renderedTable?.dispose();
      this.#renderedTable = null;
      this.#head = null;
      this.#spacers = null;
      this.#rowById = new Map();
      this.#cellsByRow = new Map();
      this.#bodyCells.clear();
      this.#rowWidgets = [];
      this.replaceChildren(this.#emptyNote.children);
      if (focusedCell !== null) {
        this.#focusedCell = null;
        this.focus(true);
      }
      return;
    }
    if (!this.#renderedTable) {
      this.#renderedTable = new Table()
        .wFull()
        .fixedLayout()
        .size(14)
        .foreground(foregroundColor(0.9))
        .children([makeTableHead().sticky().z(1).background(windowColor()), makeTableBody()]);
      this.replaceChildren([this.#renderedTable, ...this.#emptyNote.children]);
    }
    const renderedTable = this.#renderedTable;
    this.#windowed = count > WINDOW_ROWS;
    const built: string[] = [];
    withTableUpdates(renderedTable, () => {
      renderedTable.minW(headers.reduce((sum, header) => sum + header.width, 0));
      const headRow = makeTableRow();
      for (const header of headers) headRow.child(this.#headerCell(header));
      if (this.#windowed)
        headRow.onResize(({ id, height }) => {
          if (id === headRow.id && height > 0) this.#adoptHeights(height, null);
        });
      const head = renderedTable.childNodes[0] as TableHead;
      for (const previous of head.childNodes.slice()) previous.dispose();
      head.replaceChildren([headRow]);
      this.#head = head;
      this.#fillBody(this.#window(count), count, built);
    });
    this.#paintCursor();
    if (focusedCell !== null && !this.#containsWidget(focusedCell)) {
      this.#focusedCell = null;
      this.focus(true);
    }
    for (const id of this.#rowById.keys())
      for (const handler of this.#rowBuilt.values()) handler(id);
  }

  /** The rows to realize: all of them, or (windowed) the ones near the view. */
  #window(count: number): RowWindow {
    if (!this.#windowed) return { start: 0, end: count };
    const max = Math.max(0, this.#headHeight + count * this.#rowHeight - this.#viewportHeight);
    this.#scrollTop = Math.min(this.#scrollTop, max);
    return uniformWindow(
      count,
      this.#scrollTop,
      this.#viewportHeight,
      this.#rowHeight,
      this.#headHeight,
    );
  }

  /** A scroll or resize of a windowed table: realize the rows that now show. */
  #renderWindow(): void {
    const table = this.#renderedTable;
    if (!table || !this.#windowed) return;
    const count = this.#model.rowCount();
    const range = this.#window(count);
    if (range.start === this.#range.start && range.end === this.#range.end) return;
    const focusedCell = this.#focusedCell;
    if (this.#ringed) widgetKernel(this.#ringed).paint({ focusMark: false });
    this.#ringed = null;
    const built: string[] = [];
    withTableUpdates(table, () => {
      this.#fillBody(range, count, built);
    });
    this.#paintCursor();
    if (focusedCell !== null && !this.#containsWidget(focusedCell)) {
      this.#focusedCell = null;
      this.focus(true);
    }
    // Rows that were already realized were reported when they were made.
    for (const id of built) for (const handler of this.#rowBuilt.values()) handler(id);
  }

  /** A realized row's (or the header row's) height, once laid out. Spacer
   *  sizes and the window follow it on the next turn. */
  #adoptHeights(head: number | null, row: number | null): void {
    let changed = false;
    if (head !== null && Math.abs(head - this.#headHeight) >= 0.5) {
      this.#headHeight = head;
      changed = true;
    }
    if (row !== null && Math.abs(row - this.#rowHeight) >= 0.5) {
      this.#rowHeight = row;
      changed = true;
    }
    if (!changed || this.#remeasure !== undefined) return;
    this.#remeasure = setTimeout(() => {
      this.#remeasure = undefined;
      if (!this.#windowed || !this.#renderedTable || this.lifecycle === "disposed") return;
      windowDebug("DataTable", "row height", this.#rowHeight, "head", this.#headHeight);
      this.#range = { start: -1, end: -1 };
      this.#renderWindow();
    }, 0);
  }

  /** Realizes the body rows `range` of `count`; rows that stay keep their
   *  widgets, rows that leave are disposed (the app's cell widgets stay the
   *  table's until their row leaves the data). Ids of new rows go in `built`. */
  #fillBody(range: RowWindow, count: number, built: string[]): void {
    const table = requiredValue(this.#renderedTable, "data-table.ts: expected this.#renderedTable");
    const oldRows = this.#rowById;
    const oldCells = this.#cellsByRow;
    this.#rowById = new Map();
    this.#cellsByRow = new Map();
    this.#bodyCells = new Map();
    this.#rowWidgets = [];
    if (this.#windowed && (range.start !== this.#range.start || range.end !== this.#range.end))
      windowDebug("DataTable", "rows", range.start, range.end, "of", count);
    this.#range = range;
    const body = requiredValue(table.childNodes[1], "data-table.ts: expected table body");
    const specs = new Map(this.#columns.map((column) => [column.id, column]));
    const boxes = new Map<string, Map<string, Box>>();
    const needed: DataTableCellRequest[] = [];
    const rows = this.#model.rowsIn(range.start, range.end);
    for (let offset = 0; offset < rows.length; offset++) {
      const index = range.start + offset;
      const value = rows[offset];
      if (!value) continue;
      let row = oldRows.get(value.original.id);
      if (!row) {
        row = makeTableRow()
          .borderBottom(accentColor(0.12))
          .hover(new Style().background(accentColor(0.1)))
          // A row-click callback can replace the data, so deliver a double
          // click in the same handler even if the callback removes this row.
          .onClick((event) => {
            // Row clicks put navigation here; a click in an editor leaves
            // focus and the caret in that editor.
            if (this.#focusedCell === null) this.focus(true);
            if (this.#navigable()) this.#cursor = { id: value.original.id };
            this.#clickRow({
              id: value.original.id,
              shift: event.modifiers.shift,
              ctrlOrMeta: event.modifiers.ctrl || event.modifiers.meta,
            });
            this.#reportedSelection = this.#selectedRows().map((row) => row.id);
            this.#paintCursor();
            if (event.clickCount > 1) this.#doubleClickRow(value.original.id);
          });
        widgetKernel(row).onContextPressEvent((event) => {
          if (!this.#rowContext.size) return;
          const context = {
            id: value.original.id,
            x: event.clientX,
            y: event.clientY,
            modifiers: event.modifiers,
          };
          for (const handler of this.#rowContext.values()) handler(context);
          return { type: "consume" };
        });
        if (this.#windowed) {
          const made = row;
          made.onResize(({ id, height }) => {
            if (id === made.id && height > 0 && this.#windowed) this.#adoptHeights(null, height);
          });
        }
        built.push(value.original.id);
      }
      row.background(index % 2 === 0 ? accentColor(0.04) : transparentColor());
      if (this.#isSelected(value.original))
        widgetKernel(row.background(accentColor(0.22))).semantics({ selected: true });
      else widgetKernel(row).semantics({ selected: false });
      row.opacity(value.original.muted ? 0.55 : 1);
      const cells = new Map<string, TableCell>();
      for (const valueCell of value.cells) {
        const spec = specs.get(valueCell.columnId);
        if (!spec) continue;
        const cell = (oldCells.get(value.original.id)?.get(valueCell.columnId) ?? makeTableCell())
          .w(valueCell.width)
          .padY(4)
          .padX(10)
          .align(spec.align ?? "left")
          .lineAlign("middle")
          .ellipsis()
          .boxBorder();
        let column = this.#bodyCells.get(valueCell.columnId);
        if (!column) this.#bodyCells.set(valueCell.columnId, (column = []));
        column.push(cell);
        const content = itemAt(valueCell.row.cells, this.#columns.indexOf(spec));
        if (this.#requested.has(valueCell.columnId)) {
          // The program fills it: the same box while the row stays.
          const key = value.original.id;
          let box = this.#cellBoxes.get(key)?.get(valueCell.columnId);
          if (!box) {
            box = new Box().minW(0);
            needed.push({ key, column: valueCell.columnId, cell: box });
          }
          let held = boxes.get(key);
          if (!held) boxes.set(key, (held = new Map<string, Box>()));
          held.set(valueCell.columnId, box);
          if (cell.childNodes.length !== 1 || cell.childNodes[0] !== box)
            cell.text("").replaceChildren([box]);
        } else if (content instanceof WidgetNode) {
          cell.text("").replaceChildren([content]);
        } else {
          cell.replaceChildren([]).text(String(content ?? ""));
        }
        cells.set(valueCell.columnId, cell);
      }
      row.replaceChildren([...cells.values()]);
      this.#cellsByRow.set(value.original.id, cells);
      this.#rowById.set(value.original.id, row);
      this.#rowWidgets.push(row);
    }
    if (this.#windowed) {
      const spacers = (this.#spacers ??= [makeTableRow(), makeTableRow()]);
      spacers[0].h(range.start * this.#rowHeight);
      spacers[1].h((count - range.end) * this.#rowHeight);
      body.replaceChildren([spacers[0], ...this.#rowWidgets, spacers[1]]);
    } else {
      body.replaceChildren(this.#rowWidgets);
      for (const spacer of this.#spacers ?? []) spacer.dispose();
      this.#spacers = null;
    }
    // Requested cells that leave go back to the program before their table
    // cells are disposed (which would take them along).
    this.#releaseCells(boxes);
    this.#cellBoxes = boxes;
    for (const [id, cells] of oldCells) {
      for (const [column, cell] of cells) {
        if (this.#cellsByRow.get(id)?.get(column) === cell) continue;
        // The app's widget outlives a cell that leaves the window.
        for (const child of cell.childNodes.slice())
          if (this.#cellWidgets.has(child as Widget)) cell.remove(child);
        cell.dispose();
      }
    }
    for (const [id, row] of oldRows) if (!this.#rowById.has(id)) row.dispose();
    for (const request of needed) for (const handler of this.#cellNeeded.values()) handler(request);
  }

  #containsWidget(id: WidgetId): boolean {
    const contains = (widget: WidgetNode): boolean =>
      widget.id === id || widget.childNodes.some(contains);
    return contains(this);
  }

  // ── Keyboard ─────────────────────────────────────────────────────────────

  #clickRow(click: DataTableRowClick): void {
    if (this.#keyed && click.id !== this.#pickedKey) {
      this.#pickedKey = click.id;
      this.#render();
      for (const handler of this.#selectionChange.values()) handler(click.id);
    }
    for (const handler of this.#rowClick.values()) handler(click);
  }

  #doubleClickRow(id: string): void {
    for (const handler of this.#rowDoubleClick.values()) handler(id);
  }

  /** A table shows a selection when a row is marked `selected` and it takes
   *  row clicks; the keys then move that selection. */
  #selectable(): boolean {
    return this.#keyed || (this.#rowSelection && this.#rowClick.size > 0);
  }

  /** Whether rows have an action for the keys to reach. */
  #navigable(): boolean {
    return this.#keyed || this.#rowClick.size > 0 || this.#rowDoubleClick.size > 0;
  }

  #isSelected(row: T): boolean {
    return this.#keyed ? row.id === this.#pickedKey : row.selected === true;
  }

  #selectedRows(): T[] {
    return this.#model.visibleRows().filter((row) => this.#isSelected(row));
  }

  /** The row the keys move from: the table's cursor, unless the app has
   *  changed its selection since the table last reported one (the keys then
   *  continue from the first selected row). -1 when there is neither. */
  #cursorIndex(): number {
    const rows = this.#model.visibleRows();
    const selected = this.#selectedRows();
    const reported = new Set(this.#reportedSelection);
    const changed =
      selected.length !== reported.size || selected.some((row) => !reported.has(row.id));
    if (this.#cursor && !(this.#selectable() && changed)) {
      const cursor = this.#cursor.id;
      const index = rows.findIndex((row) => row.id === cursor);
      if (index >= 0) return index;
    }
    const first = itemAt(selected, 0);
    return first === undefined ? -1 : rows.indexOf(first);
  }

  /** Rows per page: the scrolling viewport less the sticky header row. */
  #pageSize(): number {
    // A windowed table knows its viewport and row height from its own events.
    if (this.#windowed)
      return listPageSize(this.#viewportHeight - this.#headHeight, this.#rowHeight);
    const viewport = listViewportHeight(this);
    const head = this.#head?.measure().height ?? 0;
    return listPageSize(viewport - head, this.#rowWidgets[0]?.measure().height ?? 0);
  }

  /** Roving selection. Up/Down/Home/End/PageUp/PageDown report the row they
   *  land on through `onRowClick` (a click's select-one; with `multiSelect`,
   *  Shift reports a Shift-click). Enter does what a double-click does. A
   *  table with no selection of its own moves only its cursor ring, and Enter
   *  activates through `onRowDblClick`, or `onRowClick` when that is the
   *  row's only action. A table with no row actions leaves the keys to the
   *  browser, which scrolls it. Returns whether the key was used. */
  #navigate(event: KeyNavigationSample): boolean {
    const { shift, alt, ctrl, meta } = event.modifiers;
    if (alt || ctrl || meta) return false;
    if (!this.#navigable()) return false;
    const rows = this.#model.visibleRows();
    const selectable = this.#selectable();
    if (event.key === "Enter") {
      if (shift) return false;
      const index = this.#cursorIndex();
      const value = itemAt(rows, index);
      if (!value) return false;
      if (this.#rowDoubleClick.size) this.#doubleClickRow(value.id);
      else if (!selectable && this.#rowClick.size)
        this.#clickRow({ id: value.id, shift: false, ctrlOrMeta: false });
      else return false;
      return true;
    }
    if (shift && !(this.#multi && selectable)) return false;
    const key = listNavigationKey({ key: event.key, modifiers: NO_KEY_MODIFIERS });
    if (!key) return false;
    const index = this.#cursorIndex();
    const page = key === "PageUp" || key === "PageDown" ? this.#pageSize() : 1;
    const next = listNavigationIndex(key, index, rows.length, page);
    const value = itemAt(rows, next);
    if (!value) return true;
    this.#cursor = { id: value.id };
    // A clamped press at either end reports nothing, unless a plain key would
    // still change the selection (a range collapses to its end row).
    const selected = this.#selectedRows();
    const settled = shift || (selected.length === 1 && selected[0]?.id === value.id);
    if (selectable && (next !== index || !settled)) {
      this.#clickRow({ id: value.id, shift, ctrlOrMeta: false });
      this.#reportedSelection = this.#selectedRows().map((row) => row.id);
    }
    this.#reveal();
    return true;
  }

  /** Scroll the cursor row into view. The header row is sticky, so a row
   *  revealed at the top edge would sit under it: reveal the row above first
   *  (the header row for the first body row). A body row is never shorter
   *  than the header (same font, more padding), so the row below it clears
   *  the header. */
  #reveal(): void {
    const index = this.#cursorIndex();
    if (this.#windowed) {
      // Rows are one height: scroll by arithmetic, then realize what shows.
      if (index >= 0) {
        const top = revealTop(
          this.#scrollTop,
          this.#viewportHeight,
          this.#headHeight + index * this.#rowHeight,
          this.#rowHeight,
          this.#headHeight,
        );
        if (top !== this.#scrollTop) {
          this.#scrollTop = top;
          this.#renderWindow();
          if (this.lifecycle === "mounted") this.scrollTo(this.#scrollLeft, top);
        }
      }
      this.#paintCursor();
      return;
    }
    const row = itemAt(this.#rowWidgets, index);
    if (row?.lifecycle === "mounted") {
      const above = index === 0 ? this.#head?.childNodes[0] : this.#rowWidgets[index - 1];
      if (above?.lifecycle === "mounted") above.scrollIntoView();
      row.scrollIntoView();
    }
    this.#paintCursor();
  }

  /** The cursor row is ringed while the table has focus and the row is not
   *  already marked by the selection wash (a row the app declined to select,
   *  or any row of a table with no selection). */
  #paintCursor(): void {
    const index = this.#focused && this.#cursor ? this.#cursorIndex() : -1;
    const value = index < 0 ? undefined : this.#model.visibleRows()[index];
    const row = index < 0 ? undefined : this.#rowWidgets[index - this.#range.start];
    const next = row && value && !this.#isSelected(value) ? row : null;
    if (next === this.#ringed) return;
    if (this.#ringed) widgetKernel(this.#ringed).paint({ focusMark: false });
    if (next)
      // It wears the focus ring while the table's focus came by keyboard.
      widgetKernel(next).paint({ focusMark: true });
    this.#ringed = next;
  }

  #resizeHeader(id: string, event: DragSample): WidgetEventResponse {
    if (event.phase === "start") {
      this.#resizeColumnId = id;
      this.#resizeStartWidth = this.#model.headers().find((header) => header.id === id)?.width ?? 0;
      return { type: "consume" };
    }
    if (this.#resizeColumnId !== id) return { type: "consume" };
    if (event.phase === "cancel") {
      const width = this.#model.resizeColumn(id, this.#resizeStartWidth, false);
      this.#setColumnWidth(id, width);
      this.#resizeColumnId = null;
      return { type: "consume" };
    }
    const width = this.#model.resizeColumn(id, this.#resizeStartWidth + event.deltaX, false);
    this.#setColumnWidth(id, width);
    if (event.phase === "end") {
      this.#resizeColumnId = null;
      this.#model.resizeColumn(id, width, true);
    }
    return { type: "consume" };
  }

  #setColumnWidth(id: string, width: number): void {
    for (const cell of this.#columnCells.get(id) ?? []) cell.w(width);
    for (const cell of this.#bodyCells.get(id) ?? []) cell.w(width);
    this.#renderedTable?.minW(this.#model.headers().reduce((sum, header) => sum + header.width, 0));
  }

  #dragHeader(id: string, event: DragSample): WidgetEventResponse {
    if (event.phase === "start") {
      this.#dragColumnId = id;
      this.#showColumnDrop(undefined);
      return { type: "prevent-default" };
    }
    if (this.#dragColumnId !== id) return { type: "consume" };
    if (event.phase === "cancel") {
      this.#dragColumnId = null;
      this.#showColumnDrop(undefined);
      return { type: "prevent-default" };
    }
    if (Math.hypot(event.deltaX, event.deltaY) < 4) return { type: "prevent-default" };
    const target = this.#columnDropAt(event.clientX, event.clientY);
    if (event.phase === "move") {
      this.#showColumnDrop(target);
      return { type: "prevent-default" };
    }
    const source = this.#dragColumnId;
    this.#dragColumnId = null;
    this.#showColumnDrop(undefined);
    if (target) this.#model.reorderColumn(source, target.id, target.after);
    return { type: "consume" };
  }

  #columnDropAt(x: number, y: number): DataTableColumnDrop | undefined {
    const root = this.measure();
    if (x < root.left || x > root.right || y < root.top || y > root.bottom) return;
    for (const [id, cell] of this.#headerCells) {
      if (id === this.#dragColumnId) continue;
      const bounds = cell.measure();
      if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) continue;
      return { id, after: x >= bounds.left + bounds.width / 2 };
    }
    return undefined;
  }

  #showColumnDrop(target: DataTableColumnDrop | undefined): void {
    for (const [id, cell] of this.#headerCells) {
      widgetKernel(cell).paint({
        outline:
          target?.id === id
            ? { width: 1, color: colorPaint(accentColor(0.85)), offset: -1 }
            : undefined,
      });
    }
  }
}
