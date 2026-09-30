// Retained SearchField widget (#950).

import { Style } from "../style.ts";
import type { WidgetEvent, WidgetEventResponse } from "../../../platform/renderer/types.ts";
import type { Signal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { GhostButton } from "./ghost-button.ts";
import { Icon } from "./icon.ts";
import { Input } from "./input.ts";
import { Widget, foregroundColor, transparentColor } from "./widget.ts";

type KeyEvent = Extract<WidgetEvent, { type: "key" }>;

export type SearchFieldKeySample = KeyEvent & {
  readonly keyCode: number;
  readonly location: number;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly inText: boolean;
  /**
   * Stops what the event does by default (a key's typing, a click's action). From Wren it is recorded, and the embedder that runs the
   * handler honours it after the handler returns.
   *
   * @wren-local
   */
  preventDefault(): void;
  /**
   * Stops the event reaching the widgets around this one. From Wren it is recorded, and the embedder that runs the
   * handler honours it after the handler returns.
   *
   * @wren-local
   */
  consume(): void;
};

export class SearchField extends Box {
  readonly inputWidget: Input;

  constructor(value: Signal<string>, opts: { placeholder?: string } = {}) {
    super();
    const placeholder = opts.placeholder ?? "Find";
    this.flexRow().gap(6).padX(8).padY(4).items("center");
    this.child(new Icon("search").w(14).h(14).opacity(0.6));
    this.inputWidget = new Input({ bare: true })
      .grow()
      .minW(0)
      .h(20)
      .background(transparentColor())
      .border(transparentColor())
      .foreground(foregroundColor())
      .size(14)
      .focusStyle(new Style().outline(transparentColor(), 0))
      .placeholder(placeholder)
      .ariaLabel(placeholder)
      .bindValue(value)
      .onInput((next) => value.set(next));
    this.child(this.inputWidget);
    this.child(
      new GhostButton()
        .p(0)
        .minW(0)
        .w(16)
        .h(16)
        .inlineFlex()
        .justify("center")
        .foreground(foregroundColor(0.6))
        .tooltip("Clear")
        .ariaLabel("Clear")
        .bindVisible({ get: () => value.get().length > 0 })
        .child(new Icon("close").w(11).h(11))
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

  trailing(widget: Widget): this {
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

  override onBlur(handler: (value: string) => void): this {
    this.inputWidget.onBlur(handler);
    return this;
  }

  onKeys(handler: (event: SearchFieldKeySample) => WidgetEventResponse | void): this {
    this.inputWidget.onKey((event) => {
      let requested: WidgetEventResponse | undefined;
      const sample: SearchFieldKeySample = {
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
