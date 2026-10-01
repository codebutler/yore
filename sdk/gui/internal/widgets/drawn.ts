// A widget that paints one static picture at whatever size it is laid out
// (Shape, Line). It takes no input of its own: its canvas passes presses
// through to the widget.
//
// Two routes, chosen once mounted (PictureBox's: canvas-painting.ts's
// CanvasPainting.hasThread()): a program with a drawing thread (a Wren
// program running, or a TypeScript app's painter worker) gets a retained
// PictureCommand[] picture, drawn in that thread; a window with none (design
// time, before Run — hostForm/Window.show are the only two places that
// register one) falls back to a renderer-composited CanvasPrimitive[] scene,
// so the figure still shows while designing with no program running at all.

import type { CanvasPrimitive } from "../../../platform/renderer/types.ts";
import type { PictureCommand } from "../../../platform/drawing/surfaces.ts";
import { Canvas, canvasModes, canvasPainting } from "./canvas.ts";
import { Widget } from "./widget.ts";

type Route = "unset" | "picture" | "scene";

/** A widget that paints one picture at whatever size it is laid out. */
export abstract class Drawn extends Widget {
  #canvas = new Canvas().fill().noPointer();
  #size = { width: 1, height: 1 };
  #route: Route = "unset";

  protected constructor() {
    super("box");
    canvasModes(this.#canvas).resolution("device");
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

  /** The picture, for a program's own drawing thread. */
  protected abstract picture(width: number, height: number): PictureCommand[];

  /** The same picture, composited by the renderer with no thread (design
   *  time, before a program runs). */
  protected abstract scene(width: number, height: number): CanvasPrimitive[];

  protected repaint(): this {
    if (this.#route === "unset" && this.#canvas.lifecycle === "mounted")
      this.#route = canvasPainting(this.#canvas).hasThread() ? "picture" : "scene";
    const { width, height } = this.#size;
    if (this.#route === "picture")
      canvasPainting(this.#canvas).picture(this.picture(width, height));
    else if (this.#route === "scene")
      canvasModes(this.#canvas).scene(this.scene(width, height), width, height);
    return this;
  }
}
