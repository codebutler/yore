// Retained Text widget: every piece of text the toolkit draws, in one of a
// closed set of styles (toolkit consolidation PR 1; it replaced Label, Span,
// Paragraph, Heading, Bold, FieldLabel, Legend, SectionHeader, InlineCode and
// CodeBlock).

import type { Length, TextStyle, TypographyState } from "../../../platform/renderer/types.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import type { Color } from "../../../std/color.ts";
import { HEADING_WEIGHT, headingSize } from "../type-scale.ts";
import { captionContent } from "../mnemonic.ts";
import { markdown, type Run, type StyledContent } from "../../styled-text.ts";
import { Widget, foregroundColor } from "./widget.ts";

export type { TextStyle };

/** How a Text reads a string it is given: as written, or as Markdown. */
export type TextFormat = "plain" | "markdown";

const HEADING = /^heading([1-6])$/;

/** The heading level a style names, or null. */
export function headingLevelOf(style: TextStyle): 1 | 2 | 3 | 4 | 5 | 6 | null {
  const m = HEADING.exec(style);
  return m ? (Number(m[1]) as 1 | 2 | 3 | 4 | 5 | 6) : null;
}

/** The typography a style sets (the caller's own settings win over it). */
function typographyOf(style: TextStyle): TypographyState {
  const level = headingLevelOf(style);
  if (level) return { size: headingSize(level), weight: HEADING_WEIGHT };
  switch (style) {
    case "bold":
      return { weight: "bold" };
    case "code":
    case "codeBlock":
      return { family: "mono", letterSpacing: 0 };
    case "section":
      return { size: 12, uppercase: true, letterSpacing: 0.06 };
    default:
      return {};
  }
}

/**
 * Text, in one of the toolkit's styles: a string, or runs composed like
 * widgets — `new Text("Saved ", run("report.txt").bold(), " — ", run("3 warnings").color(Color.warning))`.
 *
 * `style` picks what the text is: `body` (a block of text, the default),
 * `inline` (a run inside a line of other widgets), `bold`, `code` (inline,
 * monospace), `codeBlock` (a preformatted block), `caption` (a form field's
 * caption), `section` (the small uppercase
 * caption over a group or list) and `heading1` to `heading6` (the type scale's
 * sizes, bold, with the heading role). A style's typography sticks only while
 * the caller has not set that property themselves: `size(20)` on a heading
 * keeps 20 through a later style change.
 *
 * @example
 * ```ts
 * import { Text, computed, run, signal } from "../../sdk/gui/toolkit.ts";
 * import { Color } from "../../sdk/std/color.ts";
 * const left = signal(3);
 * const status = new Text(
 *   "Saved ",
 *   run("report.txt").bold(),
 *   " — ",
 *   run("3 warnings").color(Color.warning),
 * );
 * const count = new Text().bindText(
 *   computed(() => [run(String(left.get())).bold(), " items left"]),
 * );
 * const title = new Text("Inventory").style("heading1"); // 28px, bold
 * window.children([title, status, count]);
 * ```
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Text
 * var title = Text.new("Inventory").style("heading1")
 * System.print(title.style) //> heading1
 * title.style = "section"
 * System.print(title.style) //> section
 * ```
 *
 * @wren-control icon=wrench-label size=100x20 min=10x10 rows=text::multiline,style:Style,textAlign:Alignment,verticalAlignment,rounded:Corner_Radius,padding,letterSpacing:Letter_Spacing,nowrap:No_Wrap,ellipsis:Ellipsis,selectable:Selectable,selected:Selected omit=KeyDown,KeyUp,Focus,Blur event=Click order=20
 * @wren-category Common
 * @wren-placed overflow=hidden preWrap lineHeight=1.2
 */
export class Text extends Widget {
  #caption: StyledContent = "";
  #borderColor: Color | null = null;
  #labels = false;
  #format: TextFormat = "plain";
  #useMnemonic = true;
  #style: TextStyle = "body";
  /** The typography the current style wrote (what a style change may take back). */
  #styled: TypographyState = {};
  #styledForeground: unknown = undefined;

  /** Makes text from its parts: strings and runs, in order. */
  constructor(...parts: readonly (string | Run)[]) {
    super("text");
    this.content({ textStyle: "body" });
    if (parts.length === 1) {
      const part = parts[0];
      if (part !== undefined) this.text(part);
    } else if (parts.length > 1) this.text(parts);
  }

  /**
   * Sets the height of a line of text: a multiple of the text size (0 is
   * "normal"), a length, or a CSS value.
   *
   * @wren-design min=0 step=0.05
   * @wren-default 1.2
   */
  override lineHeight(value: number | Length | string): this {
    return super.lineHeight(value);
  }

  /** The colour of a one-pixel frame around the text (null: no frame).
   * Stored as a designer property so a form can show its frame without
   * running its Load handler.
   *
   * @wren-design
   */
  borderColor(value: Color | null): this {
    this.#borderColor = value;
    return value ? this.border(value) : this.noBorder();
  }

  /** The frame colour chosen with `borderColor`, or null. */
  getBorderColor(): Color | null {
    return this.#borderColor;
  }

