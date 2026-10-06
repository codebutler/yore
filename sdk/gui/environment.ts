// environment.ts — the UI environment a widget is mounted in (the desktop a
// menu opens on, the colour scheme `prefersDark` reads), for TypeScript
// programs that pass it to `openMenu`, `openContextMenu`, `prefersDark` or
// `resolveColorHex`. A Wren program never names it: the bindings supply the
// calling program's environment (caller context), so this module is not a
// Wren service and toolkit.ts does not export it (as canvas-surface.ts).

import type { UiEnvironment } from "../platform/ui-environment.ts";
import type { WidgetNode } from "./widget-kernel.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";

export type { UiEnvironment };

/** The environment `widget` is mounted in; throws when it is not mounted. */
export function environmentOf(widget: WidgetNode): UiEnvironment {
  return widgetKernel(widget).requireEnvironment();
}

/** The environment `widget` is mounted in, or null when it is not. */
export function mountedEnvironmentOf(widget: WidgetNode): UiEnvironment | null {
  return widgetKernel(widget).environment;
}
