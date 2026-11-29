// Progress widget infrastructure (#950).

import { requiredValue } from "../invariant.ts";
import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Widget, foregroundColor } from "./widget.ts";
import type { ControlState } from "../../../platform/renderer/types.ts";
import { PROGRESS_DEFAULTS } from "../../../platform/renderer/progress-defaults.ts";
import { progressState } from "../progress-model.ts";

/**
 * A progress bar: how much of a task is done, or an animated bar when that is unknown.
 *
 * @wren-control icon=wrench-progressbar size=150x20 min=20x8 omit=font,KeyDown,KeyUp,Focus,Blur event=Click order=130
 * @wren-category Values
 */
export class Progress extends Widget {
  #min = 0;
  #value: number | null = null;

  /** Makes a progress bar at a value out of max (null: unknown, animated). */
  constructor(value: number | null = null, max = 100) {
    super("progress", "progress");
    this.#value = value;
    this.control({ progress: value, max }).semantics({ role: "progressbar" });
  }

  /**
   * Sets how much is done, between min and max (null: unknown, animated).
   *
   * @wren-design
   */
  value(value: number | null): this {
    this.#value = value;
    return this.control({ progress: value === null ? null : value - this.#min });
  }

  /**
   * Sets the value that means none done (0 by default).
   *
   * @wren-design
   */
  min(value: number): this {
    const max = this.getMax();
    this.#min = value;
    this.control({ max: max - value });
    return this.value(this.#value);
  }

  /** The value that means none done. */
  getMin(): number {
    return this.#min;
  }

  /**
   * Sets the value that means all done.
   *
   * @wren-design
   */
  max(value: number): this {
    return this.control({ max: value - this.#min });
  }

  /** The value that means all done. */
  getMax(): number {
    return (this.state.control.max ?? 100) + this.#min;
  }

  override control(changes: Partial<ControlState>): this {
    const state = progressState({ ...this.state.control, ...changes });
    return super.control({ ...changes, ...state }).semantics({
      valueMin: 0,
      valueMax: state.max,
      valueNow: state.progress ?? undefined,
    });
  }

  /** Follows a signal with how much is done. */
  bindValue(value: ReadSignal<number>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  /** Draws the bar as chunky blocks. */
  chunky(): this {
    return this.paint({ recipe: "progress-chunky" })
      .h(PROGRESS_DEFAULTS.chunkyHeight)
      .border(foregroundColor(0.4));
  }

  /** Sets how much is done as a fraction, from 0 to 1. */
  fraction(value: number): this {
    return this.value(
      this.#min +
        Math.min(1, Math.max(0, value)) *
          requiredValue(this.state.control.max, "progress.ts: expected this.state.control.max"),
    );
  }

  /** Whether how much is done is unknown. */
  isIndeterminate(): boolean {
    return this.state.control.progress == null;
  }

  /** How much is done, between min and max (min while unknown). */
  getValue(): number {
    return (this.state.control.progress ?? 0) + this.#min;
  }
}
