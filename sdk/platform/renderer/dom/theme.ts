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
    // Inherited switches reach existing icons inside shadow roots too.
    // CSS "initial" selects the fallback in var(), including each sprite URL.
    const lagoon = current.palette.iconSet === "lagoon";
    const style = document.documentElement.style;
    style.setProperty("--lagoon-transform", lagoon ? "initial" : "none");
    style.setProperty("--lagoon-image", lagoon ? "initial" : "none");
    style.setProperty("--lagoon-mask", lagoon ? "none" : "initial");
    style.setProperty("--lagoon-fill", lagoon ? "transparent" : "initial");
    style.setProperty("--lagoon-art", lagoon ? "1" : "0");
    style.setProperty("--lagoon-original", lagoon ? "0" : "1");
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
