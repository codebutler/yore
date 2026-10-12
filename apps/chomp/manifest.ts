// The editable Wrench example is also the built-in desktop and window game.
import type { BuiltInAppManifest } from "../../sdk/system/apps.ts";

const wrench = new URL("../wrench/samples/chomp.wrench", import.meta.url).href;

export const wallpaperManifest: BuiltInAppManifest = {
  label: "Chomp",
  kind: "wallpaper",
  category: "wallpaper",
  icon: "px-ghost",
  help: "apps/chomp/help.md",
  wrench,
};

export const appManifest: BuiltInAppManifest = {
  label: "Chomp",
  kind: "app",
  category: "game",
  icon: "px-ghost",
  description: "Pac-Man-style maze chase game.",
  keywords: ["chomp", "pacman", "pac-man", "arcade", "maze", "ghosts", "game"],
  help: "apps/chomp/help.md",
  scheme: "chomp",
  wrench,
};
