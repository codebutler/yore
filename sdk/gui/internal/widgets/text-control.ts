// Retained TextControl widget infrastructure (#950).

import type { WidgetEvent, WidgetEventResponse } from "../../../platform/renderer/types.ts";
import { effect, untrack, type ReadSignal } from "../../../std/signal.ts";
import { Widget, type EditOperation } from "./widget.ts";
import type { KeyInput } from "../../../platform/keyboard.ts";
import { applyTextKey, textKeyDefault } from "../text-keys.ts";
import {
  clipboardAvailable,
  claimEditingKeys,
  performSessionEdit,
  textEditsChanged,
  watchTextEdits,
  readEditClipboard,
  sessionEditOperations,
  writeEditClipboard,
} from "../edit-operations.ts";
import { Listeners } from "../listeners.ts";

type TextKeyEvent = Extract<WidgetEvent, { type: "key" }>;

const composingKey = (event: TextKeyEvent): boolean => event.composing || event.keyCode === 229;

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
   * Stops what the key does by default (typing the character, a shortcut). From Wren it counts until the block first waits, or for one second.
   *
   * @wren-local
   */
  preventDefault(): void;
  /**
   * Stops the key reaching the widgets around this one. From Wren, prevents a held key's default and commands until the block first waits or for one second. Handlers already reached still run.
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
  override _keyDefault(sample: KeyInput): "replay" | "native" | "none" {
    return textKeyDefault(sample, this.kind === "text-area");
  }

  override _replayKey(sample: KeyInput): void {
    if (this.isReadOnly()) return;
    const was = this.getValue();
    const edit = applyTextKey(sample.key, was, this.getSelection());
    if (!edit) return;
    const max = this.getMaxLen();
    if (max > 0 && edit.value.length > max && edit.value.length > was.length) return;
    this.editValue(edit.value, edit.caret);
  }
  readonly #inputHandlers = new Listeners<(value: string) => void>();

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
      textEditsChanged(this);
      for (const handler of this.#inputHandlers.values()) handler(event.value);
    });
    this.#offerEditCommands();
  }

  /** The standard Edit commands (Undo, Copy…) act on the field: it declares
   *  what it can do now and performs them through its own editing. The
   *  editing keys (⌘C, ⌘Z…) stay with the field, which answers them itself. */
  #offerEditCommands(): void {
    claimEditingKeys(this);
    this.deriveEditOperations(() => this.#editOperationsNow());
    this.onEditCommand((operation) => {
      this.#performEdit(operation);
    });
  }

  /** Whether the text is one not to be read: a password's. */
  #isSecret(): boolean {
    return this.state.control.inputType === "password";
  }

  #editOperationsNow(): EditOperation[] {
    // Runs again after an edit, and when the text, its kind or the read-only
    // state changes.
    watchTextEdits(this);
    const readOnly = this.isReadOnly();
    const session = this.textEditState();
    if (session) return sessionEditOperations(session, readOnly);
    // The renderer edits the field natively (a DOM input). It reports no
    // selection changes, so Cut and Copy are offered while the field holds
    // text and act on its selection when they run; there is no toolkit
    // history, so Undo and Redo stay the field's own keys.
    const text = this.getValue() !== "" && !this.#isSecret();
    const clipboard = clipboardAvailable();
    const operations: EditOperation[] = [];
    if (!readOnly && text && clipboard) operations.push("cut");
    if (text && clipboard) operations.push("copy");
    if (!readOnly && clipboard) operations.push("paste");
    operations.push("select-all");
    return operations;
  }

  #performEdit(operation: EditOperation): void {
    if (this.lifecycle !== "mounted") return;
    if (untrack(() => this.textEditState())) {
      performSessionEdit(
        {
          state: () => (this.lifecycle === "mounted" ? this.textEditState() : null),
          apply: (input) => void this.applyEditing({ input }),
        },
        operation,
      );
      return;
    }
    // A natively edited field: through its value and selection (none when
    // it does not have the focus: Copy and Cut then do nothing, and Paste
    // goes at the end).
    const selection = this.textSelection();
    const value = this.getValue();
    const start = Math.min(selection?.start ?? value.length, value.length);
    const end = Math.min(selection?.end ?? value.length, value.length);
    /** Replaces the field's selection as it is now (the clipboard is read
     *  asynchronously; the text or selection may have moved meanwhile). */
    const replace = (text: string) => {
      if (this.lifecycle !== "mounted" || this.isReadOnly()) return;
      const now = this.getValue();
      const current = this.textSelection();
      const from = Math.min(current?.start ?? now.length, now.length);
      const to = Math.min(current?.end ?? now.length, now.length);
      this.editValue(now.slice(0, from) + text + now.slice(to), from + text.length);
    };
    switch (operation) {
      case "select-all":
        this.setSelectionRange(0, value.length);
        return;
      case "copy":
        if (end > start && !this.#isSecret())
          void writeEditClipboard(value.slice(start, end)).catch(clipboardFailed);
        return;
      case "cut":
        if (end > start && !this.#isSecret())
          void writeEditClipboard(value.slice(start, end))
            .then((written) => {
              // Only while the field still holds what was copied, selected.
              const current = this.textSelection();
              if (
                written &&
                this.getValue() === value &&
                current?.start === start &&
                current.end === end
              )
                replace("");
            })
            .catch(clipboardFailed);
        return;
      case "paste":
        void readEditClipboard()
          .then((text) => {
            if (text !== null) replace(text);
          })
          .catch(clipboardFailed);
        return;
      case "undo":
      case "redo":
        // Not offered (`#editOperationsNow`): the native field keeps its own history.
        return;
    }
  }

  /**
   * Sets the text in the field (a dropped field starts empty).
   *
   * @wren-design
   */
  value(value: string): this {
    if (value !== this.getValue()) this._root?.textProgramValue(this.id, value);
    this.control({ value });
    textEditsChanged(this);
    return this;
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
  /** Follows a signal with the grey text shown while the field is empty. */
  bindPlaceholder(value: ReadSignal<string>): this {
    return this.own(effect(() => this.placeholder(value.get())));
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
  autocomplete(value: "on" | "off" | null): this {
    return this.control({ autocomplete: value ?? undefined });
  }

  /** Whether the browser may offer earlier entries, or null where the field never said. */
  getAutocomplete(): "on" | "off" | null {
    return this.state.control.autocomplete ?? null;
  }

  /** Sets what an on-screen keyboard capitalizes: "none", "sentences", "words" or "characters". */
  autocapitalize(value: "none" | "sentences" | "words" | "characters" | null): this {
    return this.control({ autocapitalize: value ?? undefined });
  }

  /** What an on-screen keyboard capitalizes, or null where the field never said. */
  getAutocapitalize(): "none" | "sentences" | "words" | "characters" | null {
    return this.state.control.autocapitalize ?? null;
  }

  /** Sets whether an on-screen keyboard may replace words it thinks are misspelled. Turn it off
   * where text must arrive exactly as typed: a command, a path, an address, code. A password
   * field never autocorrects. */
  autocorrect(value: boolean | null): this {
    return this.control({ autocorrect: value ?? undefined });
  }

  /** Whether an on-screen keyboard may replace words, or null where the field never said. */
  getAutocorrect(): boolean | null {
    return this.state.control.autocorrect ?? null;
  }

  /** Sets whether misspelled words are underlined. */
  spellcheck(value: boolean | null): this {
    return this.control({ spellcheck: value ?? undefined });
  }

  /** Whether misspelled words are underlined, or null where the field never said. */
  isSpellcheck(): boolean | null {
    return this.state.control.spellcheck ?? null;
  }

  /**
   * Makes the text read-only (or, given false, editable again).
   *
   * @wren-design
   */
  readOnly(value = true): this {
    this.control({ readOnly: value });
    textEditsChanged(this);
    return this;
  }

  /** Whether the text is read-only. */
  isReadOnly(): boolean {
    return this.state.control.readOnly === true;
  }

  /** Sets the on-screen keyboard to use ("numeric"). */
  inputMode(value: "numeric" | null): this {
    return this.control({ inputMode: value ?? undefined });
  }

  /** The on-screen keyboard the field asks for ("numeric"), or null for the usual one. */
  getInputMode(): "numeric" | null {
    return this.state.control.inputMode ?? null;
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
    this.#inputHandlers.add(handler);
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

  /**
   * Sets the text to value and selects from start up to end, as the user's
   * input (onInput hears it). A field the renderer edits natively (the
   * DOM's) does not keep it in its own undo history.
   */
  editValue(value: string, start: number, end = start): this {
    this.control({ value });
    textEditsChanged(this);
    this.setSelectionRange(start, end);
    this._root?.textUserEdit(this.id);
    for (const handler of this.#inputHandlers.values()) handler(value);
    return this;
  }

  /** The user pressed Enter: the text. */
  onEnter(handler: (value: string) => void): this {
    return this.onKeyEvent((event) => {
      if (event.kind !== "down" || event.key !== "Enter" || composingKey(event)) return;
      handler(this.state.control.value ?? "");
      return { type: "consume" };
    });
  }

  /** The user pressed Escape. */
  onEscape(handler: () => void): this {
    return this.onKeyEvent((event) => {
      if (event.kind !== "down" || event.key !== "Escape" || composingKey(event)) return;
      handler();
      return { type: "consume" };
    });
  }

  /** A key went down or up in the field: `preventDefault()` stops what it
   *  does by default, `consume()` keeps it from the widgets around.
   *
   * @wren-hold key
   */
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

  /** A changed user value commits on Enter in Input, or on focus loss in Input or TextArea. */
  onCommit(handler: (value: string) => void): this {
    this.interactions({ textCommit: true });
    return this.onChangeEvent((event) => {
      handler(event.value);
    });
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

function clipboardFailed(error: unknown): void {
  console.error("[edit-commands] the clipboard failed", error);
}
