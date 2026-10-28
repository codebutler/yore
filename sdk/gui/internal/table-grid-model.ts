// Private headless state engine for DataTable. TanStack owns sorting, column
// order, and sizing; sdk/gui/toolkit.ts renders the resulting values with
// ordinary YoreUI widgets. This module never creates or retains DOM nodes.

import {
  createTable,
  getCoreRowModel,
  getSortedRowModel,
} from "../../../vendor/tanstack-table/tanstack-table.mjs";
import type { ColumnDef, Table, TableState, Updater } from "@tanstack/table-core";
import type { WidgetStateStore } from "./host-services.ts";

export interface TableGridModelColumn<T> {
  readonly id: string;
  readonly header: string;
  readonly accessor: (row: T) => string | number;
  readonly sortable?: boolean;
  readonly resizable?: boolean;
  readonly width?: number;
  readonly minWidth?: number;
  readonly maxWidth?: number;
}

export interface TableGridModelHeader {
  readonly id: string;
  readonly label: string;
  readonly width: number;
  readonly sortable: boolean;
  readonly resizable: boolean;
  readonly sorted: false | "asc" | "desc";
}

export interface TableGridModelCell<T> {
  readonly columnId: string;
  readonly row: T;
  readonly width: number;
}

export interface TableGridModelRow<T> {
  readonly original: T;
  readonly cells: readonly TableGridModelCell<T>[];
}

const DEFAULT_STATE_PROBE = createTable<unknown>({
  data: [],
  columns: [],
  initialState: {},
  state: {},
  onStateChange: () => {},
  getCoreRowModel: getCoreRowModel(),
  renderFallbackValue: null,
});
const DEFAULT_STATE: TableState = DEFAULT_STATE_PROBE.initialState;

function freshState(): TableState {
  return structuredClone(DEFAULT_STATE);
}

const PERSIST_PREFIX = "yore-table.";
interface PersistSnapshot {
  sorting?: TableState["sorting"];
  columnSizing?: TableState["columnSizing"];
  columnOrder?: TableState["columnOrder"];
}

function readPersist(store: WidgetStateStore, key: string): PersistSnapshot | null {
  try {
    const raw = store.read(PERSIST_PREFIX + key);
    return raw ? (JSON.parse(raw) as PersistSnapshot) : null;
  } catch {
    return null;
  }
}

function writePersist(store: WidgetStateStore, key: string, snapshot: PersistSnapshot): void {
  try {
    store.write(PERSIST_PREFIX + key, JSON.stringify(snapshot));
  } catch {
    // Persistence is best-effort when storage is unavailable or full.
  }
}

export class TableGridModel<T> {
  #columns: readonly TableGridModelColumn<T>[] = [];
  #data: readonly T[] = [];
  #state = freshState();
  #table: Table<T> | null = null;
  #persistKey: string | null = null;
  #persistLoaded = false;

  /** `store` answers where the table keeps its state now (its widget's
   *  environment's), or null while it has none. */
  constructor(
    private readonly onChange: () => void,
    private readonly store: () => WidgetStateStore | null = () => null,
  ) {}

  setColumns(columns: readonly TableGridModelColumn<T>[]): void {
    this.#columns = columns;
    this.#rebuild();
  }

  setData(data: readonly T[]): void {
    this.#data = data;
    this.#rebuild();
  }

  setPersist(key: string): void {
    this.#persistKey = key;
    this.#persistLoaded = false;
    this.#loadPersist(this.store());
    this.#rebuild();
  }

