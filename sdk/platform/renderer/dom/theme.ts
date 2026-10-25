import type { AppearancePreferences } from "../../preferences.ts";
import { coreMonoFont, onCoreMonoFontChange } from "../../font-assets.ts";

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
    if (coreMonoFont() === "krypton")
      document.documentElement.setAttribute("data-mono-font", "krypton");
    else document.documentElement.removeAttribute("data-mono-font");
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
