// Retained TextControl widget infrastructure (#950).

import type { WidgetEvent, WidgetEventResponse } from "../../../platform/renderer/types.ts";
import { settlesNatively } from "../../../platform/renderer/text-control-commit.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Widget } from "./widget.ts";

type TextKeyEvent = Extract<WidgetEvent, { type: "key" }>;
// `localStorage["yore.gui.textCommitDebug"]="1"` traces shared edit settlement.
const commitDebug = (...values: unknown[]) =>
  flagLog("yore.gui.textCommitDebug", "gui-text-commit", ...values);

/** A key stroke in a text field: the key, its code, and the modifier keys held. */
export type TextControlKeySample = TextKeyEvent & {
  /** The key's number (65 for A), 0 when the platform has none. */
  readonly keyCode: number;
  /** Which of a pair of keys (left or right Shift): 0 standard, 1 left, 2 right, 3 keypad. */
  readonly location: number;
  /** Whether Shift was held. */
  readonly shift: boolean;
  /** Whether Alt (Option) was held. */
  readonly alt: boolean;
  /** Whether Control was held. */
  readonly ctrl: boolean;
  /** Whether Meta (Command) was held. */
  readonly meta: boolean;
  /** Whether the focus is in a text field. */
  readonly inText: boolean;
  /**
   * Stops what the key does by default (typing the character, a shortcut). From Wren it is recorded, and the embedder that runs
   * the handler honours it after the handler returns.
   *
   * @wren-local
   */
  preventDefault(): void;
  /**
   * Stops the key reaching the widgets around this one. From Wren it is recorded, and the embedder that runs
   * the handler honours it after the handler returns.
   *
   * @wren-local
   */
  consume(): void;
};

/** A span of text: from the first character up to (not including) to. */
export interface TextRange {
  /** Where it starts, a character offset. */
  from: number;
  /** Where it ends (exclusive), a character offset. */
  to: number;
}

/**
 * The base of Input and TextArea: an editable text value, with its editing events.
 */
export class TextControl extends Widget {
  readonly #inputHandlers: Array<(value: string) => void> = [];
  readonly #commitHandlers: Array<(value: string) => void> = [];
  #commitBaseline = "";
  #dirty = false;
  #commitPolicyBound = false;

