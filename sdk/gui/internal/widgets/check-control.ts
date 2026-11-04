import type { ControlState } from "../../../platform/renderer/types.ts";
import { CHECK_CONTROL_DEFAULTS } from "../../../platform/renderer/check-control-defaults.ts";
// Retained CheckControl widget infrastructure (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import type { StyledContent } from "../../styled-text.ts";
import { captionContent } from "../mnemonic.ts";
import { Widget } from "./widget.ts";
import { Style } from "../style.ts";
import type { KeyInput } from "../../../platform/keyboard.ts";

/**
 * The base of Checkbox and Radio: a box the user turns on and off, with a caption.
 */
export class CheckControl extends Widget {
  override _keyDefault(sample: KeyInput): "replay" | "none" {
    return !sample.ctrl && !sample.meta && !sample.alt && sample.key === " " ? "replay" : "none";
  }

  override _replayKey(_sample: KeyInput): void {
    if (!this.isEnabled()) return;
    this.focus();
    this.activate();
  }
  #caption: string | null = null;

  protected constructor(kind: "checkbox" | "radio", checked = false, label?: string) {
    super(kind);
    this.control({ checked, enabled: true }).semantics({ role: kind, checked });
    this.flexRow().gap(CHECK_CONTROL_DEFAULTS.gap).cursor("pointer");
    // The box is too small to hold the ring inside it: it goes round the
    // box and its caption (`focus-ring.ts`).
    this.paintState("focus", new Style().focusRing("outside"));
    if (label !== undefined) this.text(label);
  }

  override updateControlFromRenderer(changes: Partial<ControlState>): void {
    super.updateControlFromRenderer(changes);
    if (changes.checked !== undefined) this.semantics({ checked: changes.checked });
  }

  /**
   * Sets the caption beside the box. An `&` before a letter or digit makes
   * it the access key: Alt+that letter turns the box on or off. `&&` is an
   * ampersand.
   *
   * @wren-default NAME
   */
  override text(value: StyledContent): this {
    const { content, key } = captionContent(value);
    this.#caption = typeof value === "string" ? value : null;
    super.text(content);
    return this.semantics({ accessKey: key ?? undefined });
  }

  /** The caption as it was set, its `&` included. */
  override getText(): string {
    return this.#caption ?? super.getText();
  }

  /** A check control's content is one row — the box and its caption — so
   *  its vertical alignment is that row's cross axis. */
  override verticalAlignment(value: "top" | "middle" | "bottom"): this {
    return this.items(value === "top" ? "start" : value === "bottom" ? "end" : "center");
  }

  /** Where the box and its caption sit between the top and bottom. */
  override getVerticalAlignment(): "top" | "middle" | "bottom" {
    const items = this.getItems();
    return items === "start" ? "top" : items === "end" ? "bottom" : "middle";
  }

  /**
   * Turns it on (true) or off (false).
   *
   * @wren-design
   */
  checked(value: boolean): this {
    return this.control({ checked: value }).semantics({ checked: value });
  }

  /** Whether it is on. */
  isChecked(): boolean {
    return this.state.control.checked ?? false;
  }

  /** Follows a signal with whether it is on. */
  bindChecked(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.checked(value.get())));
  }

  /** Lets the user change it (or, given false, greys it out). */
  override enabled(value = true): this {
    return super.enabled(value).cursor(value ? "pointer" : "default");
  }

  /**
   * The user turned it on or off.
   *
   * @wren-design
   */
  onChange(handler: (checked: boolean) => void): this {
    return this.onChangeEvent((event) => {
      const checked = event.checked ?? false;
      handler(checked);
    });
  }
}
