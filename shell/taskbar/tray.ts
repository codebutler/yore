// Browser dependencies; the desktop session owns the shared tray widget.
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import { isVertical, taskbarEdge } from "./edge.ts";
import type { TrayDependencies } from "./tray-instance.ts";
export const trayDependencies: TrayDependencies = {
  desktopEnvironment,
  isMobile,
  isVertical,
  taskbarEdge,
};
