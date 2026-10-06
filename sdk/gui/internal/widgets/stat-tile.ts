// Retained StatTile widget (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Label } from "./label.ts";
import { foregroundColor } from "./widget.ts";

/**
 * A small figure with its caption above it — a status panel's "RX bytes /
 * 1.2 MB". Its `value` is the figure's text.
 *
 * @example
 * ```wren
 * import "gui/status" for StatTile
 * var peers = StatTile.new("Peers", "3")
 * peers.value = "4"
 * System.print(peers.value) //> 4
 * ```
 *
 * @wren-control icon=chart-bar-big size=120x44 min=40x30 event=Click
 * @wren-category Status
 */
export class StatTile extends Box {
  /** The figure's label, for styling it. */
  readonly valueWidget: Label;

  /** Makes a tile with its caption and figure. */
  constructor(label = "Label", value = "") {
    super();
    this.flexCol().gap(2).padY(6).padX(8).paintBackground(foregroundColor(0.04));
    this.valueWidget = new Label().tabularNums().size(16).text(value);
    this.child(
      new Label(label).foreground(foregroundColor(0.6)).size(11).uppercase().letterSpacing(0.06),
    );
    this.child(this.valueWidget);
  }

  /** Shows `text` as the figure. */
  value(text: string): this {
    this.valueWidget.text(text);
    return this;
  }

  /** The figure's text. */
  getValue(): string {
    return this.valueWidget.getText();
  }

  /** `value()` that follows a signal. */
  bindValue(value: ReadSignal<string>): this {
    return this.own(effect(() => this.value(value.get())));
  }
}
