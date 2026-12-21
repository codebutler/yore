// A ListView's row: the host a program fills (`onRowNeeded`) (toolkit consolidation PR 4;
// it carries what ListRow was).

import { coarsePointer, initializeMobileShell } from "../../../platform/mobile.ts";
import { Style } from "../style.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import type { PaintRecipe, PaintState } from "../../../platform/renderer/types.ts";
import { type Widget, accentColor, foregroundColor } from "./widget.ts";
import { RepeaterRow } from "./repeater-row.ts";
import { Text } from "./text.ts";

function isTouchRow(): boolean {
  return initializeMobileShell() || coarsePointer();
}

let makeRow: () => ListViewRow;

/** A row for a ListView to hand its program. Toolkit plumbing. */
export function makeListViewRow(): ListViewRow {
  return makeRow();
}

/** The label of a ListView's default row: one line, ellipsized. */
export function rowLabel(text = ""): Text {
  return new Text(text).style("inline").ellipsis().minW(0);
}

/** The default row's label as a program's row content (ListView's
 *  `defaultRow`): the row it goes in takes the default row's look. */
class DefaultRowLabel extends Text {}

/** A default row's label for a program to put in its row (`defaultRow`). */
export function defaultRowLabel(text: string): Widget {
  return new DefaultRowLabel(text).style("inline").ellipsis().minW(0);
}

/** What a row does when a default row's label comes into it (its list
 *  takes the default rows' face back). */
const defaultContent = new WeakMap<ListViewRow, () => void>();

/** Tells the list when its row became a default row. Toolkit plumbing. */
export function whenDefaultRow(row: ListViewRow, fn: () => void): void {
  defaultContent.set(row, fn);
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
  #rule: boolean | null = null;
  /** The border paint from before `rule` first ran, which `rule(null)` puts back. */
  #unruled: Pick<PaintState, "border" | "borderBottom"> | null = null;

  #itemLook = false;

  /** Made by a ListView (`onRowNeeded`, and its default row); a program
   *  never makes one. */
  protected constructor(recipe: PaintRecipe = "list-row") {
    super(recipe);
    const touch = isTouchRow();
    this.flexRow()
      .items("center")
      .gap(8)
      .padY(touch ? 10 : 6)
      .padX(touch ? 12 : 10)
      .cursor("pointer")
      .paintState("hover", new Style().background(accentColor(0.1)))
      .paintState("selected", new Style().background(accentColor(0.2)));
    if (touch) this.minH(44);
  }

  /** The default row's look (ListView's ListViewItem row): compact, the
   *  list's foreground at 0.85, a stronger selected wash. */
  protected itemLook(): this {
    const touch = isTouchRow();
    this.#itemLook = true;
    this.flexNone()
      .gap(touch ? 8 : 6)
      .padX(touch ? 12 : 10)
      .padY(touch ? 10 : 3)
      .cursor("pointer")
      .paintForeground(foregroundColor(0.85))
      .ellipsis()
      .paintState("hover", new Style().background(accentColor(0.1)))
      .paintState(
        "selected",
        new Style().background(accentColor(0.28)).foreground(foregroundColor()),
      );
    if (touch) this.minH(44);
    return this;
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
      minHeight: undefined,
      gap: 0,
    })
      .paint({ states })
      .cursor("default");
  }

  /**
   * Draws a hairline under the row.
   *
   * @wren-type on = Bool
   */
  rule(on: boolean | null = true): this {
    this.#unruled ??= {
      border: this.state.paint.border,
      borderBottom: this.state.paint.borderBottom,
    };
    this.#rule = on;
    if (on === null) return this.paint(this.#unruled);
    return on ? this.borderBottom(accentColor(0.15)) : this.noBorder();
  }

  /** Whether `rule` drew a hairline under the row, or null where it was never set. */
  isRule(): boolean | null {
    return this.#rule;
  }

  /** Adds a child before the trailing slot. A default row's label makes
   *  this the default row. */
  override append(child: WidgetNode): this {
    if (child instanceof DefaultRowLabel && !this.#itemLook) {
      this.itemLook();
      defaultContent.get(this)?.();
    }
    if (this.#trailing && child !== this.#trailing)
      return this.insert(child, this.childNodes.indexOf(this.#trailing));
    return super.append(child);
  }
}
