// The editable Wrench example is also the built-in desktop and window game.
import type { BuiltInAppManifest } from "../../sdk/system/apps.ts";

const wrench = new URL("../wrench/samples/mines.wrench", import.meta.url).href;

export const wallpaperManifest: BuiltInAppManifest = {
  label: "Mines",
  kind: "wallpaper",
  category: "wallpaper",
  icon: "px-bomb",
  help: "apps/mines/help.md",
  wrench,
};

export const appManifest: BuiltInAppManifest = {
  label: "Mines",
  kind: "app",
  category: "game",
  icon: "px-bomb",
  description: "Minesweeper puzzle game.",
  keywords: ["mines", "minesweeper", "puzzle", "bombs", "grid", "game"],
  help: "apps/mines/help.md",
  scheme: "mines",
  wrench,
};
