// Progress widget infrastructure (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Widget, foregroundColor } from "./widget.ts";
import type { ControlState } from "../../../platform/renderer/types.ts";
import { PROGRESS_DEFAULTS } from "../../../platform/renderer/progress-defaults.ts";
import { progressState } from "../progress-model.ts";

export class Progress extends Widget {
  constructor(value: number | null = null, max = 100) {
    super("progress", "progress");
    this.control({ progress: value, max }).semantics({ role: "progressbar" });
  }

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

  bindValue(value: ReadSignal<number>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  chunky(): this {
    return this.paint({ recipe: "progress-chunky" })
      .h(PROGRESS_DEFAULTS.chunkyHeight)
      .border(foregroundColor(0.4));
  }

  fraction(value: number): this {
    return this.value(Math.min(1, Math.max(0, value)) * this.state.control.max!);
  }

  isIndeterminate(): boolean {
    return this.state.control.progress == null;
  }

  currentValue(): number {
    return this.state.control.progress ?? 0;
  }
}