  /** The table has a store now (it was shown): read what it keeps there, if
   *  it has not read it yet. */
  restore(store: WidgetStateStore | null): void {
    if (!store || !this.#persistKey || this.#persistLoaded) return;
    this.#loadPersist(store);
    this.#rebuild();
  }

  headers(): readonly TableGridModelHeader[] {
    const group = this.#table?.getHeaderGroups()[0];
    if (!group) return [];
    return group.headers.map((header) => ({
      id: header.column.id,
      label: String(header.column.columnDef.header ?? ""),
      width: header.getSize(),
      sortable: header.column.getCanSort(),
      resizable: header.column.getCanResize(),
      sorted: header.column.getIsSorted(),
    }));
  }

  rows(): readonly TableGridModelRow<T>[] {
    return this.rowsIn(0, Infinity);
  }

  /** The rows from `start` up to `end`, in order shown. Only these rows'
   *  cells are made: a windowed table asks for the rows it realizes. */
  rowsIn(start: number, end: number): readonly TableGridModelRow<T>[] {
    if (!this.#table) return [];
    return this.#table
      .getRowModel()
      .rows.slice(start, end)
      .map((row) => ({
        original: row.original,
        cells: row.getVisibleCells().map((cell) => ({
          columnId: cell.column.id,
          row: row.original,
          width: cell.column.getSize(),
        })),
      }));
  }

  /** How many rows are shown. */
  rowCount(): number {
    return this.#table?.getRowModel().rows.length ?? 0;
  }

  visibleRows(): T[] {
    return this.#table?.getRowModel().rows.map((row) => row.original) ?? [];
  }

  toggleSorting(id: string): void {
    this.#table?.getColumn(id)?.toggleSorting();
  }

  reorderColumn(sourceId: string, targetId: string, after: boolean): void {
    const table = this.#table;
    if (!table || sourceId === targetId) return;
    const order = table.getAllLeafColumns().map((column) => column.id);
    const from = order.indexOf(sourceId);
    if (from < 0) return;
    order.splice(from, 1);
    let to = order.indexOf(targetId);
    if (to < 0) return;
    if (after) to += 1;
    order.splice(to, 0, sourceId);
    table.setColumnOrder(order);
  }

  resizeColumn(id: string, requestedWidth: number, commit: boolean): number {
    const spec = this.#columns.find((column) => column.id === id);
    if (!spec) return requestedWidth;
    const width = Math.max(
      spec.minWidth ?? 40,
      Math.min(spec.maxWidth ?? Infinity, requestedWidth),
    );
    this.#updateState(
      {
        ...this.#state,
        columnSizing: { ...this.#state.columnSizing, [id]: width },
      },
      commit,
    );
    if (commit) this.#savePersist();
    return width;
  }

  /** Read the kept state once, from the first store there is. */
  #loadPersist(store: WidgetStateStore | null): void {
    if (!this.#persistKey || this.#persistLoaded || !store) return;
    const stored = readPersist(store, this.#persistKey);
    if (stored) {
      if (Array.isArray(stored.sorting)) this.#state.sorting = stored.sorting;
      if (stored.columnSizing && typeof stored.columnSizing === "object") {
        this.#state.columnSizing = stored.columnSizing;
      }
      if (Array.isArray(stored.columnOrder)) this.#state.columnOrder = stored.columnOrder;
    }
    this.#persistLoaded = true;
  }

  #savePersist(): void {
    const store = this.store();
    if (!this.#persistKey || !store) return;
    writePersist(store, this.#persistKey, {
      sorting: this.#state.sorting,
      columnSizing: this.#state.columnSizing,
      columnOrder: this.#state.columnOrder,
    });
  }

  #updateState(next: TableState, notify = true): void {
    this.#state = next;
    this.#table?.setOptions((previous) => ({ ...previous, state: next }));
    if (notify) this.onChange();
  }

  #rebuild(): void {
    this.#loadPersist(this.store());
    if (this.#columns.length === 0) {
      this.#table = null;
      this.onChange();
      return;
    }

    const columns: ColumnDef<T, unknown>[] = this.#columns.map((column) => ({
      id: column.id,
      accessorFn: column.accessor,
      header: column.header,
      enableSorting: column.sortable !== false,
      enableResizing: column.resizable !== false,
      size: column.width ?? 150,
      minSize: column.minWidth ?? 40,
      maxSize: column.maxWidth ?? Number.MAX_SAFE_INTEGER,
    }));

    this.#table = createTable<T>({
      data: this.#data.slice(),
      columns,
      state: this.#state,
      onStateChange: (updater: Updater<TableState>) => {
        const next = typeof updater === "function" ? updater(this.#state) : updater;
        this.#updateState(next);
        this.#savePersist();
      },
      getCoreRowModel: getCoreRowModel(),
      getSortedRowModel: getSortedRowModel(),
      enableSorting: true,
      enableColumnResizing: true,
      columnResizeMode: "onChange",
      renderFallbackValue: null,
    });
    this.onChange();
  }
}
