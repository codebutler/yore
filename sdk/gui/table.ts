// table.ts — the toolkit's Table widgets, a Wren module of their own
// ("gui/table") so a program that does not use them does not compile them.
// TypeScript imports them from toolkit.ts, which re-exports this file.

/**
 * Tables of rows and cells: `Table` and the parts it makes (`TableHead`,
 * `TableBody`, `TableRow`, `TableCell`, `TableHeaderCell`).
 *
 * They are widgets like any other (`gui/toolkit`'s `Widget` is their base);
 * this module only groups them. A table of records the user sorts and
 * picks from is `gui/lists`'s `DataTable`.
 *
 * @example
 * ```wren
 * import "gui/table" for Table
 * var t = Table.new()
 * t.body().row().cell("Ada")
 * ```
 *
 * @example
 * ```ts
 * import { Table } from "../../sdk/gui/toolkit.ts";
 * const t = new Table();
 * t.body().row().cell("Ada");
 * ```
 *
 * @wren-service
 */
export { Table } from "./internal/widgets/table.ts";
export { TableBody } from "./internal/widgets/table-body.ts";
export { TableCell } from "./internal/widgets/table-cell.ts";
export { TableHead } from "./internal/widgets/table-head.ts";
export { TableHeaderCell } from "./internal/widgets/table-header-cell.ts";
export { TableRow } from "./internal/widgets/table-row.ts";
