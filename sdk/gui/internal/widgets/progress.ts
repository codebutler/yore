// Progress widget infrastructure (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Widget, foregroundColor } from "./widget.ts";
import type { ControlState } from "../../../platform/renderer/types.ts";
import { PROGRESS_DEFAULTS } from "../../../platform/renderer/progress-defaults.ts";
import { progressState } from "../progress-model.ts";

/**
 * A progress bar: how much of a task is done, or an animated bar when that is unknown.
 */
export class Progress extends Widget {
  /** Makes a progress bar at a value out of max (null: unknown, animated). */
  constructor(value: number | null = null, max = 100) {
    super("progress", "progress");
    this.control({ progress: value, max }).semantics({ role: "progressbar" });
  }

  /** Sets how much is done, out of max (null: unknown, animated). */
  value(value: number | null): this {
    return this.control({ progress: value });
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
    return this.value(Math.min(1, Math.max(0, value)) * this.state.control.max!);
  }

  /** Whether how much is done is unknown. */
  isIndeterminate(): boolean {
    return this.state.control.progress == null;
  }

  /** How much is done, out of max (0 while unknown). */
  getValue(): number {
    return this.state.control.progress ?? 0;
  }
}
