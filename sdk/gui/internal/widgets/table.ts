import { projectTableBorders } from "./table-borders.ts";
import type { LayoutState, Length } from "../../../platform/renderer/types.ts";
import { WidgetNode } from "../../widget-kernel.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { cellWidths, projectTable, tableLayouts } from "./table-values.ts";
// Retained Table widget (#950). Its parts — head, body, rows and cells — are
// made by the table itself (toolkit consolidation PR 5), so the Toolbox has
// one Table and no loose parts.

import { makeTableBody, type TableBody } from "./table-body.ts";
import { makeTableHead, type TableHead } from "./table-head.ts";
import { Widget } from "./widget.ts";

const layoutBatches = new WeakMap<Table, (update: () => void) => void>();

/** Toolkit compositions rebuild a whole data set before deriving its grid. */
export function withTableUpdates(table: Table, update: () => void): void {
  layoutBatches.get(table)!(update);
}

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
  #batchDepth = 0;
  #fixed = false;
  #availableWidth: number | undefined;
  #measuring = false;
  #autoRows: WidgetNode[] = [];
  #minimum: Length | undefined;
  #updating = false;
  #head: TableHead | null = null;
  #body: TableBody | null = null;

  /** Makes an empty table. */
  constructor() {
    super("box");
    layoutBatches.set(this, (update) => {
      this.#batchDepth++;
      try {
        update();
      } finally {
        if (--this.#batchDepth === 0) this.#tracks();
      }
    });
    this.semantics({ role: "table" });
    this.onResize((event) => {
      if (event.id === this.id && this.#availableWidth !== event.width) {
        this.#availableWidth = event.width;
        if (this.#fixed) this.#tracks();
      }
      this.#distribute();
    });
    this.layout({ mode: "grid", shrink: 0, gap: 0 });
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
    this.#fixed = true;
    this.#tracks();
    return this;
  }

  protected override layout(changes: Partial<LayoutState>): this {
    if (#updating in this && !this.#updating) {
      if ("minWidth" in changes) this.#minimum = changes.minWidth;
      tableLayouts.set(this, { ...tableLayouts.get(this), ...changes });
    }
    return super.layout(changes);
  }

  protected override descendantChanged(
    node: WidgetNode,
    area: "layout" | "paint" | "content" | "children",
  ): void {
    if (#updating in this && !this.#updating && this.#batchDepth === 0) this.#tracks();
    super.descendantChanged(node, area);
  }

  // First realize intrinsic tracks, then distribute the available width in
  // those proportions. Measurements are renderer-neutral receipts; both hosts
  // get the same final grid values, including after descendant content or typography changes.
  #distribute(): void {
    if (!this.#measuring || this.lifecycle !== "mounted" || this.#updating) return;
    const rows = this.#autoRows;
    const count = this.state.layout.columnTracks?.length ?? 0;
    const boundaries = new Map<number, number>();
    for (const row of rows) {
      let column = 0;
      for (const cell of row.childNodes) {
        const rect = cell.measure();
        boundaries.set(column, rect.left);
        column += widgetKernel(cell).state.layout.columnSpan ?? 1;
        boundaries.set(column, rect.right);
      }
    }
    const start = boundaries.get(0),
      end = boundaries.get(count);
    if (start === undefined || end === undefined || end <= start) return;
    const width = end - start;
    const weights = Array.from({ length: count }, (_, i) =>
      Math.max(
        0,
        (boundaries.get(i + 1) ?? start + (width * (i + 1)) / count) -
          (boundaries.get(i) ?? start + (width * i) / count),
      ),
    );
    this.#measuring = false;
    this.#updating = true;
    try {
      projectTable(this, {
        columnTracks: weights.map((value, i) =>
          i === count - 1
            ? { unit: "fraction", value: 1 }
            : { unit: "percent", value: (value / width) * 100 },
        ),
      });
    } finally {
      this.#updating = false;
    }
  }

  #tracks(): void {
    if (this.#updating || this.lifecycle === "disposed") return;
    this.#updating = true;
    try {
      const groups = this.childNodes.filter(
        (node) => widgetKernel(node).state.semantics.role === "rowgroup",
      );
      const rows = this.childNodes.flatMap((node) =>
        widgetKernel(node).state.semantics.role === "rowgroup"
          ? node.childNodes.filter((row) => widgetKernel(row).state.semantics.role === "row")
          : widgetKernel(node).state.semantics.role === "row"
            ? [node]
            : [],
      );
      const visible = rows.filter(
        (row) =>
          !widgetKernel(row).state.layout.hidden &&
          !(row.parent && widgetKernel(row.parent).state.layout.hidden),
      );
      const span = (cell: WidgetNode) => widgetKernel(cell).state.layout.columnSpan ?? 1;
      const count = Math.max(
        1,
        ...visible.map((row) => row.childNodes.reduce((sum, cell) => sum + span(cell), 0)),
      );
      const widths: (Length | undefined)[] = Array.from({ length: count });
      let column = 0;
      for (const cell of visible[0]?.childNodes ?? []) {
        const width = cellWidths.get(cell);
        if (width && (width.unit === "px" || width.unit === "percent"))
          for (let n = 0; n < span(cell); n++)
            widths[column + n] = { ...width, value: width.value / span(cell) };
        column += span(cell);
      }
      if (!this.#fixed) {
        for (const row of visible) {
          let index = 0;
          for (const cell of row.childNodes) {
            const width = cellWidths.get(cell);
            if (
              span(cell) === 1 &&
              width &&
              (width.unit === "fill" || width.unit === "percent" || width.unit === "px")
            )
              widths[index] = width;
            index += span(cell);
          }
        }
      }
      const ownWidth = this.state.layout.width;
      const proportional =
        !this.#fixed &&
        ownWidth &&
        ["px", "percent", "fill"].includes(ownWidth.unit) &&
        widths.every((width) => !width || width.unit === "auto");
      this.#measuring = !!proportional;
      this.#autoRows = visible;
      const pixels = this.#fixed && widths.every((width) => width?.unit === "px");
      const total = widths.reduce(
        (sum, width) => sum + (width?.unit === "px" ? width.value : 0),
        0,
      );
      const tracks: Length[] = widths.map((width, index) =>
        !this.#fixed
          ? width?.unit === "fill" || width?.unit === "percent"
            ? { unit: "fraction", value: width.unit === "fill" ? 1 : width.value / 100 }
            : (width ?? { unit: proportional ? "max-content" : "auto" })
          : pixels && width?.unit === "px"
            ? index === widths.length - 1 || total === 0
              ? { unit: "fraction", value: 1 }
              : this.#availableWidth === undefined
                ? { unit: "percent", value: (width.value / total) * 100 }
                : {
                    unit: "px",
                    value: (width.value * Math.max(total, this.#availableWidth)) / total,
                  }
            : (width ?? { unit: "fraction", value: 1 }),
      );
      const minimum = widths.reduce(
        (sum, width) => sum + (width?.unit === "px" ? width.value : 0),
        0,
      );
      projectTable(this, {
        columnTracks: tracks,
        minWidth: pixels
          ? {
              unit: "px",
              value: Math.max(minimum, this.#minimum?.unit === "px" ? this.#minimum.value : 0),
            }
          : this.#minimum,
      });
      projectTableBorders(this, visible);
      for (const group of groups) {
        const members = group.childNodes.filter((node) => visible.includes(node));
        projectTable(
          group,
          {},
          {
            backgroundInset: {
              top: members[0]
                ? (widgetKernel(members[0]).state.paint.backgroundInset?.top ?? 0)
                : 0,
              bottom: members.length
                ? (widgetKernel(members.at(-1)!).state.paint.backgroundInset?.bottom ?? 0)
                : 0,
              left: 0,
              right: 0,
            },
          },
        );
      }
      for (const node of [...groups, ...rows])
        projectTable(node, { mode: "grid", columnSubgrid: true, columnSpan: count, shrink: 0 });
    } finally {
      this.#updating = false;
    }
  }
}
