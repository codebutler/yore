// Retained Slider widget (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Widget } from "./widget.ts";
import type { ControlState } from "../../../platform/renderer/types.ts";
import { sliderState } from "../slider-model.ts";

export class Slider extends Widget {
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

  /** Stand the slider up: the track runs bottom (min) to top (max). The
   *  declared axis is shared state — renderers realize genuinely vertical
   *  geometry, hit testing and focus from it — and it is announced as
   *  `aria-orientation`. Keys mean the same in both axes (Up/Right increase,
   *  Down/Left decrease, PageUp/PageDown, Home/End). */
  vertical(on = true): this {
    return this.orientation(on ? "vertical" : "horizontal");
  }

  /** How far PageUp/PageDown move the value (a scroll bar's LargeChange).
   *  Omitted, a page is a tenth of the range. */
  pageStep(step: number): this {
    return this.control({ pageStep: step });
  }

  orientation(orientation: "horizontal" | "vertical"): this {
    return this.control({ orientation }).semantics({ orientation });
  }

  value(value: number): this {
    return this.control({ value: String(value) });
  }

  override control(changes: Partial<ControlState>): this {
    const range = sliderState({ ...this.state.control, ...changes });
    return super.control({ ...changes, ...range, value: String(range.value) }).semantics({
      valueNow: range.value,
      valueMin: range.min,
      valueMax: range.max,
    });
  }

  override updateControlFromRenderer(changes: Partial<ControlState>): void {
    const range = sliderState({ ...this.state.control, ...changes });
    super.updateControlFromRenderer({ ...changes, ...range, value: String(range.value) });
    this.semantics({ valueNow: range.value, valueMin: range.min, valueMax: range.max });
  }

  bindValue(value: ReadSignal<number>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  onInput(handler: (value: number) => void): this {
    return this.onInputEvent((event) => handler(Number(event.value)));
  }
}
