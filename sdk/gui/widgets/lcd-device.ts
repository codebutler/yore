// Retained handheld LCD device. The shell is closed base-widget composition;
// callers provide scene primitives and receive only A/B/C domain actions.

import type { CanvasPrimitive } from "../../platform/renderer/types.ts";
import { RBox } from "./box.ts";
import { RButton } from "./button.ts";
import { RCanvas } from "./canvas.ts";
import { RLabel } from "./label.ts";

export type LcdDeviceAction = "A" | "B" | "C";

export class RLcdDevice extends RBox {
  readonly #screen = new RCanvas().absolute().inset().fill().pixelated().backing(48, 32);
  #action: ((action: LcdDeviceAction) => void) | null = null;

  constructor() {
    super();
    this.flexRow().justify("center").padT(14).padX(18).padB(18);

    const bezel = new RBox("lcd-bezel").child(new RBox("lcd-glow")).child(this.#screen);
    const controls = new RBox().flexRow().gap(16).mT(4);
    for (const action of ["A", "B", "C"] as const) {
      controls.child(
        new RButton()
          .paint({ recipe: "lcd-button" })
          .ariaLabel(action)
          .text(action)
          .onClick(() => this.#action?.(action)),
      );
    }

    this.child(
      new RBox("lcd-device-shell")
        .child(bezel)
        .child(controls)
        .child(new RLabel("tama-cb").paint({ recipe: "lcd-brand" })),
    );
  }

  onAction(handler: (action: LcdDeviceAction) => void): this {
    this.#action = handler;
    return this;
  }

  scene(primitives: readonly CanvasPrimitive[]): this {
    this.#screen.scene(primitives);
    return this;
  }
}
