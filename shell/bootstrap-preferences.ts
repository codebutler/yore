import "./bootstrap-storage.ts";
import { browserStorage } from "../sdk/platform/browser-storage.ts";
import {
  browserOsPreferences,
  projectBrowserPreferences,
} from "../sdk/platform/browser-preferences.ts";
import { bindPreferences } from "../sdk/platform/preferences.ts";
import { createAppearancePreferences } from "../sdk/system/appearance/internal/preferences.ts";
import {
  applyStoredAccent,
  installAccentDevHook,
} from "../sdk/system/appearance/internal/accent-prefs.ts";

applyStoredAccent();
const os = browserOsPreferences();
const appearance = createAppearancePreferences(browserStorage, os.read());
const unbind = bindPreferences(appearance);
const stopOs = os.subscribe(() => {
  appearance.updateOs(os.read());
});
const stopProjection = projectBrowserPreferences(appearance);
installAccentDevHook();
export function releaseBrowserPreferences(): void {
  stopProjection();
  stopOs();
  unbind();
  appearance.dispose();
}
