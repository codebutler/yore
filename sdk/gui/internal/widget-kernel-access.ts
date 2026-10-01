// widget-kernel-access.ts — the kernel half of a widget: the raw renderer
// event hooks a widget's own implementation subscribes with. They are
// protected on WidgetNode, so programs (and Wren) never see them; the
// toolkit's composite widgets, the window system, the shell and the engine
// hosts reach another widget's hooks through `widgetKernel(node)`.
// Programs use Widget's sample-shaped events (onKeyStroke, onFocusChange,
// onPointer, onWheel, onScroll).

import type { WidgetEvent } from "../../platform/renderer/types.ts";
import type { WidgetEventHandler, WidgetEventPhase, WidgetNode } from "../widget-kernel.ts";

type Hook<K extends WidgetEvent["type"], N> = (
  handler: WidgetEventHandler<Extract<WidgetEvent, { type: K }>>,
  phase?: WidgetEventPhase,
) => N;

/** A widget's raw event hooks (see the file comment); each returns the widget. */
export interface WidgetKernel<N extends WidgetNode = WidgetNode> {
  onKeyEvent: Hook<"key", N>;
  onFocusEvent: Hook<"focus", N>;
  onPointerEvent: Hook<"pointer", N>;
  onWheelEvent: Hook<"wheel", N>;
  onScrollEvent: Hook<"scroll", N>;
  onWindowFrameEvent: Hook<"window-frame", N>;
  onPressEvent: Hook<"press", N>;
  onOutsidePressEvent: Hook<"outside-press", N>;
  onContextPressEvent: Hook<"context-press", N>;
}

let access: ((node: WidgetNode) => WidgetKernel) | null = null;

/** WidgetNode installs the route to its protected hooks once it loads. */
export function installWidgetKernelAccess(route: (node: WidgetNode) => WidgetKernel): void {
  access = route;
}

/** A widget's kernel half (see the file comment). Not for programs. */
export function widgetKernel<N extends WidgetNode>(node: N): WidgetKernel<N> {
  if (!access) throw new Error("WidgetNode is not loaded");
  // Every hook returns `node` itself, so it is the caller's type.
  return access(node) as WidgetKernel as WidgetKernel<N>;
}
