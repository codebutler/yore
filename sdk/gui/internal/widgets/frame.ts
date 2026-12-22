// Frame — the one box with a border and a title (toolkit consolidation PR 5:
// it replaced GroupBox, Fieldset and Panel). The group box's border and
// title are painted behind its children; placed children measure from the
// frame’s top-left. The other looks style the frame itself.

import type { Color } from "../../../std/color.ts";
import { WidgetNode } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { FrameFace } from "./frame-face.ts";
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
 * page's section, or plain. What it holds flows inside, below the title; a
 * child placed at x, y measures from the frame's top-left. A disabled frame
 * dims its border and title, and nothing inside it takes clicks, keys or
 * focus.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Checkbox
 * import "gui/layout" for Frame
 * var options = Frame.new("Options").children([Checkbox.new("Wrap lines")])
 * System.print(options.title) //> Options
 * var network = Frame.new().section("globe", "Network")
 * System.print(network.look) //> section
 * ```
 *
 * @example
 * ```ts
 * import { Checkbox, Frame } from "../../sdk/gui/toolkit.ts";
 * const options = new Frame("Options").gap(4).child(new Checkbox("Wrap lines"));
 * const storage = new Frame().look("panel").title("Storage");
 * ```
 *
 * @wren-control icon=wrench-groupbox size=160x100 min=30x30 omit=KeyDown,KeyUp,Focus,Blur event=Click order=50
 * @wren-category Layout
 * @wren-container
 */
export class Frame extends Widget {
  /** The group box's border and legend, behind the children. */
  readonly #face: FrameFace;
  readonly #legend: Text;
  // Base construction can call an overridden setter before children initialize.
  #constructionLegend(): Text | undefined {
    return this.#legend;
  }
  #caption: Text | null = null;
  #band: Box | null = null;
  #look: FrameLook = "group";
  #title = "";
  #icon = "";

  /** Makes a frame (a titled group box), with a title if one is given. */
  constructor(title = "") {
    super("box");
    this.#legend = new Text()
      .style("body")
      .absolute()
      .top(0)
      .size(14)
      .foreground(foregroundColor(0.7))
      .padY(0)
      .padX(4);
    this.#face = new FrameFace(this.#legend.id)
      .absolute()
      .inset(0)
      .m(0)
      .padY(0)
      .boxBorder()
      .frameColor(foregroundColor(0.35))
      .noPointer()
      .ariaHidden()
      .child(this.#legend);
    this.relative().minW(0).flexCol();
    super.insert(this.#face, 0);
    this.#title = title;
    this.look("group").semantics({ role: "group", label: title || undefined });
  }

  /** The face, caption and band: what the frame draws, kept before the
   *  children whatever a caller does with them. */
  #chrome(): WidgetNode[] {
    return [this.#face, this.#caption, this.#band].filter(
      (n): n is NonNullable<typeof n> => n !== null,
    );
  }

  /** The caption (a panel's) or band (a section's), made for the look. */
  #placeTitle(): void {
    this.#legend.text(this.#title).hidden(this.#title === "");
    this.#caption?.dispose();
    this.#caption = null;
    this.#band?.dispose();
    this.#band = null;
    if (this.#look === "panel" && this.#title !== "") {
      this.#caption = new Text(this.#title)
        .size(12)
        .uppercase()
        .letterSpacing(0.06)
        .foreground(foregroundColor(0.6));
      super.insert(this.#caption, 1);
    } else if (this.#look === "section") {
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
      super.insert(this.#band, 1);
    }
  }

  /**
   * Sets how the frame is drawn: "group", "panel", "section" or "plain".
   *
   * @wren-design
   * @wren-default group
   */
  look(value: FrameLook): this {
    this.#look = value;
    this.#face.hidden(value !== "group");
    switch (value) {
      case "group":
        // The native group box: its legend 14px tall on the top border, the
        // first child 6px below it, 12px in from the 1px border.
        this.m(0)
          .padT(20)
          .padX(13)
          .padB(11)
          .gap(6)
          .rounded(0)
          .noBorder()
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
   * Sets the title (a group box's legend, a panel's caption, a section's
   * band).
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

  /** The title's text widget in a group box or panel (null in a section, or
   *  with no title), for styling it. */
  get titleWidget(): Text | null {
    if (this.#title === "") return null;
    return this.#look === "group" ? this.#legend : this.#caption;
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

  /** Sets the colour of a group box's border. */
  frameColor(color: Color): this {
    this.#frameColor = color;
    this.#face.frameColor(color);
    return this;
  }

  /** The colour of a group box's border. */
  getFrameColor(): Color {
    return this.#frameColor;
  }

  #frameColor: Color = foregroundColor(0.35);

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
    return this.insert(band, 0);
  }

  /** Lets the user use what the frame holds (or, given false, dims its
   *  border and title and stops everything inside it). */
  override enabled(value = true): this {
    this.#face.opacity(value ? 1 : 0.5);
    this.#caption?.opacity(value ? 1 : 0.5);
    return super.enabled(value);
  }

  /** Sets the left and right padding; a group box's legend keeps to it, as
   *  a fieldset's does (inside the 1px border). */
  override padX(value: number): this {
    this.#constructionLegend()?.left(value);
    return super.padX(value);
  }

  /** Puts a widget inside at an index among what the frame holds (0: first). */
  override insert(child: WidgetNode, index: number): this {
    return super.insert(child, Math.min(index + this.#chrome().length, this.childNodes.length));
  }

  /** Makes a list of widgets what the frame holds; its border and title stay. */
  override replaceChildren(children: readonly WidgetNode[]): this {
    const chrome = this.#chrome();
    return super.replaceChildren([...chrome, ...children.filter((c) => !chrome.includes(c))]);
  }

  /** Takes out every widget the frame holds; its border and title stay. */
  override clearChildren(): this {
    const chrome = this.#chrome();
    for (const child of this.childNodes.slice()) if (!chrome.includes(child)) this.remove(child);
    return this;
  }
}
