// Hosts use this operation to compose, preview or test a widget's picture.
// Canvas and Drawn implement it for their families of paint surfaces, including
// subclasses declared with `@wren-paint-surface`.

import type { PictureCommand } from "../../../platform/drawing/surfaces.ts";
import type { Widget } from "./widget.ts";

/** A paint surface's widget, as a host reads it. */
export interface PaintSurfaceAccess {
  /** What it shows at `width`×`height` CSS pixels: the picture it paints
   *  itself at that size, or the one its program last painted (null: none
   *  painted yet). */
  picture(width: number, height: number): readonly PictureCommand[] | null;
  /** The fixed pixels it draws at, shown scaled to its box (a Canvas's
   *  `backing`); null when it draws at its box's size. */
  backing(): { readonly width: number; readonly height: number } | null;
  /** Its box was measured: a surface that waited for a size claims it. */
  resized(width: number, height: number): void;
  /** Paints as the desktop would in `mode` (a designer's preview), or as
   *  the desktop is (null). */
  previewColorScheme(mode: "light" | "dark" | null): void;
  /** Asks for the picture again. */
  refresh(): void;
}

/** The internal paint operation is inherited along with the widget's other methods. */
export const paintSurface = Symbol("paintSurface");

export function paintSurfaceAccess(
  widget: Widget & { [paintSurface]?(): PaintSurfaceAccess },
): PaintSurfaceAccess | null {
  return widget[paintSurface]?.() ?? null;
}
