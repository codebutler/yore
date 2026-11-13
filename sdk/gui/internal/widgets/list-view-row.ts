// A ListView's row: the host a program fills (`onRowNeeded`) (toolkit consolidation PR 4;
// it carries what ListRow was).

import { Style } from "../style.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { accentColor } from "./widget.ts";
import { RepeaterRow } from "./repeater-row.ts";

let makeRow: () => ListViewRow;

/** A row for a ListView to hand its program. Toolkit plumbing. */
export function makeListViewRow(): ListViewRow {
  return makeRow();
}

/** A ListView's row around a program's content: `leading`/`trailing`
 *  widgets, a `rule` under it, the hover and selected wash. It is a
 *  Repeater's row of ListView's own kind. */
export class ListViewRow extends RepeaterRow {
  static {
    makeRow = () => new ListViewRow();
  }
  #trailing: WidgetNode | null = null;
  #leading: WidgetNode | null = null;

  /** Made by a ListView (`onRowNeeded`); a program never makes one. */
  private constructor() {
    super("list-row");
    this.flexRow()
      .items("center")
      .gap(8)
      .padY(6)
      .padX(10)
      .cursor("pointer")
      .paintState("hover", new Style().background(accentColor(0.1)))
      .paintState("selected", new Style().background(accentColor(0.2)));
  }

  /** A widget at the row's start (a glyph, a checkbox). */
  leading(widget: WidgetNode | null): this {
    if (this.#leading) this.#leading.dispose();
    this.#leading = widget;
    if (widget) this.insert(widget, 0);
    return this;
  }

  /** A widget kept at the row's end, after anything added later. */
  trailing(widget: WidgetNode | null): this {
    if (this.#trailing) this.#trailing.dispose();
    this.#trailing = widget;
    if (widget) super.append(widget);
    return this;
  }

  /** Makes the row its content alone: no padding, gap, hover or selected
   *  wash and the default cursor — for content that is a row by itself (a
   *  transcript's line). */
  plain(): this {
    const states = { ...this.ownPaintStates() };
    delete states.hover;
    delete states.selected;
    return this.layout({
      paddingLeft: 0,
      paddingRight: 0,
      paddingTop: 0,
      paddingBottom: 0,
      gap: 0,
    })
      .paint({ states })
      .cursor("default");
  }

  /** Draws a hairline under the row. */
  rule(on = true): this {
    return on ? this.borderBottom(accentColor(0.15)) : this.noBorder();
  }

  /** Adds a child before the trailing slot. */
  override append(child: WidgetNode): this {
    if (this.#trailing && child !== this.#trailing)
      return this.insert(child, this.childNodes.indexOf(this.#trailing));
    return super.append(child);
  }
}
