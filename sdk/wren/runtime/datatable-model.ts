// Designer-owned DataTable configuration. The toolkit DataTable stays a
// generic grid; Wrench turns this document data into its columns and rows.

export interface TableColumnSpec {
  readonly id: string;
  readonly header: string;
  /** Wren expressions evaluated with `item` and `index` for bound tables. */
  readonly cell: string;
  readonly sort?: string;
  readonly width: number;
  readonly align: "left" | "center" | "right";
  readonly sortable: boolean;
  /** Static row cells use numbers for numeric columns, so sorting is numeric. */
  readonly valueType?: "text" | "number";
}

export interface TableStaticRowSpec {
  readonly id: string;
  /** Keyed by column id so reordering columns does not move values. */
  readonly cells: Readonly<Record<string, string | number>>;
}

export interface DataTableSpec {
  readonly source: "static" | "items";
  /** Optional layout key for persisted column order, widths, and sorting. */
  readonly persistKey?: string;
  readonly columns: readonly TableColumnSpec[];
  readonly rows: readonly TableStaticRowSpec[];
}

export function newDataTableSpec(): DataTableSpec {
  return {
    source: "static",
    columns: [
      { id: "column1", header: "Name", cell: "", width: 160, align: "left", sortable: true },
    ],
    rows: [],
  };
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Parse a saved table without letting malformed data break a whole form. */
export function parseDataTableSpec(value: unknown, at: string): DataTableSpec {
  if (!object(value)) throw new Error(`${at} must be an object.`);
  if (value.source !== "static" && value.source !== "items")
    throw new Error(`${at}.source must be static or items.`);
  if (value.persistKey !== undefined && typeof value.persistKey !== "string")
    throw new Error(`${at}.persistKey must be text.`);
  if (!Array.isArray(value.columns) || !Array.isArray(value.rows))
    throw new Error(`${at}.columns and .rows must be lists.`);
  const names = new Set<string>();
  const columns: TableColumnSpec[] = value.columns.map((raw: unknown, i: number) => {
    if (!object(raw)) throw new Error(`${at}.columns[${String(i)}] must be an object.`);
    const { id, header, cell, sort, width, align, sortable, valueType } = raw;
    if (typeof id !== "string" || !/^[a-z][A-Za-z0-9_]*$/.test(id) || names.has(id))
      throw new Error(`${at}.columns[${String(i)}].id must be a unique identifier.`);
    names.add(id);
    if (typeof header !== "string" || typeof cell !== "string")
      throw new Error(`${at}.columns[${String(i)}] needs a header and cell expression.`);
    if (sort !== undefined && typeof sort !== "string")
      throw new Error(`${at}.columns[${String(i)}].sort must be text.`);
    if (typeof width !== "number" || !Number.isFinite(width) || width < 24)
      throw new Error(`${at}.columns[${String(i)}].width must be at least 24.`);
    if (align !== "left" && align !== "center" && align !== "right")
      throw new Error(`${at}.columns[${String(i)}].align must be left, center or right.`);
    if (typeof sortable !== "boolean")
      throw new Error(`${at}.columns[${String(i)}].sortable must be true or false.`);
    if (valueType !== undefined && valueType !== "text" && valueType !== "number")
      throw new Error(`${at}.columns[${String(i)}].valueType must be text or number.`);
    return {
      id,
      header,
      cell,
      ...(sort ? { sort } : {}),
      width,
      align,
      sortable,
      ...(valueType === "number" ? { valueType } : {}),
    };
  });
  const rowIds = new Set<string>();
  const rows: TableStaticRowSpec[] = value.rows.map((raw: unknown, i: number) => {
    if (!object(raw) || typeof raw.id !== "string" || !raw.id || rowIds.has(raw.id))
      throw new Error(`${at}.rows[${String(i)}].id must be unique text.`);
    rowIds.add(raw.id);
    if (!object(raw.cells)) throw new Error(`${at}.rows[${String(i)}].cells must be an object.`);
    const cells: Record<string, string | number> = {};
    for (const [key, cell] of Object.entries(raw.cells)) {
      if (!names.has(key) || (typeof cell !== "string" && typeof cell !== "number"))
        throw new Error(`${at}.rows[${String(i)}].cells.${key} is not a table cell.`);
      cells[key] = cell;
    }
    return { id: raw.id, cells };
  });
  return {
    source: value.source,
    ...(value.persistKey ? { persistKey: value.persistKey } : {}),
    columns,
    rows,
  };
}

export function staticTableRows(spec: DataTableSpec): {
  id: string;
  cells: (string | number)[];
}[] {
  return spec.rows.map((row) => ({
    id: row.id,
    cells: spec.columns.map((column) => {
      const value = row.cells[column.id] ?? "";
      return column.valueType === "number" && value !== "" ? Number(value) : value;
    }),
  }));
}
