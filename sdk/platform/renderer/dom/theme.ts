import type { AppearancePreferences } from "../../preferences.ts";

/** Project shared appearance state; DOM attributes are never preference inputs. */
export function projectBrowserPreferences(preferences: AppearancePreferences): () => void {
  const update = () => {
    const current = preferences.read();
    document.documentElement.setAttribute("data-accent", current.accent);
    document.documentElement.setAttribute("data-color-scheme", current.colorScheme);
    document.documentElement.style.colorScheme = current.colorScheme;
  };
  update();
  return preferences.subscribe(update);
}
