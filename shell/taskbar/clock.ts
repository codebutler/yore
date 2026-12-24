// Browser services for the shared clock.
import { APPS, openApp, toggleAppVisibility } from "../../sdk/system/apps.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import { isPageHidden, onVisibilityChange } from "../../sdk/platform/lifecycle.ts";
import { isNarrowViewport, onNarrowViewportChange } from "./responsive.ts";
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import type { ClockDependencies } from "./clock-instance.ts";
export function clockDependencies(): ClockDependencies {
  return {
    toggleAppVisibility,
    isMobile,
    isPageHidden,
    onVisibilityChange,
    isNarrowViewport,
    onNarrowViewportChange,
    scheduler: desktopEnvironment().services.scheduler,
    settings: () => (APPS["settings-clock"] ? () => openApp("settings-clock") : null),
  };
}
