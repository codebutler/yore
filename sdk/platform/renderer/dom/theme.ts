import type { AppearancePreferences } from "../../preferences.ts";
import {
  coreCodeFont,
  coreMonoFont,
  onCoreCodeFontChange,
  onCoreMonoFontChange,
} from "../../font-assets.ts";
import { DEFAULT_CODE_FONT, DEFAULT_MONO_FONT } from "../../mono-font-options.ts";

/** Project shared appearance state; DOM attributes are never preference inputs. */
export function projectBrowserPreferences(preferences: AppearancePreferences): () => void {
  const update = () => {
    const current = preferences.read();
    document.documentElement.setAttribute("data-accent", current.accent);
    document.documentElement.setAttribute("data-color-scheme", current.colorScheme);
    document.documentElement.style.colorScheme = current.colorScheme;
    document.documentElement.style.setProperty(
      "--text-caret-shape",
      current.textCaretStyle ?? "block",
    );
  };
  // `--font-mono` (theme-colors.css) follows this attribute, so every DOM
  // text styled with it changes face in place.
  const updateMono = () => {
    const face = coreMonoFont();
    if (face === DEFAULT_MONO_FONT) document.documentElement.removeAttribute("data-mono-font");
    else document.documentElement.setAttribute("data-mono-font", face);
  };
  const updateCode = () => {
    const face = coreCodeFont();
    if (face === DEFAULT_CODE_FONT) document.documentElement.removeAttribute("data-code-font");
    else document.documentElement.setAttribute("data-code-font", face);
  };
  update();
  updateMono();
  updateCode();
  const offPreferences = preferences.subscribe(update);
  const offMono = onCoreMonoFontChange(updateMono);
  const offCode = onCoreCodeFontChange(updateCode);
  return () => {
    offPreferences();
    offMono();
    offCode();
  };
}
