// Retained SearchField widget (#950).

import type { RetainedEvent, RetainedEventResponse } from "../../platform/renderer/types.ts";
import type { Signal } from "../reactive.ts";
import { RBox } from "./box.ts";
import { RGhostButton } from "./ghost-button.ts";
import { RIcon } from "./icon.ts";
import { RInput } from "./input.ts";
import { RWidget, rForeground, rTransparent } from "./widget.ts";

type RKeyEvent = Extract<RetainedEvent, { type: "key" }>;

export type RSearchFieldKeySample = RKeyEvent & {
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

export class RSearchField extends RBox {
  readonly inputWidget: RInput;

  constructor(value: Signal<string>, opts: { placeholder?: string } = {}) {
    super();
    const placeholder = opts.placeholder ?? "Find";
    this.flexRow().gap(6).padX(8).padY(4).items("center");
    this.child(new RIcon("search").w(14).h(14).opacity(0.6));
    this.inputWidget = new RInput({ bare: true })
      .grow()
      .minW(0)
      .h(20)
      .bg(rTransparent())
      .border(rTransparent())
      .color(rForeground())
      .size(14)
      .focusStyle((style) => style.outline(rTransparent(), 0))
      .placeholder(placeholder)
      .ariaLabel(placeholder)
      .bindValue(value)
      .onInput((next) => value.set(next));
    this.child(this.inputWidget);
    this.child(
      new RGhostButton()
        .p(0)
        .minW(0)
        .w(16)
        .h(16)
        .inlineFlex()
        .justify("center")
        .color(rForeground(0.6))
        .tooltip("Clear")
        .ariaLabel("Clear")
        .bindVisible({ get: () => value.get().length > 0 })
        .child(new RIcon("close").w(11).h(11))
        .onClick(() => {
          value.set("");
          this.inputWidget.focus();
        }),
    );
  }

  spellcheck(value: boolean): this {
    this.inputWidget.spellcheck(value);
    return this;
  }

  trailing(widget: RWidget): this {
    return this.child(widget);
  }

  onEnter(handler: (value: string) => void): this {
    this.inputWidget.onEnter(handler);
    return this;
  }

  onEscape(handler: () => void): this {
    this.inputWidget.onEscape(handler);
    return this;
  }

  onBlur(handler: (value: string) => void): this {
    this.inputWidget.onBlur(handler);
    return this;
  }

  onKeys(handler: (event: RSearchFieldKeySample) => RetainedEventResponse | void): this {
    this.inputWidget.onKey((event) => {
      let requested: RetainedEventResponse | undefined;
      const sample: RSearchFieldKeySample = {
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
      };
      return handler(sample) ?? requested;
    });
    return this;
  }

  override focus(): this {
    this.inputWidget.selectAll();
    return this;
  }
}
