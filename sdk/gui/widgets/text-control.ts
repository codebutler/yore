// Retained TextControl widget infrastructure (#950).

import type { RetainedEvent, RetainedEventResponse } from "../../platform/renderer/types.ts";
import { effect, type ReadSignal } from "../reactive.ts";
import { RWidget } from "./widget.ts";

type TextKeyEvent = Extract<RetainedEvent, { type: "key" }>;

export type RTextControlKeySample = TextKeyEvent & {
  readonly keyCode: number;
  readonly location: number;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly inText: boolean;
  preventDefault(): void;
  consume(): void;
};

export class RTextControl extends RWidget {
  readonly #inputHandlers: Array<(value: string) => void> = [];

  constructor(kind: "text-field" | "text-area", recipe: "input" | "bare-input" = "input") {
    super(kind, recipe);
    this.control({ enabled: true });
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
  }

  value(value: string): this {
    return this.control({ value });
  }

  setValue(value: string): this {
    return this.value(value);
  }

  getValue(): string {
    return this.state.control.value ?? "";
  }

  placeholder(value: string): this {
    return this.control({ placeholder: value });
  }

  maxLen(value: number): this {
    return this.control({ maxLength: value });
  }

  autocomplete(value: "on" | "off"): this {
    return this.control({ autocomplete: value });
  }

  autocapitalize(value: "none" | "sentences" | "words" | "characters"): this {
    return this.control({ autocapitalize: value });
  }

  spellcheck(value: boolean): this {
    return this.control({ spellcheck: value });
  }

  readOnly(value = true): this {
    return this.control({ readOnly: value });
  }

  inputMode(value: "numeric"): this {
    return this.control({ inputMode: value });
  }

  bindValue(value: ReadSignal<string>): this {
    return this.own(effect(() => this.control({ value: value.get() })));
  }

  bindDisabled(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.control({ enabled: !value.get() })));
  }

  disabled(value = true): this {
    return this.control({ enabled: !value });
  }

  bindReadOnly(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.control({ readOnly: value.get() })));
  }

  onValue(handler: (value: string) => void): this {
    return this.onInput(handler);
  }

  onInput(handler: (value: string) => void): this {
    this.#inputHandlers.push(handler);
    return this;
  }

  getSelection(): { from: number; to: number } | null {
    const selection = this.textSelection();
    return selection ? { from: selection.start, to: selection.end } : null;
  }

  setSelectionRange(start: number, end: number): this {
    return this.setTextSelection({ start, end });
  }

  editValue(value: string, start: number, end = start): this {
    this.value(value).setSelectionRange(start, end);
    for (const handler of this.#inputHandlers) handler(value);
    return this;
  }

  onKeyDown(
    handler: (info: { key: string; shift: boolean; preventDefault: () => void }) => void,
  ): this {
    return this.onKeyEvent((event) => {
      if (event.kind !== "down") return;
      let prevented = false;
      handler({
        key: event.key,
        shift: event.modifiers.shift,
        preventDefault: () => {
          prevented = true;
        },
      });
      if (prevented) return { type: "prevent-default" };
    });
  }

  onEnter(handler: (value: string) => void): this {
    return this.onKeyEvent((event) => {
      if (event.kind !== "down" || event.key !== "Enter") return;
      handler(this.state.control.value ?? "");
      return { type: "consume" };
    });
  }

  onEscape(handler: () => void): this {
    return this.onKeyEvent((event) => {
      if (event.kind !== "down" || event.key !== "Escape") return;
      handler();
      return { type: "consume" };
    });
  }

  onKey(
    handler: (event: Extract<RetainedEvent, { type: "key" }>) => RetainedEventResponse | void,
  ): this {
    return this.onKeyEvent(handler);
  }

  /** Compatibility key sample for fields that need imperative consume /
   * preventDefault hooks. New code can use onKey() and return a retained
   * event response directly. */
  onKeys(handler: (event: RTextControlKeySample) => void): this {
    return this.onKeyEvent((event) => {
      let requested: RetainedEventResponse | undefined;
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

  onBlurValue(handler: (value: string) => void): this {
    return this.onBlur(handler);
  }

  onBlur(handler: (value: string) => void): this {
    return this.onFocusEvent((event) => {
      if (!event.focused) handler(this.state.control.value ?? "");
    });
  }

  onFocus(handler: () => void): this {
    return this.onFocusEvent((event) => {
      if (event.focused) handler();
    });
  }

  clearValue(): this {
    return this.control({ value: "" });
  }

  clear(): this {
    return this.clearValue();
  }

  autofocus(): this {
    this.#afterMount(() => {
      const value = this.state.control.value ?? "";
      this.focus().setTextSelection({ start: value.length, end: value.length });
    });
    return this;
  }

  selectAll(): this {
    this.#afterMount(() => {
      const value = this.state.control.value ?? "";
      this.focus().setTextSelection({ start: 0, end: value.length });
    });
    return this;
  }

  #afterMount(action: () => void): void {
    const run = () => {
      if (this.lifecycle === "disposed") return;
      if (this.lifecycle === "mounted") {
        action();
        return;
      }
      requestAnimationFrame(run);
    };
    queueMicrotask(run);
  }
}
