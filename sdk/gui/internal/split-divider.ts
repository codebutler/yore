// The draggable, keyboard-accessible separator shared by SplitView (two panes)
// and DockLayout (N children). It owns the mechanics — a 1px rule inside a 9px
// hit target, the drag phases and their event responses, the arrow/Home/End
// key filter, and the `separator` semantics — and knows nothing about what a
// size means. The owner supplies that through callbacks, so SplitView keeps its
// px/ratio arithmetic and DockLayout its N-way one without forking this.

import type { Color } from "../../std/color.ts";
import { coarsePointer } from "../../platform/mobile.ts";
import { Style } from "./style.ts";
import type { WidgetEvent, WidgetEventResponse } from "../../platform/renderer/types.ts";
import { Box } from "./widgets/box.ts";
import type { DragSample } from "./widgets/widget.ts";
import { widgetKernel } from "./widget-kernel-access.ts";

export type SplitDividerKey = "lower" | "upper" | "home" | "end";

export interface SplitDividerOptions {
  readonly axis: "x" | "y";
  readonly dividerPx?: number;
  readonly color: Color;
  readonly hoverColor: Color;
  readonly label?: string;
  /** The press landed; capture whatever the drag measures against. */
  onDragStart(): void;
  /** `delta` is the pointer travel along the axis since the press. `final`
   *  marks the release, after which `onCommit` follows. */
  onDragMove(delta: number, final: boolean): void;
  /** A keyboard step. `big` is the shift-held stride. */
  onKey(key: SplitDividerKey, big: boolean): void;
  /** A drag released or a key was handled: persist. */
  onCommit(): void;
  /** Pointer capture was interrupted after a preview resize. Restore the
   *  sizes captured in `onDragStart`. */
  onDragCancel?(): void;
}

export interface SplitDivider {
  readonly handle: Box;
  /** Publish the separator's current value for assistive technology. */
  value(now: number, min: number, max: number | undefined): void;
  /** Refresh touch hit-target padding from the mounted environment's pointer capability. */
  syncPointer(): void;
}

export function createSplitDivider(options: SplitDividerOptions): SplitDivider {
  const { axis, color, hoverColor } = options;
  const dividerPx = Math.max(1, options.dividerPx ?? 1);
  const line = new Box()
    .absolute()
    .noPointer()
    .background(color)
    .parentHover(new Style().background(hoverColor));

  const onDrag = (event: DragSample): WidgetEventResponse => {
    if (event.phase === "start") {
      options.onDragStart();
      line.background(hoverColor);
      return { type: "prevent-default" };
    }
    if (event.phase === "cancel") {
      line.background(color);
      options.onDragCancel?.();
      return { type: "consume" };
    }
    const final = event.phase !== "move";
    options.onDragMove(axis === "x" ? event.deltaX : event.deltaY, final);
    if (!final) return { type: "prevent-default" };
    line.background(color);
    options.onCommit();
    return { type: "consume" };
  };

  const onKey = (event: Extract<WidgetEvent, { type: "key" }>): WidgetEventResponse | undefined => {
    if (event.kind !== "down" || event.composing) return;
    const lowerKey = axis === "x" ? "ArrowLeft" : "ArrowUp";
    const upperKey = axis === "x" ? "ArrowRight" : "ArrowDown";
    const key: SplitDividerKey | null =
      event.key === lowerKey
        ? "lower"
        : event.key === upperKey
          ? "upper"
          : event.key === "Home"
            ? "home"
            : event.key === "End"
              ? "end"
              : null;
    if (!key) return;
    options.onKey(key, event.modifiers.shift);
    options.onCommit();
    return { type: "prevent-default" };
  };

  const handle = widgetKernel(
    widgetKernel(
      new Box()
        .flexNone()
        .relative()
        .z(1)
        .ownsTouch()
        .noSelect()
        .cursor(axis === "x" ? "col-resize" : "row-resize"),
    )
      .semantics({
        role: "separator",
        label: options.label ?? "Resize panes",
        focusable: true,
        tabIndex: 0,
        orientation: axis === "x" ? "vertical" : "horizontal",
      })
      .child(line)
      .onDrag(onDrag),
  ).onKeyEvent(onKey);
  const applyHitPad = (pad: number): void => {
    if (axis === "x") {
      handle.w(dividerPx + pad * 2).marginX(-pad);
      line.top(0).bottom(0).left(pad).w(dividerPx);
    } else {
      handle.h(dividerPx + pad * 2).marginY(-pad);
      line.left(0).right(0).top(pad).h(dividerPx);
    }
  };
  const syncPointer = (): void => {
    const coarse =
      coarsePointer() || (widgetKernel(handle).environment?.services.pointer?.coarse?.() ?? false);
    applyHitPad(coarse ? 12 : 4);
  };
  applyHitPad(coarsePointer() ? 12 : 4);
  handle.onResize(() => {
    syncPointer();
  });

  return {
    handle,
    value: (now, min, max) =>
      widgetKernel(handle).semantics({ valueNow: now, valueMin: min, valueMax: max }),
    syncPointer,
  };
}
