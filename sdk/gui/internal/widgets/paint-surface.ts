// What a widget that shows a picture (a paint surface: a Canvas a program
// paints, a Shape that paints itself) offers a host that composes, previews
// or tests it without laying it out: its picture, its fixed backing, and the
// few designer operations a preview needs. A widget class defines it once and
// every subclass has it (looked up the prototype chain, as handle wrappers
// are), so a host reads it by what a widget is, never by its name. Which
// classes are paint surfaces is their `@wren-paint-surface` declaration; this
// is how their widgets answer it.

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

const families = new WeakMap<object, (widget: Widget) => PaintSurfaceAccess>();

/** Makes the widgets of `cls` (and its subclasses) paint surfaces. */
export function definePaintSurface<W extends Widget>(
  // The class itself (its prototype): an abstract or protected class is fine.
  cls: { readonly prototype: W },
  access: (widget: W) => PaintSurfaceAccess,
): void {
  families.set(cls.prototype, access as (widget: Widget) => PaintSurfaceAccess);
}

/** `widget` as a paint surface, from the nearest class up its prototype
 *  chain that defines one; null when it is none. */
export function paintSurfaceAccess(widget: Widget): PaintSurfaceAccess | null {
  for (
    let proto = Object.getPrototypeOf(widget) as object | null;
    proto;
    proto = Object.getPrototypeOf(proto) as object | null
  ) {
    const access = families.get(proto);
    if (access) return access(widget);
  }
  return null;
}
