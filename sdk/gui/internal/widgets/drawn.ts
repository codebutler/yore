// A widget that paints one closed Canvas scene at whatever size it is laid
// out (Shape, Line). It takes no input of its own: its canvas passes presses
// through to the widget.

import type { CanvasPrimitive } from "../../../platform/renderer/types.ts";
import { Canvas, canvasModes } from "./canvas.ts";
import { Widget } from "./widget.ts";

/** A widget that paints one scene at whatever size it is laid out. */
export abstract class Drawn extends Widget {
  #canvas = canvasModes(new Canvas().fill().noPointer()).resolution("device");
  #size = { width: 1, height: 1 };

  protected constructor() {
    super("box");
    this.append(this.#canvas);
    this.#canvas.onResize(({ id, width, height }) => {
      if (id !== this.#canvas.id) return;
      this.#size = {
        width: Math.max(1, Math.round(width)),
        height: Math.max(1, Math.round(height)),
      };
      this.repaint();
    });
  }

  protected abstract scene(width: number, height: number): CanvasPrimitive[];

  protected repaint(): this {
    const { width, height } = this.#size;
    canvasModes(this.#canvas).scene(this.scene(width, height), width, height);
    return this;
  }
}