  /**
   * Sets the text: a string, or runs. Text that labels a control (`labelFor`)
   * reads an `&` before a letter or digit as its access key: `&Name:`
   * underlines the N, and Alt+N moves the focus to the control (unless
   * `useMnemonic` is off). `&&` is an ampersand; any other text shows its `&`
   * as written.
   *
   * @wren-default NAME
   */
  override text(value: StyledContent): this {
    this.#caption = value;
    return this.#show();
  }

  /** The text as it was set, a labelling `&` and Markdown's marks included. */
  override getText(): string {
    return typeof this.#caption === "string" ? this.#caption : super.getText();
  }

  /**
   * Sets how a string text is read: "plain" shows it as written, "markdown"
   * formats it (`**bold**`, `*italic*`, `` `code` ``, links) and gives it no
   * access key. Text given as runs shows as it is either way, and the text
   * reads back as it was set.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Text
   * var saved = Text.new("Saved **report.txt**").format("markdown")
   * System.print(saved.text) //> Saved **report.txt**
   * ```
   *
   * @wren-design
   * @wren-default plain
   */
  format(value: TextFormat): this {
    this.#format = value;
    return this.#show();
  }

  /** How a string text is read: "plain" or "markdown". */
  getFormat(): TextFormat {
    return this.#format;
  }

  /**
   * Whether an `&` in the text marks its access key when the text labels a
   * control (`labelFor`): `&Name:` underlines the N, and Alt+N moves the focus
   * to the control. Off shows every `&` as written.
   *
   * @wren-design
   * @wren-default true
   */
  useMnemonic(on: boolean): this {
    this.#useMnemonic = on;
    return this.#show();
  }

  /** Whether an `&` in the text marks its access key. */
  isUseMnemonic(): boolean {
    return this.#useMnemonic;
  }

  /**
   * Sets what the text is: "body", "inline", "bold", "code", "codeBlock",
   * "caption", "section" or "heading1" to "heading6". The style's
   * own typography applies unless the caller has set that property; set the
   * style before the widget is shown, since a block/inline style decides how
   * it is placed in its line.
   *
   * @wren-design
   * @wren-default body
   */
  style(value: TextStyle): this {
    const next = typographyOf(value);
    const was = this.#styled as Record<string, unknown>;
    const after: Record<string, unknown> = { ...this.state.paint.typography };
    // Take back what the old style wrote, where the caller left it alone.
    for (const [key, value] of Object.entries(was))
      if (after[key] === value) Reflect.deleteProperty(after, key);
    // Apply the new style where the caller has not chosen a value.
    for (const [key, value] of Object.entries(next))
      if (after[key] === undefined || after[key] === was[key]) after[key] = value;
    this.#styled = next;
    this.#style = value;
    const level = headingLevelOf(value);
    this.content({ textStyle: value, headingLevel: level ?? undefined });
    this.semantics({ role: level ? "heading" : undefined });
    this.paint({ typography: after as TypographyState });
    if (
      this.#styledForeground !== undefined &&
      this.state.paint.foreground === this.#styledForeground
    )
      this.paint({ foreground: undefined });
    this.#styledForeground = undefined;
    // The section colour is the style's own look: a colour the caller chose
    // with `foreground` (or Wrench's Foreground row) wins over it.
    if (value === "section" && this.getForeground() === null) {
      this.paintForeground(foregroundColor(0.55));
      this.#styledForeground = this.state.paint.foreground;
    }
    return this;
  }

  /** The text's style. */
  getStyle(): TextStyle {
    return this.#style;
  }

  /**
   * Makes the text name a control: its access key (`&Name:`) moves the focus
   * to that control.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Input, Text
   * var name = Input.new()
   * var caption = Text.new("&Name:").labelFor(name)
   * System.print(caption.text) //> &Name:
   * ```
   *
   * @example
   * ```ts
   * import { Input, Box, Text } from "../../sdk/gui/toolkit.ts";
   * const name = new Input();
   * const caption = new Text("&Name:").labelFor(name); // Alt+N focuses the field
   * window.child(new Box().flow("row").gap(6).children([caption, name]));
   * ```
   */
  labelFor(control: WidgetNode): this {
    this.#labels = true;
    this.semantics({ accessTarget: control.id });
    return this.#show();
  }

  /** Draws the text in a small tinted, bordered box (inline code as a chip). */
  chip(): this {
    return this.inlineFlex()
      .padX(4)
      .rounded(2)
      .paintBackground(foregroundColor(0.08))
      .border(foregroundColor(0.12));
  }

  /** Adds a hairline under the text (a section caption's rule). */
  divider(color: Color = foregroundColor(0.12)): this {
    return this.borderBottom(color);
  }

  #show(): this {
    const caption = this.#caption;
    if (this.#format === "markdown" && typeof caption === "string") {
      super.text(markdown(caption));
      return this.semantics({ accessKey: undefined });
    }
    if (!this.#labels || !this.#useMnemonic) {
      super.text(caption);
      return this.semantics({ accessKey: undefined });
    }
    const { content, key } = captionContent(this.#caption);
    super.text(content);
    return this.semantics({ accessKey: key ?? undefined });
  }
}
