// Retained Icon widget (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Widget } from "./widget.ts";

function iconName(value: string): string {
  return value.startsWith("px-") ? value.slice(3) : value;
}

export class Icon extends Widget {
  constructor(name: string) {
    super("icon");
    this.content({ icon: iconName(name) }).semantics({ focusable: false });
  }

  name(value: string): this {
    return this.content({ icon: iconName(value) });
  }

  bindName(value: ReadSignal<string>): this {
    return this.own(effect(() => this.name(value.get())));
  }
}
