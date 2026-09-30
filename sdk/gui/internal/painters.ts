// Who may make a Painter: the Canvas widget, for its Paint event. Painter's
// constructor is private (a script never makes one), so sdk/gui/drawing.ts
// hands its maker over here when it loads.

import type { Painter } from "../drawing.ts";

type PainterMaker = (
  surface: number,
  frame: number,
  width: number,
  height: number,
  density: number,
) => Painter;

let maker: PainterMaker | null = null;

export function providePainters(make: PainterMaker): void {
  maker = make;
}

/** A painter for one frame of a surface. */
export function makePainter(
  surface: number,
  frame: number,
  width: number,
  height: number,
  density: number,
): Painter {
  if (!maker) throw new Error("drawing: sdk/gui/drawing.ts is not loaded");
  return maker(surface, frame, width, height, density);
}
