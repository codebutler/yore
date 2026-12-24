// Where the system's own layers lie: over the question about permission that is
// asked now, which is as high as a program's `z()` never gets (PROGRAM_Z_MAX).

import type { WidgetNode } from "../widget-kernel.ts";
import { widgetKernel } from "./widget-kernel-access.ts";

/** Puts `widget` at `z`, however high that is. Not for programs. */
export function systemLayer<N extends WidgetNode>(widget: N, z: number): N {
  return widgetKernel(widget).layout({ zIndex: z });
}
