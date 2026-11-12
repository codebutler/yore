// One row of a Repeater whose rows are built on request (`rowCount` with
// `onRowNeeded`): an empty box the program fills, made only by its Repeater.

import { Style } from "../style.ts";
import { Widget, accentColor } from "./widget.ts";

let makeRow: () => RepeaterRow;
let dressRow: (row: RepeaterRow, picking: boolean) => void;

/** A new empty row (the Repeater's). */
export function makeRepeaterRow(): RepeaterRow {
  return makeRow();
}

/** Gives a row the list's pick looks, or takes them off. */
export function dressRepeaterRow(row: RepeaterRow, picking: boolean): void {
  dressRow(row, picking);
}

/**
 * One row of a Repeater whose rows are built as they come into view
 * (`rowCount` with `onRowNeeded`): an empty box the program fills. While
 * the list's rows may be picked it wears the desktop's hover and selected
 * washes, as a ListView's rows do.
 */
export class RepeaterRow extends Widget {
  static {
    makeRow = () => new RepeaterRow();
    dressRow = (row, picking) => {
      if (picking) row.cursor("pointer");
      row.paintState("hover", picking ? new Style().background(accentColor(0.1)) : new Style());
      row.paintState("selected", picking ? new Style().background(accentColor(0.2)) : new Style());
    };
  }

  /** Made by a Repeater; a program never makes one. */
  private constructor() {
    super("box");
    this.minW(0);
  }
}
