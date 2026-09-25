// Semantic DataTable widget.

import type { WidgetEventResponse } from "../../platform/renderer/types.ts";
import { effect, type ReadSignal } from "../../std/signal.ts";
import { WidgetNode } from "../widget-kernel.ts";
import { TableGridModel, type TableGridModelHeader } from "../table-grid-model.ts";
import { Box } from "./box.ts";
import { Icon } from "./icon.ts";
import { Table } from "./table.ts";
import { TableBody } from "./table-body.ts";
import { TableCell } from "./table-cell.ts";
import { TableHead } from "./table-head.ts";
import { TableHeaderCell } from "./table-header-cell.ts";
import { TableRow } from "./table-row.ts";
import { Span } from "./span.ts";
import {
  type DragSample,
  type ContextPressSample,
  Widget,
  percent,
  accentColor,
  foregroundColor,
  transparentColor,
} from "./widget.ts";

export interface DataTableColumn<T> {
  readonly id: string;
  readonly header: string;
  readonly accessor: (row: T) => string | number;
  readonly cell?: (row: T) => string | number | WidgetNode;
  readonly sortable?: boolean;
  readonly resizable?: boolean;
  readonly width?: number;
  readonly minWidth?: number;
  readonly maxWidth?: number;
  readonly align?: "left" | "right" | "center";
}

export interface DataTableRowClickInfo {
  readonly shift: boolean;
  readonly ctrlOrMeta: boolean;
}

export interface DataTableRowContextMenuInfo {
  readonly x: number;
  readonly y: number;
  readonly modifiers: ContextPressSample["modifiers"];
}

export interface DataTableBackgroundContextMenuInfo {
  readonly x: number;
  readonly y: number;
  readonly modifiers: ContextPressSample["modifiers"];
}

interface DataTableColumnDrop {
  readonly id: string;
  readonly after: boolean;
}

export class DataTable<T = unknown> extends Box {
  readonly #model: TableGridModel<T>;
  #columns: readonly DataTableColumn<T>[] = [];
  #rowClass: ((row: T, index: number) => string | null) | null = null;
  #onRowClick: ((row: T, index: number, info: DataTableRowClickInfo) => void) | null = null;
  #onRowDoubleClick: ((row: T, index: number) => void) | null = null;
  #configureRow: ((row: T, index: number, widget: TableRow) => void) | null = null;
  #onRowContextMenu: ((row: T, index: number, info: DataTableRowContextMenuInfo) => void) | null =
    null;
  #onEmptyContextMenu: ((info: DataTableBackgroundContextMenuInfo) => void) | null = null;
  #renderedTable: Table | null = null;
  #columnCells = new Map<string, Widget[]>();
  #headerCells = new Map<string, TableHeaderCell>();
  #dragColumnId: string | null = null;
  #resizeColumnId: string | null = null;
  #resizeStartWidth = 0;

