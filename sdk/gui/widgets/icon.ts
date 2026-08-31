// Retained Icon widget (#950).

import { effect, type ReadSignal } from "../reactive.ts";
import { RWidget } from "./widget.ts";

export class RIcon extends RWidget {
  constructor(name: string) {
    super("icon");
    this.content({ icon: name }).semantics({ focusable: false });
  }

  name(value: string): this {
    return this.content({ icon: value });
  }

  bindName(value: ReadSignal<string>): this {
    return this.own(effect(() => this.name(value.get())));
  }
}
