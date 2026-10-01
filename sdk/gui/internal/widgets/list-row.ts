// ListRow widget infrastructure (#950).

import { Style } from "../style.ts";
import { WidgetNode } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { accentColor } from "./widget.ts";

/** What a list row holds before and after its content, and whether it draws a rule under itself. */
export interface ListRowOptions {
  /** A widget at the row's start (a glyph, a checkbox). */
  readonly leading?: WidgetNode;
  /** A widget kept at the row's end, after anything added later. */
  readonly trailing?: WidgetNode;
  /** Draw a hairline under the row. */
  readonly borderBottom?: boolean;
}

/**
 * A selectable list row: leading and trailing slots around its content, the
 * hover wash, and the selected wash while `selected` (or `bindSelected`) says
 * so. A click is its `onClick`.
 *
 * @example
 * ```wren
 * import "gui/lists" for ListRow
 * import "gui/toolkit" for Label
 * import "gui/pictures" for Icon
 * var row = ListRow.new({"leading": Icon.new("folder")}).child(Label.new("Documents"))
 * row.selected = true
 * ```
 *
 * @wren-control icon=bulletlist size=200x28 min=40x16 event=Click
 * @wren-category Lists
 * @wren-container
 */
export class ListRow extends Box {
  #trailing?: WidgetNode;

  /** Makes a row with its slots. */
  constructor(opts: ListRowOptions = {}) {
    super("list-row");
    this.flexRow()
      .items("center")
      .gap(8)
      .padY(6)
      .padX(10)
      .cursor("pointer")
      .hover(new Style().background(accentColor(0.1)));
    if (opts.borderBottom) this.borderBottom(accentColor(0.15));
    if (opts.leading) super.append(opts.leading);
    this.selectedStyle(new Style().background(accentColor(0.2)));
    if (opts.trailing) {
      this.#trailing = opts.trailing;
      super.append(opts.trailing);
    }
  }

  /** Adds a child before the trailing slot. */
  override append(child: WidgetNode): this {
    if (this.#trailing && child !== this.#trailing) {
      return this.insert(child, this.childNodes.indexOf(this.#trailing));
    }
    return super.append(child);
  }
}
