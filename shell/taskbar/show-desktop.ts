// Browser window services for the session-owned Show Desktop control.
import { workingArea, listSemanticWindows } from "../../sdk/system/windows/internal/index.ts";
import { minimizeWindow, restoreWindow } from "../../sdk/system/windows.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
export const showDesktopDependencies = {
  workingArea,
  listSemanticWindows,
  isMobile,
  minimizeWindow,
  restoreWindow,
};
