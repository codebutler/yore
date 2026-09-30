// Retained handheld LCD device. The shell is closed base-widget composition;
// callers provide scene primitives and receive only A/B/C domain actions.

import type { CanvasPrimitive } from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Canvas } from "./canvas.ts";
import { Label } from "./label.ts";

/** One of an LcdDevice's three buttons. */
export type LcdDeviceAction = "A" | "B" | "C";

/**
 * A handheld toy with a 48×32 LCD and three buttons, A, B and C (Tama). Draw
 * on its `screen` — a Canvas — and hear its buttons with `onAction`.
 *
 * @wren-control icon=tama size=220x240 min=160x180 event=Action
 * @wren-category Pictures
 */
export class LcdDevice extends Box {
  readonly #screen = new Canvas().absolute().inset().fill().pixelated().backing(48, 32);
  #action: ((action: LcdDeviceAction) => void) | null = null;

  /** The device, its screen blank. */
  constructor() {
    super();
    this.flexRow().justify("center").padT(14).padX(18).padB(18);

    const bezel = new Box("lcd-bezel").child(new Box("lcd-glow")).child(this.#screen);
    const controls = new Box().flexRow().gap(16).mT(4);
    for (const action of ["A", "B", "C"] as const) {
      controls.child(
        new Button()
          .paint({ recipe: "lcd-button" })
          .ariaLabel(action)
          .text(action)
          .onClick(() => this.#action?.(action)),
      );
    }

    this.child(
      new Box("lcd-device-shell")
        .child(bezel)
        .child(controls)
        .child(new Label("tama-cb").paint({ recipe: "lcd-brand" })),
    );
  }

  /**
   * A button was pressed: "A", "B" or "C".
   *
   * @wren-design
   */
  onAction(handler: (action: LcdDeviceAction) => void): this {
    this.#action = handler;
    return this;
  }

  /** The 48×32 screen: a pixelated Canvas to draw on. */
  screen(): Canvas {
    return this.#screen;
  }

  /** Shows a scene of drawing primitives on the screen (see `Canvas.scene`). */
  scene(primitives: readonly CanvasPrimitive[]): this {
    this.#screen.scene(primitives);
    return this;
  }
}
