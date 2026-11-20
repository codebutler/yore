// Retained Slider widget (#950).

import { numericValue } from "../coercion.ts";
import type { NumericRange } from "./input.ts";
import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Widget } from "./widget.ts";
import { Style } from "../style.ts";
import type {
  ControlState,
  SliderCause,
  SliderMark,
  SliderSegment,
} from "../../../platform/renderer/types.ts";
import { sliderScaleProblem } from "../../../platform/renderer/slider-scale.ts";
import { sliderState } from "../slider-model.ts";

export type {
  SliderCause,
  SliderMark,
  SliderMarkTone,
  SliderSegment,
} from "../../../platform/renderer/types.ts";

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
    if (orientation === "vertical" && this.getMarks().some((mark) => mark.label))
      throw new Error("Slider.orientation: a vertical slider cannot show mark labels");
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
    // A range change must keep the scale valid: a scale that no longer
    // matches would quietly map linearly while the keys still follow it.
    if ("min" in changes || "max" in changes) {
      const scale = changes.scale ?? this.state.control.scale ?? [];
      const problem = sliderScaleProblem(scale, range.min, range.max);
      if (problem !== null)
        throw new Error(
          `Slider.valueScale: ${problem} (clear the scale before changing the range, then set it again)`,
        );
    }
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

  /**
   * Draws marks on the track at given values, each optionally labelled under it.
   *
   * A mark's `tone` is "solid" (the default), "hollow", "hatched", or "none"
   * for a label with no mark. Labels that would crowd the one before them are
   * skipped. PageUp/PageDown step to the next or previous mark whose `pageStop`
   * is not false; arrow keys still move one step. A vertical slider takes
   * marks but not labels.
   *
   * @example
   * ```wren
   * import "gui/values" for Slider
   * var year = Slider.new(1992, 1980, 2010, 1)
   * year.marks([
   *   {"value": 1990, "tone": "none", "label": "1990"},
   *   {"value": 1992},
   *   {"value": 2000, "tone": "hollow"},
   *   {"value": 2006, "tone": "hatched", "pageStop": false}
   * ])
   * System.print(year.marks.count) //> 4
   * ```
   */
  marks(marks: readonly SliderMark[]): this {
    if (this.getOrientation() === "vertical" && marks.some((mark) => mark.label))
      throw new Error("Slider.marks: a vertical slider cannot show mark labels");
    return this.control({ marks: [...marks] });
  }

  /** Follows a signal with the slider's marks. */
  bindMarks(marks: ReadSignal<readonly SliderMark[]>): this {
    return this.own(effect(() => this.marks(marks.get())));
  }

  /** The marks drawn on the track (empty when there are none). */
  getMarks(): readonly SliderMark[] {
    return this.state.control.marks ?? [];
  }

  /**
   * Maps values to the track piecewise: each segment's values take its share of the track.
   *
   * The segments must start at the minimum, end at the maximum and follow on
   * from each other (`to` of one is `from` of the next), each with `from`
   * below `to` and a share above 0; shares count relative to their sum. An
   * empty list is linear. Set min and max first; changing either while a
   * scale is set throws unless the scale still fits, so clear it with an
   * empty list first. Keys still move by value:
   * an arrow is one step wherever the thumb is.
   *
   * @example
   * ```wren
   * import "gui/values" for Slider
   * var year = Slider.new(1992, 1790, 2025, 1)
   * year.valueScale([
   *   {"from": 1790, "to": 1980, "share": 1},
   *   {"from": 1980, "to": 2025, "share": 4}
   * ])
   * System.print(year.valueScale.count) //> 2
   * ```
   */
  valueScale(segments: readonly SliderSegment[]): this {
    const problem = sliderScaleProblem(segments, this.getMin(), this.getMax());
    if (problem !== null) throw new Error(`Slider.valueScale: ${problem}`);
    return this.control({ scale: [...segments] });
  }

  /** The piecewise scale from values to the track (empty when linear). */
  getValueScale(): readonly SliderSegment[] {
    return this.state.control.scale ?? [];
  }

  /** Follows a signal with the slider's value. */
  bindValue(value: ReadSignal<number>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  /**
   * The user moved the thumb: the new value, and what moved it ("pointer"
   * for a drag or a track click, "key" for a key or an assistive step).
   *
   * @wren-design
   */
  onInput(handler: (value: number, cause: SliderCause) => void): this {
    return this.onInputEvent((event) => {
      handler(Number(event.value), event.cause ?? "program");
    });
  }

  /**
   * The user settled the thumb: the value, once they let go of it, press a
   * key, or release a held key (its repeats move the value live, through
   * `onInput`, and settle once), and what settled it ("pointer" or "key").
   *
   * @wren-design
   *
   * @example
   * ```ts
   * import { Slider } from "../../sdk/gui/toolkit.ts";
   * const volume = new Slider(50).onChange((value) => {
   *   console.log(`volume ${String(value)}`);
   * });
   * ```
   */
  onChange(handler: (value: number, cause: SliderCause) => void): this {
    return this.onChangeEvent((event) => {
      handler(Number(event.value), event.cause ?? "program");
    });
  }
}
