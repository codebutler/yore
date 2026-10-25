import type { AppearancePreferences } from "../../preferences.ts";
import { coreMonoFont, onCoreMonoFontChange } from "../../font-assets.ts";
import { DEFAULT_MONO_FONT } from "../../mono-font-options.ts";

/** Project shared appearance state; DOM attributes are never preference inputs. */
export function projectBrowserPreferences(preferences: AppearancePreferences): () => void {
  const update = () => {
    const current = preferences.read();
    document.documentElement.setAttribute("data-accent", current.accent);
    document.documentElement.setAttribute("data-color-scheme", current.colorScheme);
    document.documentElement.style.colorScheme = current.colorScheme;
  };
  // `--font-mono` (theme-colors.css) follows this attribute, so every DOM
  // text styled with it changes face in place.
  const updateMono = () => {
    const face = coreMonoFont();
    if (face === DEFAULT_MONO_FONT) document.documentElement.removeAttribute("data-mono-font");
    else document.documentElement.setAttribute("data-mono-font", face);
  };
  update();
  updateMono();
  const offPreferences = preferences.subscribe(update);
  const offMono = onCoreMonoFontChange(updateMono);
  return () => {
    offPreferences();
    offMono();
  };
}
