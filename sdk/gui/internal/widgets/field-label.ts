// Retained FieldLabel widget (#950).

import { Widget } from "./widget.ts";

/**
 * The caption of a form field.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for FieldLabel
 * var caption = FieldLabel.new("Name")
 * ```
 *
 * @wren-control icon=pencil size=80x20 min=16x12 rows=text event=Click
 * @wren-category Text
 */
export class FieldLabel extends Widget {
  /** Makes a caption, with its text if one is given. */
  constructor(text?: string) {
    super("field-label");
    if (text !== undefined) this.text(text);
  }
}
