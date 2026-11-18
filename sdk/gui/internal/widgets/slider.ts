// Retained Slider widget (#950).

import { numericValue } from "../coercion.ts";
import type { NumericRange } from "./input.ts";
import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Widget } from "./widget.ts";
import { Style } from "../style.ts";
import type { ControlState } from "../../../platform/renderer/types.ts";
import { sliderState } from "../slider-model.ts";

/**
 * A slider: the user drags its thumb (or uses the arrow keys) to pick a number in a range.
 *
 * @wren-control icon=wrench-hslider size=120x20 min=14x14 event=Input order=110
 * @wren-category Values
 */
export class Slider extends Widget {
  /** Makes a slider at a value, between min and max, moving in steps of step. */
  constructor(valueOrOpts: number | NumericRange = 0, min = 0, max = 100, step = 1) {
    super("slider");
    // The thumb is too small to hold the ring: it goes round the control.
    this.paintState("focus", new Style().focusRing("outside"));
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
   *  Omitted, a page is a tenth of the range.
   *
   * @wren-design
   */
  pageStep(step: number): this {
    return this.control({ pageStep: step });
  }

  /**
   * Sets which way the track runs: "horizontal" or "vertical" (min at the bottom).
   *
   * @wren-design
   */
  orientation(orientation: "horizontal" | "vertical"): this {
    return this.control({ orientation }).semantics({ orientation });
  }

  /** Which way the track runs. */
  getOrientation(): "horizontal" | "vertical" {
    return this.state.control.orientation ?? "horizontal";
  }

  /**
   * Sets the smallest value.
   *
   * @wren-design
   */
  min(value: number): this {
    return this.control({ min: value });
  }

  /** The smallest value. */
  getMin(): number {
    return numericValue(this.state.control.min ?? 0);
  }

  /**
   * Sets the largest value.
   *
   * @wren-design
   */
  max(value: number): this {
    return this.control({ max: value });
  }

  /** The largest value. */
  getMax(): number {
    return numericValue(this.state.control.max ?? 100);
  }

  /**
   * Sets how far one arrow key moves the value.
   *
   * @wren-design
   */
  step(value: number): this {
    return this.control({ step: value });
  }

  /** How far one arrow key moves the value. */
  getStep(): number {
    return numericValue(this.state.control.step ?? 1);
  }

  /** How far PageUp/PageDown move the value (a tenth of the range where none was set). */
  getPageStep(): number {
    return this.state.control.pageStep ?? (this.getMax() - this.getMin()) / 10;
  }

  /**
   * Moves the thumb to a value.
   *
   * @wren-design
   */
  value(value: number): this {
    return this.control({ value: String(value) });
  }

  /** The value the slider shows. */
  getValue(): number {
    return Number(this.state.control.value ?? 0);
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

  /** Follows a signal with the slider's value. */
  bindValue(value: ReadSignal<number>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  /**
   * The user moved the thumb: the new value.
   *
   * @wren-design
   */
  onInput(handler: (value: number) => void): this {
    return this.onInputEvent((event) => {
      handler(Number(event.value));
    });
  }
}
