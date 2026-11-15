// Retained TableRow widget (#950). A part of a Table, made only by the table
// and its parts (toolkit consolidation PR 5), so it is not a Toolbox control.

import type { PaintState } from "../../../platform/renderer/types.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { tablePaint } from "./table-values.ts";
import { Widget } from "./widget.ts";
import { makeTableCell, type TableCell } from "./table-cell.ts";
import { makeTableHeaderCell, type TableHeaderCell } from "./table-header-cell.ts";

let make: () => TableRow;
let hold: (row: TableRow) => void;
let release: (row: TableRow) => void;

/** Makes a TableRow. Toolkit plumbing. */
export function makeTableRow(): TableRow {
  return make();
}

/** A row its table holds out of the tree (a windowed table's rows outside
 *  the view): `cell()` keeps its cells until the row is released. */
export function holdTableRow(row: TableRow): void {
  hold(row);
}

/** Puts a held row's kept cells in it, in the order they were made. */
export function releaseTableRow(row: TableRow): void {
  release(row);
}

/**
 * One row of a table: made by its head or body (`row()`).
 */
export class TableRow extends Widget {
  static {
    make = () => new TableRow();
    hold = (row) => void (row.#held ??= []);
    release = (row) => {
      row.#release();
    };
  }

  /** Cells made while the row is held, not yet in it. */
  #held: WidgetNode[] | null = null;

  protected override paint(changes: Partial<PaintState>): this {
    return super.paint(tablePaint(this, changes));
  }

  /** Makes an empty row. */
  private constructor() {
    super("box");
    this.semantics({ role: "row" });
    this.own(() => {
      for (const cell of this.#held ?? []) cell.dispose();
      this.#held = null;
    });
  }

  /** Adds a cell at the end (with its text, if given) and gives it back. */
  cell(text?: string): TableCell {
    return this.#add(makeTableCell(text));
  }

  /** Adds a header cell at the end (with its text, if given) and gives it back. */
  headerCell(text?: string): TableHeaderCell {
    return this.#add(makeTableHeaderCell(text));
  }

  override insert(child: WidgetNode, index: number): this {
    // Anything else put in a held row lands after the cells made before it
    // (a row is held from the moment it is made, so they come first).
    const before = this.#held?.length ?? 0;
    if (this.#held) this.#release();
    return super.insert(child, index + before);
  }

  #add<C extends WidgetNode>(cell: C): C {
    if (this.#held) this.#held.push(cell);
    else this.child(cell);
    return cell;
  }

  #release(): void {
    const cells = this.#held;
    this.#held = null;
    if (cells?.length) this.replaceChildren([...this.childNodes, ...cells]);
  }
}
