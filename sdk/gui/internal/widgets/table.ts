// Retained Table widget (#950). Its parts — head, body, rows and cells — are
// made by the table itself (toolkit consolidation PR 5), so the Toolbox has
// one Table and no loose parts.

import { requiredValue } from "../invariant.ts";
import { requiredItem } from "../../../std/array.ts";
import { projectTableBorders } from "./table-borders.ts";
import type { LayoutState, Length } from "../../../platform/renderer/types.ts";
import { WidgetNode } from "../../widget-kernel.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { cellWidths, projectTable, tableLayouts } from "./table-values.ts";
import { WINDOW_ROWS, offsetWindow, windowDebug, type RowWindow } from "../row-window.ts";
import { makeTableBody, setTableRowSink, type TableBody } from "./table-body.ts";
import { makeTableHead, type TableHead } from "./table-head.ts";
import { holdTableRow, makeTableRow, releaseTableRow, type TableRow } from "./table-row.ts";
import { Widget } from "./widget.ts";

const layoutBatches = new WeakMap<Table, (update: () => void) => void>();
/** A windowed body's spacer rows: not rows of the table's grid. */
const spacerRows = new WeakSet<WidgetNode>();
// A row of one line of 14px text, until a realized row reports its height.
const ROW_ESTIMATE = 24;

/** Toolkit compositions rebuild a whole data set before deriving its grid.
 *  Rows a batch adds with `body().row()` join the table when it ends; past
 *  400 rows a table that scrolls itself then realizes only the rows near
 *  its view (#1994), and holds the rest, cells and all, out of the tree. */
