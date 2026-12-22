// Retained FormRow widget (#950).

import { WidgetNode } from "../../widget-kernel.ts";
import { Text } from "./text.ts";
import { Widget, autoLength } from "./widget.ts";

/** How a form row lays out its label and controls. */
export interface FormRowOptions {
  /** The label's width in pixels (64 by default), or "auto". */
  readonly labelWidth?: number | "auto";
  /** The gap between the label and the controls (8 by default). */
  readonly gap?: number;
  /** Where the label and controls sit across the row. */
  readonly align?: "center" | "start";
  /** "between" pushes the controls to the row's end. */
  readonly justify?: "between";
  /** The label's text alignment ("right" by default). */
  readonly labelAlign?: "left" | "right";
}

/**
 * A form row: a fixed-width, right-aligned label beside one or more controls.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Input
 * import "gui/layout" for FormRow
 * var row = FormRow.new("Name", Input.new())
 * ```
 *
 * @wren-control icon=align-left size=240x28 min=40x16 event=Click
 * @wren-category Layout
 * @wren-container
 */
export class FormRow extends Widget {
  /** The row's label, for styling it. */
  readonly labelWidget: Text;

  /** Makes a row of `labelText` beside the control (or controls). */
  constructor(
    labelText = "Label",
    control: WidgetNode | readonly WidgetNode[] = [],
    opts: FormRowOptions = {},
  ) {
    super("box");
    this.flexRow().gap(opts.gap ?? 8);
    if (opts.align) this.items(opts.align);
    if (opts.justify) this.justify(opts.justify);
    this.labelWidget = new Text(labelText)
      .flexNone()
      .textAlign(opts.labelAlign ?? "right")
      .w(opts.labelWidth === "auto" ? autoLength() : (opts.labelWidth ?? 64));
    this.child(this.labelWidget);
    this.addChildren(Array.isArray(control) ? control : [control]);
  }
}
