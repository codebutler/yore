import type { ControlState } from "../../../platform/renderer/types.ts";
import { CHECK_CONTROL_DEFAULTS } from "../../../platform/renderer/check-control-defaults.ts";
// Retained CheckControl widget infrastructure (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Widget } from "./widget.ts";

/**
 * The base of Checkbox and Radio: a box the user turns on and off, with a caption.
 */
export class CheckControl extends Widget {
  protected constructor(kind: "checkbox" | "radio", checked = false, label?: string) {
    super(kind);
    this.control({ checked, enabled: true }).semantics({ role: kind, checked });
    this.flexRow().gap(CHECK_CONTROL_DEFAULTS.gap).cursor("pointer");
    if (label !== undefined) this.text(label);
  }

  override updateControlFromRenderer(changes: Partial<ControlState>): void {
    super.updateControlFromRenderer(changes);
    if (changes.checked !== undefined) this.semantics({ checked: changes.checked });
  }

  /** A check control's content is one row — the box and its caption — so
   *  its vertical alignment is that row's cross axis. */
  override verticalAlignment(value: "top" | "middle" | "bottom"): this {
    return this.items(value === "top" ? "start" : value === "bottom" ? "end" : "center");
  }

  /** Turns it on (true) or off (false). */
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

  /** Follows a signal with whether it is greyed out. */
  bindDisabled(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.disabled(value.get())));
  }

  /** Whether the user can no longer change it. */
  isDisabled(): boolean {
    return this.state.control.enabled === false;
  }

  /** Greys it out so the user cannot change it (or, given false, enables it again). */
  disabled(value = true): this {
    return this.control({ enabled: !value }).cursor(value ? "default" : "pointer");
  }

  /** The user turned it on or off. */
  onChange(handler: (checked: boolean) => void): this {
    return this.onChangeEvent((event) => {
      const checked = event.checked ?? false;
      handler(checked);
    });
  }
}
