// Frame — the one box with a border and a title (toolkit consolidation PR 5:
// it replaced GroupBox, Fieldset and Panel). It is a fieldset: the "group"
// look's title is its legend, sitting in the top border. The other looks
// keep the same element and draw their own border and title.

import type { Color } from "../../../std/color.ts";
import { WidgetNode } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { Icon } from "./icon.ts";
import { Text } from "./text.ts";
import { Widget, accentColor, foregroundColor, transparentColor, windowColor } from "./widget.ts";

/** How a frame is drawn: a titled group box ("group", the title in the top
 *  border), a tinted panel with a small caption ("panel"), a settings
 *  page's section with a glyph and title across the top ("section"), or no
 *  border at all ("plain": it only groups). */
export type FrameLook = "group" | "panel" | "section" | "plain";

/**
 * A box with a border and a title that groups related widgets. Its `look`
 * says how: a titled group box (the default), a tinted panel, a settings
 * page's section, or plain. What it holds flows inside; a child placed at
 * x, y measures from the frame's top-left. A disabled frame dims its title,
 * and nothing inside it takes clicks, keys or focus.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Frame, Checkbox
 * var options = Frame.new("Options").children([Checkbox.new("Wrap lines")])
 * System.print(options.title) //> Options
 * var network = Frame.new().section("globe", "Network")
 * System.print(network.look) //> section
 * ```
 *
 * @wren-control icon=wrench-groupbox size=160x100 min=30x30 omit=KeyDown,KeyUp,Focus,Blur event=Click
 * @wren-category Layout
 * @wren-container
 */
export class Frame extends Widget {
  #titleText: Text | null = null;
  #look: FrameLook = "group";
  #title = "";
  #icon = "";
  #band: Box | null = null;

  /** Makes a frame (a titled group box), with a title if one is given. */
  constructor(title = "") {
    super("fieldset");
    this.#title = title;
    this.minW(0)
      .flexCol()
      .look("group")
      .semantics({ role: "group", label: title || undefined });
  }

  /** The title's text widget: the group box's legend, the panel's caption
   *  (null in a section, whose band carries the title, or without a title). */
  get titleWidget(): Text | null {
    return this.#titleText;
  }

  /** The title's text, made for the look: a legend in the group box's top
   *  border, a small caption in a panel, none in a section (its band) or
   *  plain frame. A text's element is chosen when it is made, so a new look
   *  makes a new one. */
  #placeTitle(): void {
    this.#titleText?.dispose();
    this.#titleText = null;
    this.#band?.dispose();
    this.#band = null;
    if (this.#look === "section") {
      this.#band = new Box()
        .flexRow()
        .gap(6)
        .padX(8)
        .padY(4)
        .size(15.2)
        .weight(700)
        .background(accentColor(0.16))
        .borderBottom(foregroundColor(0.12));
      if (this.#icon) this.#band.child(new Icon(this.#icon).w(16).h(16));
      this.#band.child(new Text(this.#title).style("inline"));
      this.insert(this.#band, 0);
      return;
    }
    if (this.#title === "") return;
    if (this.#look === "group")
      this.#titleText = new Text(this.#title)
        .style("legend")
        .size(14)
        .foreground(foregroundColor(0.7))
        .padY(0)
        .padX(4);
    else if (this.#look === "panel")
      this.#titleText = new Text(this.#title)
        .size(12)
        .uppercase()
        .letterSpacing(0.06)
        .foreground(foregroundColor(0.6));
    if (this.#titleText) this.insert(this.#titleText, 0);
  }

  /**
   * Sets how the frame is drawn: "group", "panel", "section" or "plain".
   *
   * @wren-design
   * @wren-default group
   */
  look(value: FrameLook): this {
    this.#look = value;
    switch (value) {
      case "group":
        this.m(0)
          .padT(6)
          .padX(12)
          .padB(10)
          .gap(6)
          .rounded(0)
          .border(foregroundColor(0.35))
          .paintBackground(transparentColor());
        break;
      case "panel":
        this.m(0)
          .padX(10)
          .padY(8)
          .gap(6)
          .rounded(0)
          .border(accentColor(0.3))
          .paintBackground(accentColor(0.04));
        break;
      case "section":
        this.m(0)
          .padX(0)
          .padY(0)
          .gap(0)
          .border(foregroundColor(0.15))
          .rounded(3)
          .clip()
          .paintBackground(windowColor());
        break;
      case "plain":
        this.m(0).padX(0).padY(0).noBorder().paintBackground(transparentColor());
        break;
    }
    this.#placeTitle();
    return this;
  }

  /** How the frame is drawn. */
  getLook(): FrameLook {
    return this.#look;
  }

  /**
   * Sets the title (in a section, the band's text).
   *
   * @wren-design
   * @wren-default NAME
   */
  title(value: string): this {
    this.#title = value;
    this.semantics({ role: "group", label: value || undefined });
    this.#placeTitle();
    return this;
  }

  /** The title. */
  getTitle(): string {
    return this.#title;
  }

  /** Sets a section's glyph, before its title ("" for none). */
  icon(name: string): this {
    this.#icon = name;
    if (this.#look === "section") this.#placeTitle();
    return this;
  }

  /** A section's glyph. */
  getIcon(): string {
    return this.#icon;
  }

  /** Makes the frame a settings or details page's section: a thin rounded
   *  border on the window's colour and a band across the top with a glyph
   *  and the title. Its body is what you add after; it pads itself. */
  section(icon: string, title: string): this {
    this.#icon = icon;
    this.#title = title;
    this.semantics({ role: "group", label: title || undefined });
    return this.look("section");
  }

  /** Drops the border, tint and padding: the frame only groups. */
  borderless(): this {
    return this.look("plain");
  }

  /** Puts a band across the top of the frame with those widgets (a header
   *  of the program's own). */
  headerBand(children: WidgetNode | readonly WidgetNode[], color: Color = accentColor(0.16)): this {
    const band = new Box()
      .flexRow()
      .gap(6)
      .padX(8)
      .padY(4)
      .size(15.2)
      .weight(700)
      .background(color)
      .borderBottom(foregroundColor(0.12));
    band.addChildren(Array.isArray(children) ? children : [children]);
    this.insert(band, 0);
    return this;
  }

  /** Lets the user use what the frame holds (or, given false, dims its
   *  title and stops everything inside it). */
  override enabled(value = true): this {
    this.#titleText?.opacity(value ? 1 : 0.5);
    return super.enabled(value);
  }
}
