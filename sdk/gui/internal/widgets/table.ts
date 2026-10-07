// Retained Table widget (#950). Its parts — head, body, rows and cells — are
// made by the table itself (toolkit consolidation PR 5), so the Toolbox has
// one Table and no loose parts.

import { makeTableBody, type TableBody } from "./table-body.ts";
import { makeTableHead, type TableHead } from "./table-head.ts";
import { Widget } from "./widget.ts";

/**
 * A table of rows and cells: `head()` and `body()` give its two sections,
 * `row()` adds a row to one, and `cell(text)` / `headerCell(text)` add a
 * cell to a row. Every part is a widget, styled like any other.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Table
 * var t = Table.new()
 * var head = t.head().row()
 * head.headerCell("Name")
 * head.headerCell("Age")
 * var row = t.body().row()
 * row.cell("Ada")
 * row.cell("36")
 * ```
 *
 * @example
 * ```ts
 * import { Table } from "../../sdk/gui/toolkit.ts";
 * const table = new Table();
 * const row = table.body().row();
 * row.cell("Ada");
 * row.cell("36").align("right");
 * ```
 *
 * @wren-control icon=numbered-list size=240x120 min=40x30 event=Click
 * @wren-category Tables
 */
export class Table extends Widget {
  #head: TableHead | null = null;
  #body: TableBody | null = null;

  /** Makes an empty table. */
  constructor() {
    super("data-table");
  }

  /** The table's header section (made, at the top, the first time it is
   *  asked for; made again if it was taken out or disposed). */
  head(): TableHead {
    if (!this.#head || this.#head.parent !== this || this.#head.lifecycle === "disposed") {
      this.#head = makeTableHead();
      this.insert(this.#head, 0);
    }
    return this.#head;
  }

  /** The table's body section (made, after the header, the first time it is
   *  asked for; made again if it was taken out or disposed). */
  body(): TableBody {
    if (!this.#body || this.#body.parent !== this || this.#body.lifecycle === "disposed") {
      this.#body = makeTableBody();
      this.child(this.#body);
    }
    return this.#body;
  }

  /** Sizes columns by the first row alone (fast, predictable widths). */
  fixedLayout(): this {
    return this.layout({ tableLayout: "fixed" });
  }

  /** Shares one border between neighbouring cells. */
  borderCollapse(): this {
    return this.layout({ borderCollapse: true });
  }
}
