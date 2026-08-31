// Retained RProgress widget infrastructure (#950).

import { effect, type ReadSignal } from "../reactive.ts";
import { RWidget, rForeground } from "./widget.ts";

export class RProgress extends RWidget {
  #value: number | null;
  #max: number;

  constructor(value: number | null = null, max = 100) {
    super("progress", "progress");
    this.#max = Number.isFinite(max) && max > 0 ? max : 1;
    this.#value = null;
    this.control({ progress: null, max: this.#max }).semantics({ role: "progressbar" });
    this.value(value);
  }

  value(value: number | null): this {
    this.#value =
      value == null ? null : Number.isFinite(value) ? Math.max(0, Math.min(this.#max, value)) : 0;
    return this.control({ progress: this.#value });
  }

  bindValue(value: ReadSignal<number>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  chunky(): this {
    return this.paint({ recipe: "progress-chunky" }).h(18).border(rForeground(0.4));
  }

  fraction(value: number): this {
    return this.value(Math.min(1, Math.max(0, value)) * this.#max);
  }

  isIndeterminate(): boolean {
    return this.#value == null;
  }

  currentValue(): number {
    return this.#value ?? 0;
  }
}
