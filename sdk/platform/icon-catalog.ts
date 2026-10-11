// Public names from the renderer's icon asset manifest. Programs use these
// names as values; the renderer remains responsible for loading the artwork.
import { ICON_ASSETS } from "./icon-assets.ts";

export const ICON_NAMES: readonly string[] = Object.keys(ICON_ASSETS).sort();