export function withTableUpdates(table: Table, update: () => void): void {
  requiredValue(layoutBatches.get(table), "Table update batch is unavailable")(update);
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
  /** Rows each body made during a batch, not yet in it. */
  #held = new Map<TableBody, TableRow[]>();
  // Windowing: one body's rows (`#rows`, in order) of which only the ones
  // near the view are in it, between two spacer rows.
  #windowBody: TableBody | null = null;
  #rows: TableRow[] = [];
  #shown: RowWindow = { start: 0, end: 0 };
  #heights = new WeakMap<TableRow, number>();
  #watched = new WeakSet<WidgetNode>();
  #offsets: number[] = [0];
  #estimate = ROW_ESTIMATE;
  #headHeight = 0;
  #scrollTop = 0;
  #viewportHeight = 0;
  #spacers: readonly [TableRow, TableRow] | null = null;
  /** Set while the table itself changes the window body's children. */
  #windowing = false;
  #remeasure: ReturnType<typeof setTimeout> | undefined;

  static {
    setTableRowSink((body, row) => body.parent instanceof Table && body.parent.#hold(body, row));
  }

  /** Makes an empty table. */
  constructor() {
    super("box");
    layoutBatches.set(this, (update) => {
      this.#batchDepth++;
      try {
        update();
      } finally {
        if (--this.#batchDepth === 0) {
          this.#settle();
          this.#tracks();
        }
      }
    });
    this.semantics({ role: "table" });
    this.onResize((event) => {
      if (event.id === this.id && this.#availableWidth !== event.width) {
        this.#availableWidth = event.width;
        if (this.#fixed) this.#tracks();
      }
      if (event.id === this.id && event.height !== this.#viewportHeight) {
        this.#viewportHeight = Math.max(0, event.height);
        if (this.#windowBody) this.#window();
      }
      this.#distribute();
    });
    this.onScrollEvent((event) => {
      if (event.id !== this.id || !this.#windowBody || event.top === this.#scrollTop) return;
      this.#scrollTop = Math.max(0, event.top);
      this.#window();
    });
    this.own(() => {
      clearTimeout(this.#remeasure);
      for (const rows of this.#held.values()) for (const row of rows) row.dispose();
      this.#held.clear();
      // Rows outside the window are the table's too.
      for (const row of this.#rows) if (!row.parent) row.dispose();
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
    if (#windowing in this && area === "children" && node === this.#windowBody && !this.#windowing)
      this.#reconcile();
    if (#updating in this && !this.#updating && this.#batchDepth === 0) this.#tracks();
    super.descendantChanged(node, area);
  }

  /** The caller edited a windowed body itself (removed, added, moved or
   *  cleared rows): the rows it holds now replace the window's in the
   *  table's rows, so a scroll never brings back a row taken out. */
  #reconcile(): void {
    const body = requiredValue(this.#windowBody, "table.ts: expected this.#windowBody");
    if (this.lifecycle === "disposed" || body.lifecycle === "disposed") return;
    const children = body.childNodes.filter((node) => !spacerRows.has(node)) as TableRow[];
    const spacers = this.#spacers;
    if (!spacers || spacers.some((spacer) => spacer.parent !== body)) {
      // Cleared or rebuilt: what it holds is all there is.
      this.#rows = children;
    } else {
      const present = new Set(children);
      const { start, end } = this.#shown;
      this.#rows = [
        ...this.#rows.slice(0, start).filter((row) => !present.has(row)),
        ...children,
        ...this.#rows.slice(end).filter((row) => !present.has(row)),
      ];
    }
    this.#rebuildOffsets();
    if (this.#rows.length <= WINDOW_ROWS) {
      // Small again: every row in the body, no spacers.
      const rows = this.#rows;
      this.#windowBody = null;
      this.#rows = [];
      for (const row of rows) releaseTableRow(row);
      this.#windowing = true;
      try {
        body.replaceChildren(rows);
      } finally {
        this.#windowing = false;
      }
      return;
    }
    this.#shown = { start: -1, end: -1 };
    this.#window();
  }

  /** A body's new row: held out of the tree during a batch, or while the
   *  body is windowed (it joins the window if it shows). */
  #hold(body: TableBody, row: TableRow): boolean {
    if (this.#batchDepth === 0 && body !== this.#windowBody) return false;
    holdTableRow(row);
    const held = this.#held.get(body);
    if (held) held.push(row);
    else this.#held.set(body, [row]);
    if (this.#batchDepth === 0) this.#settle();
    return true;
  }

  /** Held rows join their bodies: all of them, or — past WINDOW_ROWS rows
   *  in a table that scrolls itself — the ones near the view. */
  #settle(): void {
    if (!this.#held.size) return;
    const held = [...this.#held];
    this.#held.clear();
    for (const [body, rows] of held) {
      if (body.lifecycle === "disposed" || body.parent !== this) {
        for (const row of rows) row.dispose();
        continue;
      }
      const existing =
        body === this.#windowBody
          ? this.#rows
          : (body.childNodes.filter((node) => !spacerRows.has(node)) as TableRow[]);
      const overflow = this.state.layout.overflowY;
      const scrolls = overflow === "auto" || overflow === "scroll";
      if (
        (body === this.#windowBody || (!this.#windowBody && scrolls)) &&
        existing.length + rows.length > WINDOW_ROWS
      ) {
        this.#windowBody = body;
        this.#rows = [...existing, ...rows];
        this.#rebuildOffsets();
        this.#shown = { start: -1, end: -1 };
        this.#window();
      } else {
        for (const row of rows) releaseTableRow(row);
        body.replaceChildren([...body.childNodes, ...rows]);
      }
    }
  }

  #rebuildOffsets(): void {
    const live = this.#rows.filter((row) => row.lifecycle !== "disposed");
    if (live.length !== this.#rows.length) this.#rows = live;
    const offsets = [0];
    for (let i = 0; i < live.length; i++)
      offsets.push(
        requiredItem(offsets, i) + (this.#heights.get(requiredItem(live, i)) ?? this.#estimate),
      );
    this.#offsets = offsets;
  }

  /** Puts the window body's rows near the view in it, between spacers. */
  #window(): void {
    const body = this.#windowBody;
    if (!body || body.lifecycle === "disposed") return;
    if (this.#rows.some((row) => row.lifecycle === "disposed")) this.#rebuildOffsets();
    const total = requiredValue(this.#offsets.at(-1), "table.ts: expected this.#offsets.at(-1)");
    this.#scrollTop = Math.min(
      this.#scrollTop,
      Math.max(0, this.#headHeight + total - this.#viewportHeight),
    );
    const range = offsetWindow(
      this.#offsets,
      Math.max(0, this.#scrollTop - this.#headHeight),
      this.#viewportHeight,
      this.#estimate,
    );
    if (range.start === this.#shown.start && range.end === this.#shown.end) return;
    windowDebug("Table", "rows", range.start, range.end, "of", this.#rows.length);
    this.#shown = range;
    const rows = this.#rows.slice(range.start, range.end);
    for (const row of rows) {
      releaseTableRow(row);
      this.#watch(row, (height) => {
        if (this.#heights.get(row) === height) return;
        this.#heights.set(row, height);
        // Rows not measured yet are guessed at the first measured height.
        if (this.#estimate === ROW_ESTIMATE) this.#estimate = height;
        this.#remeasured();
      });
    }
    const head = this.#head?.parent === this ? this.#head : null;
    if (head)
      this.#watch(head, (height) => {
        if (height === this.#headHeight) return;
        this.#headHeight = height;
        this.#remeasured();
      });
    const spacers = (this.#spacers ??= [makeTableRow(), makeTableRow()]);
    for (const spacer of spacers) spacerRows.add(spacer);
    requiredItem(spacers, 0).h(requiredItem(this.#offsets, range.start));
    requiredItem(spacers, 1).h(total - requiredItem(this.#offsets, range.end));
    this.#windowing = true;
    try {
      body.replaceChildren([requiredItem(spacers, 0), ...rows, requiredItem(spacers, 1)]);
    } finally {
      this.#windowing = false;
    }
  }

  /** Reports `node`'s laid-out height (once per node). */
  #watch(node: WidgetNode, report: (height: number) => void): void {
    if (this.#watched.has(node)) return;
    this.#watched.add(node);
    (node as Widget).onResize(({ id, height }) => {
      if (id === node.id && height > 0 && this.#windowBody) report(height);
    });
  }

  /** Heights changed: offsets and the window follow on the next turn. */
  #remeasured(): void {
    if (this.#remeasure !== undefined) return;
    this.#remeasure = setTimeout(() => {
      this.#remeasure = undefined;
      if (!this.#windowBody || this.lifecycle === "disposed") return;
      this.#rebuildOffsets();
      this.#shown = { start: -1, end: -1 };
      this.#window();
    }, 0);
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
          !spacerRows.has(row) &&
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
                ? (widgetKernel(requiredValue(members.at(-1), "table.ts: expected members.at(-1)"))
                    .state.paint.backgroundInset?.bottom ?? 0)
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
