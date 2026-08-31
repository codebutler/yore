// Retained Slider widget (#950).

import { effect, type ReadSignal } from "../reactive.ts";
import { RWidget } from "./widget.ts";

export class RSlider extends RWidget {
  constructor(opts?: { min: number; max: number; step?: number });
  constructor(value?: number, min?: number, max?: number, step?: number);
  constructor(
    valueOrOpts: number | { min: number; max: number; step?: number } = 0,
    min = 0,
    max = 100,
    step = 1,
  ) {
    super("slider");
    const opts =
      typeof valueOrOpts === "number"
        ? { value: valueOrOpts, min, max, step }
        : {
            value: (valueOrOpts.min + valueOrOpts.max) / 2,
            min: valueOrOpts.min,
            max: valueOrOpts.max,
            step: valueOrOpts.step ?? 1,
          };
    this.control({
      value: String(opts.value),
      min: opts.min,
      max: opts.max,
      step: opts.step,
      enabled: true,
    }).semantics({
      role: "slider",
    });
  }

  value(value: number): this {
    return this.control({ value: String(value) });
  }

  bindValue(value: ReadSignal<number>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  onInput(handler: (value: number) => void): this {
    return this.onInputEvent((event) => handler(Number(event.value)));
  }
}
