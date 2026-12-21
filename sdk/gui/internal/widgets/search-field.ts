// Retained SearchField widget (#950).

import { Style } from "../style.ts";
import { computed, effect, signal, type ReadSignal } from "../../../std/signal.ts";
import type { Length } from "../../../platform/renderer/types.ts";
import type { Color } from "../../../std/color.ts";
import { Button } from "./button.ts";
import { Icon } from "./icon.ts";
import { Input } from "./input.ts";
import type { TextControlKeySample } from "./text-control.ts";
import { Widget, foregroundColor, transparentColor } from "./widget.ts";
import { Listeners } from "../listeners.ts";

/** What a SearchField starts with. */
export interface SearchFieldOptions {
  /** The hint shown while it is empty. Default "Find". */
  readonly placeholder?: string;
  /** Whether it shows its magnifier. Default true; false where something
   *  beside it already says "search" (a panel titled Find with its own). */
  readonly magnifier?: boolean;
}

/**
 * A search box: a magnifier, a bare text field and a clear button. It keeps
 * its own text (`value`); `onInput` reports every change, the clear button's
 * included.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for SearchField
 * var find = SearchField.new({"placeholder": "Find a city…"})
 * find.onInput {|e| System.print("looking for %(e.value)") }
 * find.value = "Oslo"
 * System.print(find.value) //> Oslo
 * ```
 *
 * @wren-control icon=search size=180x28 min=60x20 event=Input
 * @wren-category Common
 */
export class SearchField extends Widget {
  readonly #input: Input;
  // Overridden typography setters also run during base construction.
  #constructionInput(): Input | undefined {
    return this.#input;
  }
  readonly #value = signal("");
  readonly #onInput = new Listeners<(value: string) => void>();
  #borderColor: Color | null = null;

  /** An empty search box; `placeholder` is its hint (default "Find"), and
   *  `magnifier: false` leaves its magnifier out. */
  constructor(opts: SearchFieldOptions = {}) {
    super("box");
    const placeholder = opts.placeholder ?? "Find";
    this.flexRow().gap(6).padX(8).padY(4).items("center").focusWithin(new Style().focusRing());
    if (opts.magnifier !== false) this.child(new Icon("search").w(14).h(14).opacity(0.6));
    this.#input = new Input({ bare: true })
      .grow()
      .minW(0)
      .h(20)
      .background(transparentColor())
      .border(transparentColor())
      .foreground(foregroundColor())
      .size(14)
      .focusStyle(new Style().focusRing("none"))
      .placeholder(placeholder)
      .ariaLabel(placeholder)
      .bindValue(this.#value)
      .onInput((next) => {
        this.#typed(next);
      });
    this.child(this.#input);
    this.child(
      new Button()
        .look("ghost")
        .p(0)
        .minW(0)
        .w(16)
        .h(16)
        .inlineFlex()
        .justify("center")
        .foreground(foregroundColor(0.6))
        .tooltip("Clear")
        .ariaLabel("Clear")
        .bindVisible(computed(() => this.#value.get().length > 0))
        .child(new Icon("close").w(11).h(11))
        .onClick(() => {
          this.#typed("");
          this.#input.focus();
        }),
    );
  }

  /** The colour of a one-pixel frame around the box (null: no frame), for
   *  a box that stands on a bar of its own colour (a toolbar).
   *
   * @wren-design
   */
  borderColor(value: Color | null): this {
    this.#borderColor = value;
    return value ? this.border(value) : this.paint({ border: undefined });
  }

  /** The frame colour chosen with `borderColor`, or null. */
  getBorderColor(): Color | null {
    return this.#borderColor;
  }

  /** Sets the text (without reporting it). */
  value(text: string): this {
    this.#value.set(text);
    return this;
  }

  /** The text in the box. */
  getValue(): string {
    return this.#value.get();
  }

  /** Follows a signal of the text (see `value`). Pair it with `onInput` to
   *  keep the signal following the user. */
  bindValue(text: ReadSignal<string>): this {
    return this.own(effect(() => this.value(text.get())));
  }

  /**
   * The user typed, deleted or cleared: the new text.
   *
   * @wren-design
   */
  onInput(handler: (value: string) => void): this {
    this.#onInput.add(handler);
    return this;
  }

  /**
   * The hint shown while it is empty (and its accessible name).
   *
   * @wren-design
   * @wren-default "Find"
   */
  placeholder(text: string): this {
    this.#input.placeholder(text).ariaLabel(text);
    return this;
  }

  /** The hint shown while it is empty. */
  getPlaceholder(): string {
    return this.#input.getPlaceholder();
  }

  /** Turns the browser's spell checking on or off. */
  spellcheck(value: boolean | null): this {
    this.#input.spellcheck(value);
    return this;
  }

  /** Whether the browser checks the spelling, or null where the box never said. */
  isSpellcheck(): boolean | null {
    return this.#input.isSpellcheck();
  }

  /** A widget after the clear button (a count, a filter menu). */
  trailing(widget: Widget): this {
    return this.child(widget);
  }

  /** The user pressed Enter: the text. */
  onEnter(handler: (value: string) => void): this {
    this.#input.onEnter(handler);
    return this;
  }

  /** The user pressed Escape. */
  onEscape(handler: () => void): this {
    this.#input.onEscape(handler);
    return this;
  }

  override onBlur(handler: (value: string) => void): this {
    this.#input.onBlur(handler);
    return this;
  }

  /** A key went down or up in the box; the sample's `preventDefault` stops
   *  what it would do, `consume` stops it reaching the widgets around. */
  onKeys(handler: (event: TextControlKeySample) => void): this {
    this.#input.onKeys(handler);
    return this;
  }

  /** Sets the text size, the field's included. */
  override size(value: number | Length | "inherit"): this {
    super.size(value);
    this.#constructionInput()?.size(value);
    return this;
  }

  /** Sets the text, the field's included, in the code face. */
  override codeFont(): this {
    super.codeFont();
    this.#constructionInput()?.codeFont();
    return this;
  }

  /** Focuses the box, its text selected. */
  override focus(): this {
    this.#input.selectAll();
    return this;
  }

  #typed(next: string): void {
    this.#value.set(next);
    for (const handler of this.#onInput.values()) handler(next);
  }
}