  protected constructor(
    kind: "text-field" | "text-area",
    recipe: "input" | "bare-input" = "input",
  ) {
    super(kind, recipe);
    this.control({ enabled: true });
    this.focusStop();
    this.onInputEvent((event) => {
      // Keep the retained model authoritative after native edits. Callers may
      // synchronously read getValue() from their input callback (Butler,
      // dialogs, formula bars), so update before notifying observers.
      this.control({ value: event.value });
      this.#dirty = true;
      for (const handler of this.#inputHandlers) handler(event.value);
    });
  }

  #bindCommitPolicy(kind: "text-field" | "text-area"): void {
    if (this.#commitPolicyBound) return;
    this.#commitPolicyBound = true;
    this.#commitBaseline = this.getValue();
    this.onFocusEvent((event) => {
      if (event.focused) {
        this.#commitBaseline = this.getValue();
        this.#dirty = false;
        commitDebug("focus", this.id, this.#commitBaseline);
      } else {
        commitDebug("blur", this.id, this.getValue());
        this.#commitEdit();
      }
    });
    this.onKeyEvent((event) => {
      if (event.kind !== "down" || event.composing) return;
      if (event.key === "Escape") {
        this.#dirty = false;
        commitDebug("cancel", this.id);
      } else if (event.key === "Enter" && kind === "text-field") {
        commitDebug("enter", this.id, this.getValue());
        this.#commitEdit();
      }
    });
    this.onChangeEvent((event) => {
      // Native pickers can settle before blur. Ordinary text never reaches
      // this route; its input and focus observations own the edit session.
      if (!settlesNatively(this.state.control.inputType)) return;
      this.control({ value: event.value });
      this.#dirty = true;
      this.#commitEdit();
    });
  }

  #commitEdit(): void {
    if (!this.#dirty) return;
    this.#dirty = false;
    const value = this.getValue();
    if (value === this.#commitBaseline) return;
    this.#commitBaseline = value;
    commitDebug("commit", this.id, value);
    for (const handler of this.#commitHandlers) handler(value);
    // A commit callback can normalize the value before the next gesture.
    this.#commitBaseline = this.getValue();
  }

  /**
   * Sets the text in the field (a dropped field starts empty).
   *
   * @wren-design
   */
  value(value: string): this {
    return this.control({ value });
  }

  /** Sets the text in the field (the same as value). */
  setValue(value: string): this {
    return this.value(value);
  }

  /** The text in the field. */
  getValue(): string {
    return this.state.control.value ?? "";
  }

  /**
   * Sets the grey text shown while the field is empty.
   *
   * @wren-design
   */
  placeholder(value: string): this {
    return this.control({ placeholder: value });
  }
  /** The hint shown while the field is empty. */
  getPlaceholder(): string {
    return this.state.control.placeholder ?? "";
  }

  /**
   * Sets the most characters the field takes (0: no limit).
   *
   * @wren-design label=MaxLength
   */
  maxLen(value: number): this {
    return this.control({ maxLength: value > 0 ? value : undefined });
  }

  /** The most characters the field takes (0: no limit). */
  getMaxLen(): number {
    return this.state.control.maxLength ?? 0;
  }

  /** Sets whether the browser may offer earlier entries: "on" or "off". */
  autocomplete(value: "on" | "off"): this {
    return this.control({ autocomplete: value });
  }

  /**
   * Sets what an on-screen keyboard capitalizes: "none", "sentences", "words" or "characters".
   */
  autocapitalize(value: "none" | "sentences" | "words" | "characters"): this {
    return this.control({ autocapitalize: value });
  }

  /** Sets whether misspelled words are underlined. */
  spellcheck(value: boolean): this {
    return this.control({ spellcheck: value });
  }

  /**
   * Makes the text read-only (or, given false, editable again).
   *
   * @wren-design
   */
  readOnly(value = true): this {
    return this.control({ readOnly: value });
  }

  /** Whether the text is read-only. */
  isReadOnly(): boolean {
    return this.state.control.readOnly === true;
  }

  /** Sets the on-screen keyboard to use ("numeric"). */
  inputMode(value: "numeric"): this {
    return this.control({ inputMode: value });
  }

  /** Follows a signal with the text in the field. */
  bindValue(value: ReadSignal<string>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  /** Follows a signal with whether the text is read-only. */
  bindReadOnly(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.readOnly(value.get())));
  }

  /** The text changed (as the user types): the new text. */
  onValue(handler: (value: string) => void): this {
    return this.onInput(handler);
  }

  /**
   * The user typed or deleted something: the new text.
   *
   * @wren-design
   */
  onInput(handler: (value: string) => void): this {
    this.#inputHandlers.push(handler);
    return this;
  }

  /** The selected characters, from and to (null when the field has no focus). */
  getSelection(): TextRange | null {
    const selection = this.textSelection();
    return selection ? { from: selection.start, to: selection.end } : null;
  }

  /** Selects the characters from start up to end. */
  setSelectionRange(start: number, end: number): this {
    return this.setTextSelection({ start, end });
  }

  /** Replaces the characters from start up to end with value, as an edit the user can undo. */
  editValue(value: string, start: number, end = start): this {
    this.value(value).setSelectionRange(start, end);
    for (const handler of this.#inputHandlers) handler(value);
    return this;
  }

  /** The user pressed Enter: the text. */
  onEnter(handler: (value: string) => void): this {
    return this.onKeyEvent((event) => {
      if (event.kind !== "down" || event.key !== "Enter" || event.composing) return;
      handler(this.state.control.value ?? "");
      return { type: "consume" };
    });
  }

  /** The user pressed Escape. */
  onEscape(handler: () => void): this {
    return this.onKeyEvent((event) => {
      if (event.kind !== "down" || event.key !== "Escape" || event.composing) return;
      handler();
      return { type: "consume" };
    });
  }

  /** A key went down or up in the field: `preventDefault()` stops what it
   *  does by default, `consume()` keeps it from the widgets around. */
  onKeys(handler: (event: TextControlKeySample) => void): this {
    return this.onKeyEvent((event) => {
      let requested: WidgetEventResponse | undefined;
      handler({
        ...event,
        keyCode: event.keyCode ?? 0,
        location: event.location ?? 0,
        shift: event.modifiers.shift,
        alt: event.modifiers.alt,
        ctrl: event.modifiers.ctrl,
        meta: event.modifiers.meta,
        inText: event.inText ?? true,
        preventDefault: () => void (requested = { type: "prevent-default" }),
        consume: () => void (requested = { type: "consume" }),
      });
      return requested;
    });
  }

  /** The field's changed value was committed by Enter or loss of focus. */
  onCommit(handler: (value: string) => void): this {
    this.#bindCommitPolicy(this.kind === "text-field" ? "text-field" : "text-area");
    this.#commitHandlers.push(handler);
    return this;
  }

  /** The field lost the focus: its text. */
  onBlurValue(handler: (value: string) => void): this {
    return this.onBlur(handler);
  }

  /** The field lost the focus: its text. */
  override onBlur(handler: (value: string) => void): this {
    return this.onFocusEvent((event) => {
      if (!event.focused) handler(this.state.control.value ?? "");
    });
  }

  /** The field got the focus. */

  /** Empties the field. */
  clearValue(): this {
    return this.control({ value: "" });
  }

  /** Empties the field (the same as clearValue). */
  clear(): this {
    return this.clearValue();
  }

  /** Gives the field the focus when it is shown. */
  autofocus(): this {
    this.afterMount(() => {
      const value = this.state.control.value ?? "";
      this.focus().setTextSelection({ start: value.length, end: value.length });
    });
    return this;
  }

  /** Selects all of the text. */
  selectAll(): this {
    this.afterMount(() => {
      const value = this.state.control.value ?? "";
      this.focus().setTextSelection({ start: 0, end: value.length });
    });
    return this;
  }
}
