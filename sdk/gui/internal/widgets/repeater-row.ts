// One row of a Repeater whose rows are built on request (`rowCount` with
// `onRowNeeded`): an empty box the program fills, made only by its Repeater.

import { Style } from "../style.ts";
import type { PaintRecipe } from "../../../platform/renderer/types.ts";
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
 * washes, as a ListView's rows do (a ListView's rows are RepeaterRows of
 * their own kind, `ListViewRow`).
 */
export class RepeaterRow extends Widget {
  static {
    makeRow = () => new RepeaterRow().minW(0);
    dressRow = (row, picking) => {
      if (picking) row.cursor("pointer");
      row.paintState("hover", picking ? new Style().background(accentColor(0.1)) : new Style());
      row.paintState("selected", picking ? new Style().background(accentColor(0.2)) : new Style());
    };
  }

  /** Made by a Repeater (or one of its own kinds of row); a program never
   *  makes one. */
  protected constructor(recipe: PaintRecipe = "plain") {
    super("box", recipe);
  }
}
