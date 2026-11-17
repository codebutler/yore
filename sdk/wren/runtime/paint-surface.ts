// Paint surfaces as the runtime reads them: what a control's class declares
// (`@wren-paint-surface`, its designer metadata `paintSurface`) together with
// what its widget answers (the toolkit's paint-surface access). The design
// preview, a test run's frames and snapshots, and Wrench's designer read a
// control through this, never by its type's name.

import {
  paintSurfaceAccess,
  type PaintSurfaceAccess,
} from "../../gui/internal/widgets/paint-surface.ts";
import type { Widget } from "../../gui/toolkit.ts";
import type { ClassDesc } from "../bindings/define.ts";
import type { DesignPaintSurface, DesignerControl } from "../bindings/designer.ts";
import { eventMethodName } from "../bindings/emit-wren.ts";
import { defined } from "../invariants.ts";

/** A control's paint surface: what its class declares, and its widget's access. */
export interface PaintSurface {
  readonly declared: DesignPaintSurface;
  readonly access: PaintSurfaceAccess;
}

/** The paint surface a control is: null unless its class declares one and
 *  its widget is one. */
export function paintSurfaceOf(design: DesignerControl, widget: Widget): PaintSurface | null {
  const declared = design.paintSurface;
  if (declared === undefined) return null;
  const access = paintSurfaceAccess(widget);
  return access ? { declared, access } : null;
}

/** The host wire of a subscription to `event` on a class's objects
 *  (`gui/pictures.Canvas.onPaint`): the wire of the class up `desc`'s
 *  lineage that declares the event, as the bindings register it. Null when
 *  no class there has it. */
export function paintEventWire(desc: ClassDesc, event: string): string | null {
  for (let at: ClassDesc | null = desc; at; at = at.extends)
    if (Object.hasOwn(at.events, event)) return `${at.wire}.${eventMethodName(event)}`;
  return null;
}

/** The controls a message can name, in the order given: those a program
 *  paints (`painted`, a declared event), and every paint surface (`drawn`). */
export function paintSurfaceNames(designs: readonly DesignerControl[]): {
  readonly painted: string[];
  readonly drawn: string[];
} {
  const drawn = designs.filter((d) => d.paintSurface !== undefined && !d.tray);
  return {
    painted: drawn
      .filter((d) => defined(d.paintSurface, "required d.paintSurface").event !== undefined)
      .map((d) => d.widget),
    drawn: drawn.map((d) => d.widget),
  };
}
