// Retained TextControl widget infrastructure (#950).

import type { RetainedEvent, RetainedEventResponse } from "../../platform/renderer/types.ts";
import { effect, type ReadSignal } from "../reactive.ts";
import { RWidget } from "./widget.ts";

export class RTextControl extends RWidget {
  constructor(kind: "text-field" | "text-area", recipe: "input" | "bare-input" = "input") {
    super(kind, recipe);
    this.control({ enabled: true });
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
    return this.onInputEvent((event) => handler(event.value));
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
    queueMicrotask(() => {
      if (this.lifecycle === "mounted") this.focus();
    });
    return this;
  }

  selectAll(): this {
    queueMicrotask(() => {
      if (this.lifecycle !== "mounted") return;
      const value = this.state.control.value ?? "";
      this.focus().setTextSelection({ start: 0, end: value.length });
    });
    return this;
  }
}
