// Browser services for the shared clock.
import { toggleAppVisibility } from "../../sdk/system/apps.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import { isPageHidden, onVisibilityChange } from "../../sdk/platform/lifecycle.ts";
import { mediaConditionMatches, onMediaConditionChange } from "../../sdk/platform/preferences.ts";
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import type { ClockDependencies } from "./clock-instance.ts";
export function clockDependencies(): ClockDependencies {
  return {
    toggleAppVisibility,
    isMobile,
    isPageHidden,
    onVisibilityChange,
    mediaConditionMatches,
    onMediaConditionChange,
    scheduler: desktopEnvironment().services.scheduler,
  };
}
