// Retained Label widget (#950).

import type { WidgetNode } from "../../widget-kernel.ts";
import { Widget } from "./widget.ts";
import type { Run, StyledContent } from "../../styled-text.ts";
import { captionContent } from "../mnemonic.ts";

/** Text in a block: a string, or runs composed like widgets —
 *  `new Label("Saved ", run("report.txt").bold(), " — ", run("3 warnings").color(Color.warning))`.
 *
 * @example
 * ```ts
 * import { Label, computed, run, signal } from "../../sdk/gui/toolkit.ts";
 * import { Color } from "../../sdk/std/color.ts";
 * const left = signal(3);
 * const status = new Label(
 *   "Saved ",
 *   run("report.txt").bold(),
 *   " — ",
 *   run("3 warnings").color(Color.warning),
 * );
 * const count = new Label().bindText(
 *   computed(() => [run(String(left.get())).bold(), " items left"]),
 * );
 * window.children([status, count]);
 * ```
 *
 * @wren-control icon=wrench-label size=100x20 min=10x10 rows=text::multiline,textAlign:Alignment,verticalAlignment omit=KeyDown,KeyUp,Focus,Blur event=Click
 * @wren-category Common
 */
export class Label extends Widget {
  #caption: StyledContent = "";
  #labels = false;

  /** Makes a label from its text: strings and runs, in order. */
  constructor(...parts: readonly (string | Run)[]) {
    super("label");
    if (parts.length) this.text(parts.length === 1 ? parts[0] : parts);
  }

  /**
   * Sets the label's text: a string, or runs. A label that labels a control
   * (`labelFor`) reads an `&` before a letter or digit as its access key:
   * `&Name:` underlines the N, and Alt+N moves the focus to the control.
   * `&&` is an ampersand; any other label shows its `&` as written.
   *
   * @wren-default NAME
   */
  override text(value: StyledContent): this {
    this.#caption = value;
    return this.#show();
  }

  /** The text as it was set, a labelling `&` included. */
  override getText(): string {
    return typeof this.#caption === "string" ? this.#caption : super.getText();
  }

  /**
   * Makes the label name a control: its access key (`&Name:`) moves the focus
   * to that control.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Input, Label
   * var name = Input.new()
   * var caption = Label.new("&Name:").labelFor(name)
   * System.print(caption.text) //> &Name:
   * ```
   *
   * @example
   * ```ts
   * import { Input, Label, Row } from "../../sdk/gui/toolkit.ts";
   * const name = new Input();
   * const caption = new Label("&Name:").labelFor(name); // Alt+N focuses the field
   * window.child(new Row().gap(6).children([caption, name]));
   * ```
   */
  labelFor(control: WidgetNode): this {
    this.#labels = true;
    this.semantics({ accessTarget: control.id });
    return this.#show();
  }

  #show(): this {
    if (!this.#labels) {
      super.text(this.#caption);
      return this.semantics({ accessKey: undefined });
    }
    const { content, key } = captionContent(this.#caption);
    super.text(content);
    return this.semantics({ accessKey: key ?? undefined });
  }
}
