// Retained handheld LCD device. The shell is closed base-widget composition;
// callers provide scene primitives and receive only A/B/C domain actions.

import type { CanvasPrimitive } from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Canvas } from "./canvas.ts";
import { Label } from "./label.ts";

export type LcdDeviceAction = "A" | "B" | "C";

export class LcdDevice extends Box {
  readonly #screen = new Canvas("scene").absolute().inset().fill().pixelated().backing(48, 32);
  #action: ((action: LcdDeviceAction) => void) | null = null;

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

  onAction(handler: (action: LcdDeviceAction) => void): this {
    this.#action = handler;
    return this;
  }

  scene(primitives: readonly CanvasPrimitive[]): this {
    this.#screen.scene(primitives);
    return this;
  }
}