  constructor() {
    super("scroll-region");
    this.grow()
      .minW(0)
      .minH(0)
      .scrollX()
      .scrollY()
      .onContextPress((event) => {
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

  columns(columns: readonly DataTableColumn<T>[]): this {
    this.#columns = columns;
    this.#model.setColumns(columns);
    return this;
  }

  data(rows: readonly T[]): this {
    this.#model.setData(rows);
    return this;
  }

  bindData(source: ReadSignal<readonly T[]>): this {
    return this.own(effect(() => this.#model.setData(source.get())));
  }

  persist(key: string): this {
    this.#model.setPersist(key);
    return this;
  }

  rowClass(value: (row: T, index: number) => string | null): this {
    this.#rowClass = value;
    this.#render();
    return this;
  }

  onRowClick(value: (row: T, index: number, info: DataTableRowClickInfo) => void): this {
    this.#onRowClick = value;
    return this;
  }

  onRowDblClick(value: (row: T, index: number) => void): this {
    this.#onRowDoubleClick = value;
    return this;
  }

  configureRow(value: (row: T, index: number, widget: TableRow) => void): this {
    this.#configureRow = value;
    this.#render();
    return this;
  }

  onRowContextMenu(
    value: (row: T, index: number, info: DataTableRowContextMenuInfo) => void,
  ): this {
    this.#onRowContextMenu = value;
    this.#render();
    return this;
  }

  onEmptyContextMenu(value: (info: DataTableBackgroundContextMenuInfo) => void): this {
    this.#onEmptyContextMenu = value;
    this.#render();
    return this;
  }

  refresh(): this {
    this.#render();
    return this;
  }

  visibleRows(): T[] {
    return this.#model.visibleRows();
  }

  #headerCell(header: TableGridModelHeader): TableHeaderCell {
    const spec = this.#columns.find((column) => column.id === header.id);
    const cell = new TableHeaderCell()
      .dataHeader(header.sortable)
      .sticky()
      .z(1)
      .w(header.width)
      .weight(600)
      .align(spec?.align ?? "left")
      .padY(2)
      .padX(10)
      .color(foregroundColor(0.95))
      .borderBottom(accentColor(0.4))
      .noSelect()
      .ellipsis()
      .lineAlign("middle")
      .boxBorder()
      .onDrag((event) => this.#dragHeader(header.id, event));
    cell.child(new Span(header.label).lineAlign("middle"));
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
        new Box()
          .absolute()
          .top(0)
          .right(0)
          .w(6)
          .h(percent(100))
          .cursor("col-resize")
          .noSelect()
          .touchAction("none")
          .semantics({ role: "separator", label: `Resize ${header.label || header.id}` })
          .bg(transparentColor())
          .hover((style) => style.bg(accentColor(0.5)))
          .onClick(() => ({ type: "consume" }))
          .onDrag((event) => this.#resizeHeader(header.id, event)),
      );
    }
    this.#headerCells.set(header.id, cell);
    this.#columnCells.set(header.id, [cell]);
    return cell;
  }

  #render(): void {
    this.#renderedTable?.dispose();
    this.#renderedTable = null;
    this.#columnCells.clear();
    this.#headerCells.clear();
    const headers = this.#model.headers();
    if (!headers.length) {
      this.replaceChildren([]);
      return;
    }
    const headRow = new TableRow();
    for (const header of headers) headRow.child(this.#headerCell(header));
    const head = new TableHead().child(headRow);
    const body = new TableBody();
    const specs = new Map(this.#columns.map((column) => [column.id, column]));
    const rows = this.#model.rows();
    for (let index = 0; index < rows.length; index++) {
      const value = rows[index];
      const row = new TableRow()
        .borderBottom(accentColor(0.12))
        .when(index % 2 === 0, (widget) => widget.bg(accentColor(0.04)))
        .hover((style) => style.bg(accentColor(0.1)))
        // One handler for both: a row-click callback that refreshes (Filer's
        // selection) rebuilds every row, disposing this one before a separate
        // double-click listener on it could see the same press.
        .onClick((event) => {
          this.#onRowClick?.(value.original, index, {
            shift: event.modifiers.shift,
            ctrlOrMeta: event.modifiers.ctrl || event.modifiers.meta,
          });
          if (event.clickCount > 1) this.#onRowDoubleClick?.(value.original, index);
        });
      if (this.#onRowContextMenu) {
        row.onContextPress((event) => {
          this.#onRowContextMenu?.(value.original, index, {
            x: event.clientX,
            y: event.clientY,
            modifiers: event.modifiers,
          });
          return { type: "consume" };
        });
      }
      const selected = this.#rowClass?.(value.original, index)
        ?.split(/\s+/)
        .includes("is-selected");
      if (selected) row.bg(accentColor(0.22)).semantics({ selected: true });
      for (const valueCell of value.cells) {
        const spec = specs.get(valueCell.columnId);
        if (!spec) continue;
        const cell = new TableCell()
          .w(valueCell.width)
          .padY(4)
          .padX(10)
          .align(spec.align ?? "left")
          .lineAlign("middle")
          .ellipsis()
          .boxBorder();
        this.#columnCells.get(valueCell.columnId)?.push(cell);
        const content = spec.cell?.(valueCell.row) ?? spec.accessor(valueCell.row);
        if (content instanceof WidgetNode) cell.child(content);
        else cell.text(String(content ?? ""));
        row.child(cell);
      }
      this.#configureRow?.(value.original, index, row);
      body.child(row);
    }
    this.#renderedTable = new Table()
      .wFull()
      .fixedLayout()
      .borderCollapse()
      // 12px Krypton reads at the size 15px VT323 did (VT323's glyphs are
      // small for their em) and keeps the rows at their old height.
      .mono()
      .size(12)
      .color(foregroundColor(0.9))
      .children([head, body]);
    this.replaceChildren([this.#renderedTable]);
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
      cell.paint({
        outline: target?.id === id ? { width: 1, color: accentColor(0.85), offset: -1 } : undefined,
      });
    }
  }
}
