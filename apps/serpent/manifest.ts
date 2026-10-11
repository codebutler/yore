// The editable Serpent example is also the built-in Serpent toy. The wallpaper
// entry belongs to the wallpaper picker; the window entry has a URL scheme
// without adding a Start menu shortcut.
import type { BuiltInAppManifest } from "../../sdk/system/apps.ts";

const wrench = new URL("../wrench/samples/serpent.wrench", import.meta.url).href;

export const wallpaperManifest: BuiltInAppManifest = {
  label: "Serpent",
  kind: "wallpaper",
  category: "wallpaper",
  icon: "px-spiral",
  help: "apps/serpent/help.md",
  wrench,
};

export const appManifest: BuiltInAppManifest = {
  label: "Serpent",
  kind: "app",
  category: "hidden",
  icon: "px-spiral",
  description: "Classic Serpent game in a window.",
  keywords: ["serpent", "nibbles", "arcade", "classic", "game"],
  help: "apps/serpent/help.md",
  scheme: "serpent",
  wrench,
};
