// Retained CheckControl widget infrastructure (#950).

import { effect, type ReadSignal } from "../reactive.ts";
import { RWidget } from "./widget.ts";

export class RCheckControl extends RWidget {
  constructor(kind: "checkbox" | "radio", checked = false, label?: string) {
    super(kind);
    this.control({ checked, enabled: true }).semantics({ role: kind, checked });
    this.flexRow().gap(6).cursor("pointer");
    if (label !== undefined) this.text(label);
  }

  checked(value: boolean): this {
    return this.control({ checked: value }).semantics({ checked: value });
  }

  isChecked(): boolean {
    return this.state.control.checked ?? false;
  }

  bindChecked(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.checked(value.get())));
  }

  bindDisabled(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.disabled(value.get())));
  }

  disabled(value = true): this {
    return this.control({ enabled: !value }).cursor(value ? "default" : "pointer");
  }

  onChange(handler: (checked: boolean) => void): this {
    return this.onChangeEvent((event) => {
      const checked = event.checked ?? false;
      this.semantics({ checked });
      handler(checked);
    });
  }
}
