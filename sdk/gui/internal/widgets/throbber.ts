// Retained compact activity glyph.

import { effect, signal, type ReadSignal } from "../../../std/signal.ts";
import { THROBBER_SPIN } from "../../../platform/renderer/widget-defaults.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Widget } from "./widget.ts";
import { Icon } from "./icon.ts";

/**
 * A small activity glyph that says something is loading while it is busy.
 *
 * @wren-control icon=loader size=18x18 min=12x12 event=Click
 * @wren-category Status
 */
export class Throbber extends Widget {
  readonly #busy = signal(false);

  /** Makes a throbber showing the glyph `icon`. */
  constructor(icon = "loader") {
    super("box", "throbber");
    this.inlineFlex().justify("center");
    const glyph = new Icon(icon).w(18).h(18);
    this.child(glyph);
    // The glyph turns while busy, and quicker while pointed at.
    const hovered = signal(false);
    this.onHoverChange((on) => {
      hovered.set(on);
    });
    this.own(
      effect(() => {
        const busy = this.#busy.get();
        widgetKernel(glyph).paint({
          animation:
            busy || hovered.get()
              ? {
                  kind: "spin",
                  axis: "y",
                  durationMs: busy ? THROBBER_SPIN.busyMs : THROBBER_SPIN.hoverMs,
                  perspective: THROBBER_SPIN.perspective,
                  tiltXDegrees: THROBBER_SPIN.tiltXDegrees,
                }
              : undefined,
        });
      }),
    );
  }

  /**
   * Marks it busy (loading) or idle.
   *
   * @wren-design
   * @wren-default false
   */
  loading(on = true): this {
    this.#busy.set(on);
    return this.semantics({ busy: on });
  }

  /** Whether it is marked busy. */
  isLoading(): boolean {
    return this.state.semantics.busy === true;
  }

  /** `loading()` that follows a signal. */
  bindLoading(source: ReadSignal<boolean>): this {
    return this.own(effect(() => this.loading(source.get())));
  }
}
