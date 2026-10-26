// Retained TextControl widget infrastructure (#950).

import type { WidgetEvent, WidgetEventResponse } from "../../../platform/renderer/types.ts";
import { effect, signal, untrack, type ReadSignal } from "../../../std/signal.ts";
import { Widget, type EditOperation } from "./widget.ts";
import {
  clipboardAvailable,
  isEditingChord,
  performSessionEdit,
  textEditsChanged,
  watchTextEdits,
  readEditClipboard,
  sessionEditOperations,
  writeEditClipboard,
} from "../edit-operations.ts";

type TextKeyEvent = Extract<WidgetEvent, { type: "key" }>;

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
  /** Where a natively edited field's selection was when last read (the
   *  renderer reports none once the field loses the focus). */
  readonly #nativeSelection = signal<{ start: number; end: number } | null>(null);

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
      for (const handler of this.#inputHandlers) handler(event.value);
    });
    this.onChangeEvent((event) => {
      this.control({ value: event.value });
    });
    this.#offerEditCommands();
  }

  /** The standard Edit commands (Undo, Copy…) act on the field: it declares
   *  what it can do now and performs them through its own editing. The
   *  editing keys (⌘C, ⌘Z…) stay with the field, which answers them itself. */
  #offerEditCommands(): void {
    this.onKeyEvent((event) => {
      if (event.kind === "up") this.#readNativeSelection();
      if (event.kind !== "down" || event.composing) return;
      const sample = { key: event.key, ...event.modifiers, inText: true };
      return isEditingChord(sample) ? { type: "stop-propagation" } : undefined;
    });
    this.onFocusEvent((event) => {
      if (event.focused) this.#readNativeSelection();
    });
    this.onPointerEvent((event) => {
      if (event.phase === "up") this.#readNativeSelection();
    });
    this.onInputEvent(() => this.#readNativeSelection());
    this.deriveEditOperations(() => this.#editOperationsNow());
    this.onEditCommand((operation) => this.#performEdit(operation));
  }

  #editOperationsNow(): EditOperation[] {
    // Runs again after an edit, and when the field turns read-only.
    watchTextEdits(this);
    const readOnly = this.isReadOnly();
    const session = this.textEditState();
    if (session) return sessionEditOperations(session, readOnly);
    // The renderer edits the field natively (a DOM input): no toolkit
    // history to undo, so Undo and Redo stay the field's own keys.
    const selection = this.#nativeSelection.get();
    const selected = selection !== null && selection.end > selection.start;
    const clipboard = clipboardAvailable();
    const operations: EditOperation[] = [];
    if (!readOnly && selected && clipboard) operations.push("cut");
    if (selected && clipboard) operations.push("copy");
    if (!readOnly && clipboard && selection !== null) operations.push("paste");
    operations.push("select-all");
    return operations;
  }

  /** Reads a natively edited field's selection, keeping the last one when
   *  the renderer reports none (the field has lost the focus). */
  #readNativeSelection(): void {
    if (this.lifecycle !== "mounted" || untrack(() => this.textEditState())) return;
    const selection = this.textSelection();
    if (!selection) return;
    const current = untrack(() => this.#nativeSelection.get());
    if (current?.start !== selection.start || current.end !== selection.end)
      this.#nativeSelection.set({ start: selection.start, end: selection.end });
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
    // A natively edited field: through its value and selection.
    this.#readNativeSelection();
    const selection = untrack(() => this.#nativeSelection.get());
    const value = this.getValue();
    const start = Math.min(selection?.start ?? value.length, value.length);
    const end = Math.min(selection?.end ?? value.length, value.length);
    const replace = (text: string) => {
      if (this.lifecycle !== "mounted" || this.isReadOnly()) return;
      const now = this.getValue();
      this.editValue(now.slice(0, start) + text + now.slice(end), start + text.length);
    };
    switch (operation) {
      case "select-all":
        this.setSelectionRange(0, value.length);
        this.#nativeSelection.set({ start: 0, end: value.length });
        return;
      case "copy":
        if (end > start) void writeEditClipboard(value.slice(start, end)).catch(clipboardFailed);
        return;
      case "cut":
        if (end > start)
          void writeEditClipboard(value.slice(start, end))
            .then((written) => {
              if (written) replace("");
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
    this.control({ readOnly: value });
    textEditsChanged(this);
    return this;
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

  /** Commit a native editing gesture (`change`), distinct from live input. */
  onCommit(handler: (value: string) => void): this {
    return this.onChangeEvent((event) => {
      this.control({ value: event.value });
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
