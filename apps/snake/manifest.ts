// The editable Serpent example is also the built-in Snake toy. The game
// entry belongs to the wallpaper picker; the window entry keeps snake: URLs
// working without adding a Start menu shortcut.
import type { BuiltInAppManifest } from "../../sdk/system/apps.ts";

const wrench = new URL("../wrench/samples/serpent.wrench", import.meta.url).href;

export const wallpaperManifest: BuiltInAppManifest = {
  label: "Snake",
  kind: "game",
  category: "wallpaper",
  icon: "px-spiral",
  help: "apps/snake/help.md",
  wrench,
};

export const appManifest: BuiltInAppManifest = {
  label: "Snake",
  kind: "app",
  category: "hidden",
  icon: "px-spiral",
  description: "Classic snake game in a window.",
  keywords: ["snake", "nibbles", "arcade", "classic", "game"],
  help: "apps/snake/help.md",
  scheme: "snake",
  wrench,
};
