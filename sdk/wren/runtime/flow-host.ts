// A flowing Box's flow box, and how a control is placed — the toolkit's
// row/column layout, per-axis sizing and anchoring (layout.ts decides the
// modes and anchors). Shared by the run window (run-view.ts) and the printed
// form image (print-view.ts); the designer gets the same layout from
// DesignSurface.

import type { Widget } from "../../gui/toolkit.ts";
import type { PropValue } from "./controls/types.ts";
import type { AxisAnchor } from "../../gui/anchoring.ts";
import { hostSizing, type ControlModes, type FlowProps } from "./layout.ts";
import { applyFlowLayout } from "../../gui/internal/flow-layout.ts";

/** Put `flow` onto a box (a new layer, or one already on screen): the
 *  designer's rule (`applyFlowLayout`), so design and run agree. */
export function applyFlow<W extends Widget>(layer: W, flow: FlowProps): W {
  return applyFlowLayout(layer, flow);
}

/** A control in a Row or Box: in the flow, sized per axis. */
export function flowHost(
  widget: Widget,
  size: { readonly width: number; readonly height: number },
  modes: ControlModes,
): Widget {
  const sizing = hostSizing(modes, size);
  return widget
    .relative()
    .left("auto")
    .top("auto")
    .right("auto")
    .bottom("auto")
    .widthSizing(sizing.width)
    .heightSizing(sizing.height);
}

/** A control in a grid Box: the columns it spans (a stored Column Span). Yoga
 *  refuses anything but a whole number of at least one, so that is one. */
export function gridSpan(widget: Widget, span: PropValue): Widget {
  const n = typeof span === "number" && Number.isInteger(span) && span > 1 ? span : 1;
  return widget.colSpan(n);
}

/** Where a placed control goes: its rectangle in a frame `frame` big, and
 *  the edge it follows on each axis as that frame changes size. `frame`
 *  null: the frame's size is not known yet (a slot not laid out). */
export interface ControlPlacement {
  readonly rect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly frame: { readonly width: number; readonly height: number } | null;
  readonly anchors: { readonly horizontal: AxisAnchor; readonly vertical: AxisAnchor };
  /** The smallest a Fill axis stretches to (the control type's minimum). */
  readonly min?: { readonly width: number; readonly height: number };
}

/** A placed control at its rectangle, anchored in its frame: Fixed at the
 *  rectangle's size, Hug to its content, Fill stretched with the frame
 *  (never below `min`). The layout keeps it there as the frame changes size.
 *  With no frame size known, it sits at its rectangle from the top-left and
 *  a Fill axis is Fixed at the rectangle's size: a stretch needs the size
 *  the rectangle was drawn against. */
export function placedHost(widget: Widget, at: ControlPlacement, modes: ControlModes): Widget {
  const frame = at.frame;
  const sizing = hostSizing(
    frame
      ? modes
      : {
          width: modes.width === "fill" ? "fixed" : modes.width,
          height: modes.height === "fill" ? "fixed" : modes.height,
        },
    at.rect,
    at.min,
  );
  return widget
    .widthSizing(sizing.width)
    .heightSizing(sizing.height)
    .anchored({
      ...at.rect,
      frameWidth: frame?.width ?? 0,
      frameHeight: frame?.height ?? 0,
      ...(frame ? at.anchors : { horizontal: "start", vertical: "start" }),
    });
}
