// Semantic DataTable widget.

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
import { TableGridModel, type TableGridModelHeader } from "../table-grid-model.ts";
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
}

/** One cell's content: text, a number, or a widget (a glyph and a name). */
export type DataTableCell = string | number | Widget;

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

interface DataTableColumnDrop {
  readonly id: string;
  readonly after: boolean;
}

type KeyNavigationSample = Parameters<typeof listNavigationKey>[0];

const NO_KEY_MODIFIERS = { shift: false, alt: false, ctrl: false, meta: false } as const;
type T = DataTableRow;

/**
 * A table of rows under sortable, resizable, reorderable column headers —
 * Filer's list view, Mail's message list. Rows are values (`data`): an id
 * and cells. The app keeps the selection (a row's `selected`); clicks and
 * the arrow keys report a row through `onRowClick`, Enter and a
 * double-click through `onRowDblClick`. `persist(key)` remembers the
 * columns' order, widths and sorting.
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
export class DataTable extends Box {
  readonly #model: TableGridModel<T>;
  #columns: readonly DataTableColumn[] = [];
  #rowClick: ((click: DataTableRowClick) => void)[] = [];
  #rowDoubleClick: ((id: string) => void)[] = [];
  #rowBuilt: ((id: string) => void)[] = [];
  #rowById = new Map<string, TableRow>();
  #cellsByRow = new Map<string, Map<string, TableCell>>();
  #rowContext: ((context: DataTableRowContext) => void)[] = [];
  /** Cell widgets the app handed over, kept across renders until their row leaves. */
  #cellWidgets = new Set<Widget>();
  #onEmptyContextMenu: ((info: DataTableBackgroundContextMenuInfo) => void) | null = null;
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
  #rowWidgets: TableRow[] = [];
  #ringed: TableRow | null = null;
  /** The keyboard's row, by identity so a sort does not move it. */
  #cursor: { readonly id: string } | null = null;
  /** The selection as it stood after the table last reported a row. When the
   *  app changes it by other means, the keys continue from the new one. */
  #reportedSelection: readonly string[] = [];

  /** Whether the last render had a column and a row. */
  readonly #hasRows = signal(false);
  /** "No rows" while it has no column or no row. */
  readonly #emptyNote = new EmptyNote(
    () => !this.#hasRows.get(),
    (note) => this.relative().child(note),
  );

  /** Makes an empty table (no columns, no rows). */
  constructor() {
    super("scroll-region");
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
      // The desktop's dashed accent ring (Tree's), inset so the scrolling edge
      // does not clip it, instead of the browser's own outline.
      .focusStyle(new Style().outline(accentColor(0.55), 1, -1, "dashed"))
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
      .onContextPressEvent((event) => {
        if (!this.#onEmptyContextMenu) return;
        this.#onEmptyContextMenu({
          x: event.clientX,
          y: event.clientY,
          modifiers: event.modifiers,
        });
        return { type: "consume" };
      });
    this.#model = new TableGridModel<T>(() => this.#render());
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

  /** Sets the rows. Widgets in cells of rows that are gone are disposed. */
  data(rows: readonly DataTableRow[]): this {
    const kept = new Set<Widget>();
    for (const row of rows)
      for (const cell of row.cells) if (cell instanceof WidgetNode) kept.add(cell as Widget);
    this.#model.setData(rows);
    for (const widget of this.#cellWidgets) if (!kept.has(widget)) widget.dispose();
    this.#cellWidgets = kept;
    return this;
  }

  /** `data()` that follows a signal. */
  bindData(source: ReadSignal<readonly DataTableRow[]>): this {
    return this.own(effect(() => this.data(source.get())));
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
    this.#rowClick.push(handler);
    return this;
  }

  /**
   * Runs when a row is double-clicked, or Enter is pressed on it.
   *
   * @wren-design
   */
  onRowDblClick(handler: (id: string) => void): this {
    this.#rowDoubleClick.push(handler);
    return this;
  }

  /** The app shows a selection through its rows' `selected`: the arrow keys
   *  move it (reporting each row through `onRowClick`). Without this they
   *  move a cursor ring and Enter opens the row. */
  rowSelection(on = true): this {
    this.#rowSelection = on;
    return this;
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
    const first = this.#rowContext.length === 0;
    this.#rowContext.push(handler);
    if (first) this.#render();
    return this;
  }

  /** Runs when the table's empty area is right-clicked. */
  onEmptyContextMenu(value: (info: DataTableBackgroundContextMenuInfo) => void): this {
    this.#onEmptyContextMenu = value;
    this.#render();
    return this;
  }

  /**
   * A row's widget is ready after a data, column or sorting update. Rows
   * with the same id retain their widget; access it through `rowWidget(id)`.
   */
  onRowBuilt(handler: (id: string) => void): this {
    this.#rowBuilt.push(handler);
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

  #headerCell(header: TableGridModelHeader): TableHeaderCell {
    const spec = this.#columns.find((column) => column.id === header.id);
    const cell = makeTableHeaderCell()
      // Preserve the compact header line box when inline labels become grid content.
      .lineHeight({ unit: "px", value: 15.2 })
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
            .touchAction("none"),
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
    const oldRows = this.#rowById;
    const oldCells = this.#cellsByRow;
    this.#rowById = new Map();
    this.#cellsByRow = new Map();
    this.#columnCells.clear();
    this.#headerCells.clear();
    this.#rowWidgets = [];
    if (this.#ringed) widgetKernel(this.#ringed).paint({ outline: undefined });
    this.#ringed = null;
    const headers = this.#model.headers();
    this.#hasRows.set(headers.length > 0 && this.#model.rows().length > 0);
    if (!headers.length) {
      for (const widget of this.#cellWidgets) widget.parent?.remove(widget);
      this.#renderedTable?.dispose();
      this.#renderedTable = null;
      this.#head = null;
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
    withTableUpdates(renderedTable, () => {
      renderedTable.minW(headers.reduce((sum, header) => sum + header.width, 0));
      const headRow = makeTableRow();
      for (const header of headers) headRow.child(this.#headerCell(header));
      const head = renderedTable.childNodes[0]! as TableHead;
      for (const previous of head.childNodes.slice()) previous.dispose();
      head.replaceChildren([headRow]);
      this.#head = head;
      const body = renderedTable.childNodes[1]!;
      const specs = new Map(this.#columns.map((column) => [column.id, column]));
      const rows = this.#model.rows();
      for (let index = 0; index < rows.length; index++) {
        const value = rows[index];
        const row =
          oldRows.get(value.original.id) ??
          makeTableRow()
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
        row.background(index % 2 === 0 ? accentColor(0.04) : transparentColor());
        if (!oldRows.has(value.original.id)) {
          widgetKernel(row).onContextPressEvent((event) => {
            if (!this.#rowContext.length) return;
            const context = {
              id: value.original.id,
              x: event.clientX,
              y: event.clientY,
              modifiers: event.modifiers,
            };
            for (const handler of this.#rowContext.slice()) handler(context);
            return { type: "consume" };
          });
        }
        if (value.original.selected)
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
          this.#columnCells.get(valueCell.columnId)?.push(cell);
          const content = valueCell.row.cells[this.#columns.indexOf(spec)];
          if (content instanceof WidgetNode) {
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
      body.replaceChildren(this.#rowWidgets);
      for (const [id, cells] of oldCells) {
        for (const [column, cell] of cells) {
          if (this.#cellsByRow.get(id)?.get(column) === cell) continue;
          for (const widget of this.#cellWidgets) if (widget.parent === cell) cell.remove(widget);
          cell.dispose();
        }
      }
      for (const [id, row] of oldRows) if (!this.#rowById.has(id)) row.dispose();
    });
    this.#paintCursor();
    if (focusedCell !== null && !this.#containsWidget(focusedCell)) {
      this.#focusedCell = null;
      this.focus(true);
    }
    for (const id of this.#rowById.keys())
      for (const handler of this.#rowBuilt.slice()) handler(id);
  }

  #containsWidget(id: WidgetId): boolean {
    const contains = (widget: WidgetNode): boolean =>
      widget.id === id || widget.childNodes.some(contains);
    return contains(this);
  }

  // ── Keyboard ─────────────────────────────────────────────────────────────

  #clickRow(click: DataTableRowClick): void {
    for (const handler of this.#rowClick.slice()) handler(click);
  }

  #doubleClickRow(id: string): void {
    for (const handler of this.#rowDoubleClick.slice()) handler(id);
  }

  /** A table shows a selection when a row is marked `selected` and it takes
   *  row clicks; the keys then move that selection. */
  #selectable(): boolean {
    return this.#rowSelection && this.#rowClick.length > 0;
  }

  /** Whether rows have an action for the keys to reach. */
  #navigable(): boolean {
    return this.#rowClick.length > 0 || this.#rowDoubleClick.length > 0;
  }

  #isSelected(row: T): boolean {
    return row.selected === true;
  }

  #selectedRows(): T[] {
    return this.#model
      .rows()
      .map((value) => value.original)
      .filter((row) => row.selected);
  }

  /** The row the keys move from: the table's cursor, unless the app has
   *  changed its selection since the table last reported one (the keys then
   *  continue from the first selected row). -1 when there is neither. */
  #cursorIndex(): number {
    const rows = this.#model.rows();
    const selected = this.#selectedRows();
    const reported = new Set(this.#reportedSelection);
    const changed =
      selected.length !== reported.size || selected.some((row) => !reported.has(row.id));
    if (this.#cursor && !(this.#selectable() && changed)) {
      const cursor = this.#cursor.id;
      const index = rows.findIndex((value) => value.original.id === cursor);
      if (index >= 0) return index;
    }
    const first = selected[0];
    return first === undefined ? -1 : rows.findIndex((value) => value.original.id === first.id);
  }

  /** Rows per page: the scrolling viewport less the sticky header row. */
  #pageSize(): number {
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
    const rows = this.#model.rows();
    const selectable = this.#selectable();
    if (event.key === "Enter") {
      if (shift) return false;
      const index = this.#cursorIndex();
      const value = rows[index];
      if (!value) return false;
      if (this.#rowDoubleClick.length) this.#doubleClickRow(value.original.id);
      else if (!selectable && this.#rowClick.length)
        this.#clickRow({ id: value.original.id, shift: false, ctrlOrMeta: false });
      else return false;
      return true;
    }
    if (shift && !(this.#multi && selectable)) return false;
    const key = listNavigationKey({ key: event.key, modifiers: NO_KEY_MODIFIERS });
    if (!key) return false;
    const index = this.#cursorIndex();
    const page = key === "PageUp" || key === "PageDown" ? this.#pageSize() : 1;
    const next = listNavigationIndex(key, index, rows.length, page);
    const value = rows[next];
    if (!value) return true;
    this.#cursor = { id: value.original.id };
    // A clamped press at either end reports nothing, unless a plain key would
    // still change the selection (a range collapses to its end row).
    const selected = this.#selectedRows();
    const settled = shift || (selected.length === 1 && selected[0]?.id === value.original.id);
    if (selectable && (next !== index || !settled)) {
      this.#clickRow({ id: value.original.id, shift, ctrlOrMeta: false });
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
    const row = this.#rowWidgets[index];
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
    const value = this.#model.rows()[index];
    const row = this.#rowWidgets[index];
    const next = row && value && !this.#isSelected(value.original) ? row : null;
    if (next === this.#ringed) return;
    if (this.#ringed) widgetKernel(this.#ringed).paint({ outline: undefined });
    if (next)
      widgetKernel(next).paint({
        outline: {
          width: 1,
          color: colorPaint(accentColor(0.55)),
          offset: -1,
          pattern: "dashed",
        },
      });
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
