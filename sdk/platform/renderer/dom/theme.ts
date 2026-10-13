import type { AppearancePreferences } from "../../preferences.ts";

/** Project shared appearance state; DOM attributes are never preference inputs. */
export function projectBrowserPreferences(preferences: AppearancePreferences): () => void {
  const update = () =>
    document.documentElement.setAttribute("data-accent", preferences.read().accent);
  update();
  return preferences.subscribe(update);
}
