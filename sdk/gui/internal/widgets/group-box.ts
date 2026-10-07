// GroupBox — a titled frame around related widgets. The frame (a fieldset
// and its legend) is a face drawn behind the box's content; the widgets the
// box holds go in that content, which sits inside the frame. The content is
// not positioned, so a child placed absolutely (a designer's form) measures
// from the group box's own top-left, not from inside the frame.

import { Box } from "./box.ts";
import { Fieldset } from "./fieldset.ts";
import { Text } from "./text.ts";
import { Framed } from "./framed.ts";
import { foregroundColor } from "./widget.ts";

/**
 * A titled frame around related widgets. What it holds flows inside the
 * frame, below the title; a child placed at x, y measures from the group
 * box's top-left corner. A disabled group box greys its frame, and nothing
 * inside it takes clicks, keys or focus.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for GroupBox, Checkbox
 * var options = GroupBox.new("Options").children([Checkbox.new("Wrap lines")])
 * System.print(options.title) //> Options
 * ```
 *
 * @wren-control icon=wrench-groupbox size=160x100 min=30x30 omit=KeyDown,KeyUp,Focus,Blur event=Click
 * @wren-category Layout
 * @wren-container
 */
export class GroupBox extends Framed {
  #legend: Text;
  #face: Fieldset;
  #title = "";

  /** Makes a group box with a title. */
  constructor(title = "") {
    const legend = new Text().style("legend").padX(4);
    const face = new Fieldset()
      .absolute()
      .inset(0)
      .m(0)
      .padX(8)
      .padY(4)
      .boxBorder()
      .border(foregroundColor(0.35))
      .noPointer()
      .ariaHidden()
      .child(legend);
    super(face, new Box().flexCol().gap(6).padT(22).padX(10).padB(10));
    this.#legend = legend;
    this.#face = face;
    this.title(title);
  }

  /**
   * Sets the title shown in the frame.
   *
   * @wren-design
   * @wren-default NAME
   */
  title(value: string): this {
    this.#title = value;
    this.#legend.text(value).hidden(value === "");
    return this.semantics({ role: "group", label: value || undefined });
  }

  /** The title shown in the frame. */
  getTitle(): string {
    return this.#title;
  }

  /** Lets the user use what the box holds (or, given false, greys its frame
   *  and stops everything inside it). */
  override enabled(value = true): this {
    this.#face.opacity(value ? 1 : 0.5);
    return super.enabled(value);
  }
}
