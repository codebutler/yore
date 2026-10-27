// preview-state.ts — a designer's way to show a widget in a state it is not in.
// The flag is paint state, so both renderers resolve the state's look the way
// they do for a real hover, press, selection or focus; real interaction still
// applies on top. Internal: programs and Wren never see it.

import type { PreviewState } from "../../platform/renderer/types.ts";
import type { WidgetNode } from "../widget-kernel.ts";
import { widgetKernel } from "./widget-kernel-access.ts";

export type { PreviewState };

/** Paints `widget` as if it were hovered, pressed, selected or focused; `null`
 *  puts it back to what it really is. */
export function setPreviewState(widget: WidgetNode, state: PreviewState | null): void {
  widgetKernel(widget).paint({ previewState: state ?? undefined });
}
