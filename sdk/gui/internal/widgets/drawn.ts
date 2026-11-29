// A widget that paints one static picture at whatever size it is laid out
// (Shape, Line). It takes no input of its own: its canvas passes presses
// through to the widget.
//
// The picture is a retained PictureCommand[] drawn in a drawing thread: the
// program's when one is running (a Wren program, hostForm/Window.show), else
// the desktop's shared picture worker (canvas-painting.ts) — design time in
// Wrench or Slide, or a main-thread VM.

import type { PictureCommand } from "../../../platform/drawing/surfaces.ts";
import { Canvas, canvasPainting } from "./canvas.ts";
import { paintSurface, type PaintSurfaceAccess } from "./paint-surface.ts";
import { Widget } from "./widget.ts";

/**
 * A widget that paints one picture at whatever size it is laid out.
 *
 * @wren-paint-surface
 */
export abstract class Drawn extends Widget {
  [paintSurface](): PaintSurfaceAccess {
    return {
      picture: (width, height) =>
        this.picture(Math.max(1, Math.round(width)), Math.max(1, Math.round(height))),
      backing: () => null,
      resized: () => {},
      previewColorScheme: (mode) => {
        canvasPainting(this.#canvas).previewColorScheme(mode);
      },
      refresh: () => void this.repaint(),
    };
  }

  #canvas = new Canvas().fill().noPointer();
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

  /** The picture, `width`×`height` CSS pixels. */
  protected abstract picture(width: number, height: number): PictureCommand[];

  protected repaint(): this {
    const { width, height } = this.#size;
    canvasPainting(this.#canvas).picture(this.picture(width, height));
    return this;
  }
}
